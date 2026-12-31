// tsrs-oracle-module: ground truth for tsrs_module's resolver.
//
// Reads JSON-lines scenarios on stdin (files, a fixed subset of compiler options, resolution
// requests) and writes one JSON line per scenario with each request's result and traces.
//
// A request may also ask what is under resolution (`list` in its result has the answers), and
// "disk" in a scenario takes the real file system instead of its files. "cached" puts cachedvfs in
// front of either.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"io/fs"
	"maps"
	"os"
	"runtime/metrics"
	"slices"
	"sort"
	"strings"
	"sync/atomic"
	"testing/fstest"
	"time"

	"github.com/microsoft/TypeScript/tsc/internal/collections"
	"github.com/microsoft/TypeScript/tsc/internal/contentmapper"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/module"
	"github.com/microsoft/TypeScript/tsc/internal/packagejson"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/cachedvfs"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/osvfs"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfsmatch"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

type scenario struct {
	Name          string                     `json:"name"`
	Cwd           string                     `json:"cwd"`
	CaseSensitive bool                       `json:"caseSensitive"`
	Files         map[string]json.RawMessage `json:"files"`
	Options       options                    `json:"options"`
	Requests      []request                  `json:"requests"`
	Disk          bool                       `json:"disk"`
	Cached        bool                       `json:"cached"`
	Mappers       *mappers                   `json:"mappers"`
	References    []reference                `json:"references"`
	Typings       string                     `json:"typings"`
	Static        []static                   `json:"static"`
}

// The content mappers of a project, and the mapped files of the projects that it references.
type mappers struct {
	List       []mapper `json:"list"`
	Sources    []string `json:"sources"`
	SourceExts []string `json:"sourceExtensions"`
}

type mapper struct {
	Extensions []string `json:"extensions"`
	Include    []string `json:"include"`
}

type reference struct {
	Config  string   `json:"config"`
	Options options  `json:"options"`
	Mappers *mappers `json:"mappers"`
}

type static struct {
	Name      string `json:"name"`
	Directory string `json:"directory"`
	Mode      *int   `json:"mode"`
	File      string `json:"file"`
}

type options struct {
	Module                    int                  `json:"module"`
	ModuleResolution          int                  `json:"moduleResolution"`
	Jsx                       int                  `json:"jsx"`
	ResolveJsonModule         *bool                `json:"resolveJsonModule"`
	AllowJs                   *bool                `json:"allowJs"`
	NoDtsResolution           *bool                `json:"noDtsResolution"`
	PreserveSymlinks          *bool                `json:"preserveSymlinks"`
	ResolvePackageJsonExports *bool                `json:"resolvePackageJsonExports"`
	ResolvePackageJsonImports *bool                `json:"resolvePackageJsonImports"`
	AllowArbitraryExtensions  *bool                `json:"allowArbitraryExtensions"`
	CustomConditions          []string             `json:"customConditions"`
	ModuleSuffixes            []string             `json:"moduleSuffixes"`
	RootDirs                  []string             `json:"rootDirs"`
	TypeRoots                 []string             `json:"typeRoots"`
	Types                     []string             `json:"types"`
	Paths                     [][2]json.RawMessage `json:"paths"`
	PathsBasePath             string               `json:"pathsBasePath"`
	OutDir                    string               `json:"outDir"`
	DeclarationDir            string               `json:"declarationDir"`
	RootDir                   string               `json:"rootDir"`
	ConfigFilePath            string               `json:"configFilePath"`
}

type request struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
	File string `json:"file"`
	Mode int    `json:"mode"`
	// The referenced project that the file belongs to, counted from 1.
	Redirect   int      `json:"redirect"`
	Extensions []string `json:"extensions"`
	Includes   []string `json:"includes"`
	Excludes   []string `json:"excludes"`
	Depth      int      `json:"depth"`
	Search     bool     `json:"search"`
	Text       string   `json:"text"`
}

type result struct {
	Kind                         string   `json:"kind"`
	Name                         string   `json:"name"`
	File                         string   `json:"file"`
	Mode                         int      `json:"mode"`
	ResolvedFileName             string   `json:"resolvedFileName"`
	OriginalPath                 string   `json:"originalPath"`
	Extension                    string   `json:"extension"`
	PackageId                    string   `json:"packageId"`
	IsExternalLibraryImport      bool     `json:"isExternalLibraryImport"`
	ResolvedUsingTsExtension     bool     `json:"resolvedUsingTsExtension"`
	ResolvedUsingExtraExtensions bool     `json:"resolvedUsingExtraExtensions"`
	AlternateResult              string   `json:"alternateResult"`
	Primary                      bool     `json:"primary"`
	Diagnostics                  []string `json:"diagnostics"`
	Traces                       []string `json:"traces"`
	List                         []string `json:"list,omitempty"`
}

type output struct {
	Name                  string   `json:"name"`
	Results               []result `json:"results"`
	AutomaticTypes        []string `json:"automaticTypes"`
	AutomaticTypesInOrder []string `json:"automaticTypesInOrder"`
	// What the resolver remembers of package.json files, sorted.
	PackageJsons []string `json:"packageJsons"`
	Error        string   `json:"error,omitempty"`
}

type host struct {
	fs  vfs.FS
	cwd tspath.RootedDirectoryPath
}

func (h *host) FS() vfs.FS                                      { return h.fs }
func (h *host) GetCurrentDirectory() tspath.RootedDirectoryPath { return h.cwd }

func rootedDirectory(path string, base tspath.RootedDirectoryPath) tspath.RootedDirectoryPath {
	if path == "" {
		return ""
	}
	return tspath.ToRootedDirectoryPath(path, base)
}

func rootedDirectories(paths []string, base tspath.RootedDirectoryPath) []tspath.RootedDirectoryPath {
	if paths == nil {
		return nil
	}
	result := make([]tspath.RootedDirectoryPath, len(paths))
	for i, path := range paths {
		result[i] = rootedDirectory(path, base)
	}
	return result
}

func rootedFile(path string, base tspath.RootedDirectoryPath) tspath.RootedFilePath {
	if path == "" {
		return ""
	}
	return tspath.ToRootedFilePath(path, base)
}

func ptr[T any](value T) *T { return &value }

func tristate(b *bool) core.Tristate {
	if b == nil {
		return core.TSUnknown
	}
	if *b {
		return core.TSTrue
	}
	return core.TSFalse
}

func formatTrace(d module.DiagAndArgs) string {
	parts := []string{string(d.Message.Key())}
	for _, a := range d.Args {
		parts = append(parts, fmt.Sprint(a))
	}
	return strings.Join(parts, "|")
}

func compilerOptions(o options, cwd tspath.RootedDirectoryPath) *core.CompilerOptions {
	opts := &core.CompilerOptions{
		Module:                    core.ModuleKind(o.Module),
		ModuleResolution:          core.ModuleResolutionKind(o.ModuleResolution),
		Jsx:                       core.JsxEmit(o.Jsx),
		ResolveJsonModule:         tristate(o.ResolveJsonModule),
		AllowJs:                   tristate(o.AllowJs),
		NoDtsResolution:           tristate(o.NoDtsResolution),
		PreserveSymlinks:          tristate(o.PreserveSymlinks),
		ResolvePackageJsonExports: tristate(o.ResolvePackageJsonExports),
		ResolvePackageJsonImports: tristate(o.ResolvePackageJsonImports),
		AllowArbitraryExtensions:  tristate(o.AllowArbitraryExtensions),
		CustomConditions:          o.CustomConditions,
		ModuleSuffixes:            o.ModuleSuffixes,
		RootDirs:                  rootedDirectories(o.RootDirs, cwd),
		TypeRoots:                 rootedDirectories(o.TypeRoots, cwd),
		Types:                     o.Types,
		PathsBasePath:             rootedDirectory(o.PathsBasePath, cwd),
		OutDir:                    rootedDirectory(o.OutDir, cwd),
		DeclarationDir:            rootedDirectory(o.DeclarationDir, cwd),
		RootDir:                   rootedDirectory(o.RootDir, cwd),
		ConfigFilePath:            rootedFile(o.ConfigFilePath, cwd),
		TraceResolution:           core.TSTrue,
	}
	if o.Paths != nil {
		paths := collections.NewOrderedMapWithSizeHint[string, []string](len(o.Paths))
		for _, entry := range o.Paths {
			var key string
			var values []string
			if err := json.Unmarshal(entry[0], &key); err != nil {
				panic(err)
			}
			if err := json.Unmarshal(entry[1], &values); err != nil {
				panic(err)
			}
			paths.Set(key, values)
		}
		opts.Paths = paths
	}
	return opts
}

type project struct {
	config     tspath.RootedFilePath
	options    *core.CompilerOptions
	extensions []string
	matcher    *contentmapper.FileMatcher
}

func (p *project) ConfigName() tspath.RootedFilePath                    { return p.config }
func (p *project) CompilerOptions() *core.CompilerOptions               { return p.options }
func (p *project) ContentMapperExtensions() []string                    { return p.extensions }
func (p *project) ContentMapperFileMatcher() *contentmapper.FileMatcher { return p.matcher }

func fileMatcher(m *mappers, cwd tspath.RootedDirectoryPath, caseSensitivity tspath.CaseSensitivity) ([]string, *contentmapper.FileMatcher) {
	if m == nil {
		return nil, nil
	}
	var extensions []string
	var list []*contentmapper.Mapper
	for _, one := range m.List {
		extensions = append(extensions, one.Extensions...)
		list = append(list, &contentmapper.Mapper{Definition: contentmapper.Definition{Extensions: one.Extensions, Include: one.Include}})
	}
	return extensions, contentmapper.NewFileMatcher(list, cwd, caseSensitivity)
}

func sorted(set *collections.Set[string]) string {
	keys := slices.Collect(maps.Keys(set.Keys()))
	slices.Sort(keys)
	return strings.Join(keys, ",")
}

// answer handles the requests that do not resolve a name.
func answer(req request, h *host, resolver *module.DefaultResolver) (list []string) {
	path := tspath.ToRootedFilePath(req.File, h.cwd)
	directory := tspath.ToRootedDirectoryPath(req.File, h.cwd)
	say := func(format string, args ...any) { list = append(list, fmt.Sprintf(format, args...)) }
	switch req.Kind {
	case "entrypoints":
		packageDirectory := directory.ResolveDirectory("node_modules/" + req.Name)
		info := resolver.GetPackageScopeForPath(packageDirectory)
		if info == nil || !info.Exists() {
			say("no package.json")
			return
		}
		say("scope %s", info.PackageDirectory)
		if info.PackageDirectory.AsDirectoryPath() != packageDirectory {
			return
		}
		for _, e := range resolver.GetEntrypointsFromPackageJsonInfo(info, req.Name, req.Search) {
			say("%s|%s|%s|%d|%s|%s", e.OriginalFileName, e.ResolvedFileName, e.ModuleSpecifier, e.Ending, sorted(e.IncludeConditions), sorted(e.ExcludeConditions))
		}
	case "glob":
		depth := req.Depth
		if depth == 0 {
			depth = vfsmatch.UnlimitedDepth
		}
		for _, f := range vfsmatch.ReadDirectory(h.fs, directory, req.Extensions, req.Excludes, req.Includes, depth) {
			say("%s", f)
		}
	case "walk":
		_ = vfs.WalkDir(h.fs, directory.AsPath(), func(path tspath.RootedPath, entry vfs.DirEntry, err error) error {
			if err != nil {
				say("missing %s", path)
				return err
			}
			kind := "file"
			if entry.IsDir() {
				kind = "directory"
			} else if entry.Type()&fs.ModeSymlink != 0 {
				kind = "link"
			}
			say("%s %s %s", kind, entry.Name(), path)
			if strings.HasPrefix(entry.Name(), "skip") {
				return vfs.SkipDir
			}
			if strings.HasPrefix(entry.Name(), "stop") {
				return vfs.SkipAll
			}
			return nil
		})
	case "list":
		entries := h.fs.GetAccessibleEntries(directory)
		for _, name := range entries.Files {
			_, link := entries.Symlinks[name]
			say("file %v %s", link, name)
		}
		for _, name := range entries.Directories {
			_, link := entries.Symlinks[name]
			say("directory %v %s", link, name)
		}
	case "stat":
		say("file %v, directory %v", h.fs.FileExists(path), h.fs.DirectoryExists(directory))
		if info := h.fs.Stat(path.AsPath()); info != nil {
			size := info.Size()
			if info.IsDir() {
				size = 0
			}
			say("directory %v, size %d", info.IsDir(), size)
		}
		say("real %s", h.fs.Realpath(path.AsPath()))
	case "read":
		text, ok := h.fs.ReadFile(path)
		hash := fnv.New64a()
		hash.Write([]byte(text))
		say("%v %d %016x", ok, len(text), hash.Sum64())
	case "write":
		say("%v", h.fs.WriteFile(path, req.Text) == nil)
	case "append":
		say("%v", h.fs.AppendFile(path, req.Text) == nil)
	case "times":
		modified := time.Unix(0, int64(req.Mode)*500_000_000)
		say("%v", h.fs.Chtimes(path.AsPath(), time.Unix(1, 0), modified) == nil)
		if info := h.fs.Stat(path.AsPath()); info != nil {
			say("%v", info.ModTime().Equal(modified))
		}
	case "remove":
		say("%v", h.fs.Remove(path.AsPath()) == nil)
	case "cache":
		cached := h.fs.(*cachedvfs.FS)
		switch req.Name {
		case "clear":
			cached.ClearCache()
		case "disable":
			cached.DisableAndClearCache()
		case "enable":
			cached.Enable()
		}
	default:
		panic("unknown request " + req.Kind)
	}
	return
}

func run(s scenario) (out output) {
	out.Name = s.Name
	defer func() {
		if r := recover(); r != nil {
			out.Error = fmt.Sprint(r)
		}
	}()
	files := map[string]*fstest.MapFile{}
	for path, raw := range s.Files {
		var text string
		if err := json.Unmarshal(raw, &text); err == nil {
			files[path] = &fstest.MapFile{Data: []byte(text)}
			continue
		}
		var link struct {
			Symlink string `json:"symlink"`
		}
		if err := json.Unmarshal(raw, &link); err != nil {
			panic(err)
		}
		files[path] = vfstest.Symlink(link.Symlink)
	}
	cwd := s.Cwd
	if cwd == "" {
		cwd = "/"
	}
	caseSensitivity := tspath.CaseInsensitive
	if s.CaseSensitive {
		caseSensitivity = tspath.CaseSensitive
	}
	var fileSystem vfs.FS
	if s.Disk {
		fileSystem = osvfs.FS()
		caseSensitivity = fileSystem.CaseSensitivity()
	} else {
		fileSystem = vfstest.FromMap(files, caseSensitivity)
	}
	if s.Cached {
		fileSystem = cachedvfs.From(fileSystem)
	}
	h := &host{fs: fileSystem, cwd: tspath.RootedDirectoryPathFromAbsolute(cwd)}
	o := s.Options
	opts := compilerOptions(o, h.cwd)
	var references []module.ResolvedProjectReference
	for _, r := range s.References {
		p := &project{config: rootedFile(r.Config, h.cwd), options: compilerOptions(r.Options, h.cwd)}
		p.extensions, p.matcher = fileMatcher(r.Mappers, h.cwd, caseSensitivity)
		references = append(references, p)
	}
	resolverOptions := module.ResolverOptions{Host: h, CompilerOptions: opts, TypingsLocation: rootedDirectory(s.Typings, h.cwd), ProjectName: "project"}
	if s.Mappers != nil {
		mapping := &module.ContentMapperResolution{}
		resolverOptions.ContentMappers = mapping
		mapping.Extensions, mapping.FileMatcher = fileMatcher(s.Mappers, h.cwd, caseSensitivity)
		mapping.ProjectReferenceExtensions = s.Mappers.SourceExts
		mapping.ProjectReferenceSources = &collections.Set[tspath.PathKey]{}
		for _, source := range s.Mappers.Sources {
			mapping.ProjectReferenceSources.Add(caseSensitivity.PathKey(rootedFile(source, h.cwd).AsPath()))
		}
	}
	resolver := module.NewResolver(resolverOptions)
	var modules module.Resolver = resolver
	if s.Static != nil {
		var entries []module.StaticResolutionEntry
		for _, e := range s.Static {
			entry := module.StaticResolutionEntry{ModuleName: e.Name, ContainingDirectory: rootedDirectory(e.Directory, h.cwd), Result: &module.ResolvedModule{ResolvedFileName: rootedFile(e.File, h.cwd)}}
			if e.Mode != nil {
				entry.ResolutionMode = (*core.ResolutionMode)(ptr(int32(*e.Mode)))
			}
			entries = append(entries, entry)
		}
		static, err := module.NewStaticResolutions(entries, true, h.cwd, caseSensitivity)
		if err != nil {
			panic(err)
		}
		modules = module.NewStaticResolver(resolver, static)
	}
	for _, req := range s.Requests {
		r := result{Kind: req.Kind, Name: req.Name, File: req.File, Mode: req.Mode, Diagnostics: []string{}, Traces: []string{}}
		var traces []module.DiagAndArgs
		var redirect module.ResolvedProjectReference
		if req.Redirect > 0 {
			redirect = references[req.Redirect-1]
		}
		if req.Kind == "module" || req.Kind == "package" || req.Kind == "config" {
			var m *module.ResolvedModule
			var t []module.DiagAndArgs
			switch file := tspath.ToRootedFilePath(req.File, h.cwd); req.Kind {
			case "module":
				m, t, _ = modules.ResolveModuleName(req.Name, file, core.ResolutionMode(req.Mode), redirect)
			case "package":
				m = resolver.ResolvePackageDirectory(req.Name, file, core.ResolutionMode(req.Mode), redirect)
			case "config":
				m = module.ResolveConfig(req.Name, file, h.fs)
			}
			if m == nil {
				m = &module.ResolvedModule{}
			}
			traces = t
			r.ResolvedFileName = m.ResolvedFileName.AsString()
			r.OriginalPath = m.OriginalPath.AsString()
			r.Extension = m.Extension
			if m.PackageId.Name != "" {
				r.PackageId = m.PackageId.String()
			}
			r.IsExternalLibraryImport = m.IsExternalLibraryImport
			r.ResolvedUsingTsExtension = m.ResolvedUsingTsExtension
			r.ResolvedUsingExtraExtensions = m.ResolvedUsingExtraExtensions
			r.AlternateResult = m.AlternateResult.AsString()
			for _, d := range m.ResolutionDiagnostics {
				r.Diagnostics = append(r.Diagnostics, fmt.Sprintf("%d:%s", d.Code(), d.String()))
			}
			if m.UnclaimedContentMapperFile != "" {
				r.List = append(r.List, "unclaimed "+m.UnclaimedContentMapperFile.AsString())
			}
		} else if req.Kind != "type" {
			r.List = answer(req, h, resolver)
		} else {
			m, t := resolver.ResolveTypeReferenceDirective(req.Name, tspath.ToRootedFilePath(req.File, h.cwd), core.ResolutionMode(req.Mode), redirect)
			traces = t
			r.ResolvedFileName = m.ResolvedFileName.AsString()
			r.OriginalPath = m.OriginalPath.AsString()
			if m.PackageId.Name != "" {
				r.PackageId = m.PackageId.String()
			}
			r.IsExternalLibraryImport = m.IsExternalLibraryImport
			r.Primary = m.Primary
			for _, d := range m.ResolutionDiagnostics {
				r.Diagnostics = append(r.Diagnostics, fmt.Sprintf("%d:%s", d.Code(), d.String()))
			}
		}
		for _, t := range traces {
			r.Traces = append(r.Traces, formatTrace(t))
		}
		out.Results = append(out.Results, r)
	}
	out.AutomaticTypes = module.GetAutomaticTypeDirectiveNames(opts, resolver.BaseDirectory(), h.fs)
	out.AutomaticTypesInOrder = slices.Clone(out.AutomaticTypes)
	sort.Strings(out.AutomaticTypes)
	resolver.PackageJsonCacheEntries(func(key tspath.PathKey, value *packagejson.InfoCacheEntry) bool {
		out.PackageJsons = append(out.PackageJsons, fmt.Sprintf("%s|%v|%v|%s", key, value.DirectoryExists, value.Exists(), value.PackageDirectory))
		return true
	})
	sort.Strings(out.PackageJsons)
	return out
}

// memoryLimit is several times what the largest scenario needs.
const memoryLimit = 2 << 30

var current atomic.Pointer[string]

// limitMemory stops the program before it can take all memory of the computer. `"imports": {"#*": "#x*"}` in a package.json makes the resolver
// recurse without end with longer and longer names, which reached 136 GB once.
func limitMemory() {
	total := []metrics.Sample{{Name: "/memory/classes/total:bytes"}}
	for {
		if metrics.Read(total); total[0].Value.Uint64() > memoryLimit {
			fmt.Fprintf(os.Stderr, "more than %d MB of memory for the scenario %q\n", memoryLimit>>20, *current.Load())
			os.Exit(3)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func main() {
	current.Store(new(string))
	go limitMemory()
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 64<<20), 64<<20)
	w := bufio.NewWriter(os.Stdout)
	defer w.Flush()
	for scanner.Scan() {
		var s scenario
		if err := json.Unmarshal(scanner.Bytes(), &s); err != nil {
			panic(err)
		}
		current.Store(&s.Name)
		b, err := json.Marshal(run(s))
		if err != nil {
			panic(err)
		}
		w.Write(b)
		w.WriteByte('\n')
	}
}
