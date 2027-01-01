// tsrs-oracle-program: ground truth for loading a program.
//
// Reads JSON-lines scenarios on stdin and writes one JSON line per scenario with everything that a
// loaded program says about its files. Each scenario has its files, or takes the real file system
// ("disk"). "args" is a command line, "config" a tsconfig.json for which "args" are the options of
// the command line. "useSource" loads the sources of referenced projects as editors do. "edits" are
// new texts for files, one after the other, once the program is loaded. With --runExternalCode among
// the options content mappers run as real processes.
//
//	tsrs-oracle-program [-full] [-libs FILE] < scenarios
//
// -libs names a JSON object with small library files, which stand for the real ones in scenarios
// with "smallLibs". Without -full only a hash of the lines is written.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"hash/fnv"
	"os"
	"runtime"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/collections"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/contentmapper"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/locale"
	"github.com/microsoft/TypeScript/tsc/internal/module"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/osvfs"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

type scenario struct {
	Name          string                     `json:"name"`
	Cwd           string                     `json:"cwd"`
	CaseSensitive bool                       `json:"caseSensitive"`
	Disk          bool                       `json:"disk"`
	SmallLibs     bool                       `json:"smallLibs"`
	Libs          string                     `json:"libs"` // a folder with library files
	UseSource     bool                       `json:"useSource"`
	Files         map[string]json.RawMessage `json:"files"`
	Args          []string                   `json:"args"`
	Config        string                     `json:"config"`
	Edits         []edit                     `json:"edits"`
}

// edit gives a file another text once the program is loaded, as in an editor.
type edit struct {
	Path string `json:"path"`
	Text string `json:"text"`
}

type output struct {
	Name  string   `json:"name"`
	Hash  string   `json:"hash"`
	Lines []string `json:"lines,omitempty"`
	Error string   `json:"error,omitempty"`
}

const smallLibsDirectory = "/.libs"

var smallLibs map[string]string

func (o *output) add(name string, values ...any) {
	line := name
	for _, value := range values {
		line += "|" + fmt.Sprint(value)
	}
	o.Lines = append(o.Lines, escaped(line))
}

// escaped writes bytes that aren't UTF-8 in a way that JSON keeps.
func escaped(text string) string {
	if utf8.ValidString(text) {
		return text
	}
	var b strings.Builder
	for i, r := range text {
		if r == utf8.RuneError {
			if _, size := utf8.DecodeRuneInString(text[i:]); size == 1 {
				fmt.Fprintf(&b, "\\x%02x", text[i])
				continue
			}
		}
		b.WriteRune(r)
	}
	return b.String()
}

func (o *output) diagnostic(name string, d *ast.Diagnostic) {
	file := ""
	if d.File() != nil {
		file = d.File().FileName().AsString()
	}
	// The Blood version has the text of a diagnostic as UTF-8.
	o.add(name, file, d.Pos(), d.End(), d.Source()+fmt.Sprint(d.Code()), d.Category(), strings.ToValidUTF8(d.Localize(locale.Default), "\uFFFD"))
	for _, chain := range d.MessageChain() {
		o.diagnostic(name+" chain", chain)
	}
	for _, related := range d.RelatedInformation() {
		o.diagnostic(name+" related", related)
	}
}

func (o *output) diagnostics(name string, list []*ast.Diagnostic) {
	for _, d := range list {
		o.diagnostic(name, d)
	}
}

func (o *output) resolutions(name string, lines []string) {
	slices.Sort(lines)
	for _, line := range lines {
		o.add(name, line)
	}
}

// host gives each config only once, as the caches of the language server do, so that its content
// mappers stay the same ones.
type host struct {
	compiler.CompilerHost
	configs *collections.SyncMap[tspath.PathKey, *configEntry]
}

type configEntry struct {
	once   sync.Once
	config *tsoptions.ParsedCommandLine
}

func (h *host) GetResolvedProjectReference(fileName tspath.RootedFilePath, path tspath.PathKey) *tsoptions.ParsedCommandLine {
	entry, _ := h.configs.LoadOrStore(path, &configEntry{})
	entry.once.Do(func() { entry.config = h.CompilerHost.GetResolvedProjectReference(fileName, path) })
	return entry.config
}

// contentMappers is getContentMapperProject of tsc, and newContentMapperProjects of the language
// server for a program that loads the sources of referenced projects.
func (s *scenario) contentMappers(h contentmapper.Host, root *tsoptions.ParsedCommandLine, compilerHost *host, caseSensitivity tspath.CaseSensitivity) contentmapper.Project {
	project := func(config *tsoptions.ParsedCommandLine) contentmapper.Project {
		if config == nil || len(config.ContentMappers()) == 0 {
			return nil
		}
		return h.Project(contentmapper.ProjectSpec{ConfigFileName: config.ConfigName(), Mappers: config.ContentMappers(), CompilerOptions: config.CompilerOptions()})
	}
	if !s.UseSource {
		return project(root)
	}
	all := &editorProjects{byMapper: map[*contentmapper.Mapper]contentmapper.Project{}}
	seen := collections.Set[tspath.RootedFilePath]{}
	var add func(config *tsoptions.ParsedCommandLine)
	add = func(config *tsoptions.ParsedCommandLine) {
		if config == nil || !seen.AddIfAbsent(config.ConfigName()) {
			return
		}
		if one := project(config); one != nil {
			all.projects = append(all.projects, one)
			for _, mapper := range config.ContentMappers() {
				all.byMapper[mapper] = one
			}
		}
		for _, name := range config.ResolvedProjectReferencePaths() {
			add(compilerHost.GetResolvedProjectReference(name, caseSensitivity.PathKey(name.AsPath())))
		}
	}
	add(root)
	if len(all.projects) == 0 {
		return nil
	}
	return all
}

// editorProjects has what a program uses of contentMapperProjects in internal/project, which can't
// be imported.
type editorProjects struct {
	contentmapper.Project
	projects []contentmapper.Project
	byMapper map[*contentmapper.Mapper]contentmapper.Project
}

func (p *editorProjects) Identity(mapper *contentmapper.Mapper) (string, error) {
	if project := p.byMapper[mapper]; project != nil {
		return project.Identity(mapper)
	}
	return "", nil
}

func (p *editorProjects) Transform(mapper *contentmapper.Mapper, request contentmapper.Request) (contentmapper.Result, error) {
	project := p.byMapper[mapper]
	if project == nil {
		return contentmapper.Result{}, contentmapper.ErrProjectUnavailable
	}
	return project.Transform(mapper, request)
}

func (p *editorProjects) Diagnostics() []contentmapper.OptionDiagnostic {
	var result []contentmapper.OptionDiagnostic
	for _, project := range p.projects {
		result = append(result, project.Diagnostics()...)
	}
	return result
}

func (p *editorProjects) Close() error {
	for _, project := range p.projects {
		_ = project.Close()
	}
	return nil
}

func (o *output) run(s *scenario) {
	cwd := tspath.RootedDirectoryPath(core.IfElse(s.Cwd == "", "/", s.Cwd))
	caseSensitivity := core.IfElse(s.CaseSensitive, tspath.CaseSensitive, tspath.CaseInsensitive)
	files := map[string]any{}
	for path, raw := range s.Files {
		var text string
		if json.Unmarshal(raw, &text) == nil {
			files[path] = text
			continue
		}
		var link struct{ Symlink string }
		if err := json.Unmarshal(raw, &link); err != nil {
			panic(err)
		}
		files[path] = vfstest.Symlink(link.Symlink)
	}
	libs := bundled.LibPath()
	if s.Libs != "" {
		libs = tspath.RootedDirectoryPath(s.Libs)
	}
	if s.SmallLibs {
		libs = smallLibsDirectory
		for name, text := range smallLibs {
			files[smallLibsDirectory+"/"+name] = text
		}
	}
	var fs vfs.FS
	if s.Disk {
		fs = bundled.WrapFS(osvfs.FS())
	} else {
		fs = bundled.WrapFS(vfstest.FromMap(files, caseSensitivity))
	}

	parseHost := tsoptions.NewDefaultParseConfigHost(fs)
	parsed := tsoptions.ParseCommandLine(s.Args, fs, cwd)
	if s.Config != "" {
		raw := collections.NewOrderedMapWithSizeHint[string, any](1)
		raw.Set("compilerOptions", parsed.Raw)
		config, errors := tsoptions.GetParsedCommandLineOfConfigFile(tspath.ToRootedFilePath(s.Config, cwd), parsed.CompilerOptions(), raw, parseHost, nil)
		if config == nil {
			o.diagnostics("config", errors)
			return
		}
		parsed = config
	}

	var configs collections.SyncMap[tspath.PathKey, *configEntry]
	var mappers contentmapper.Project
	newHost := func(fs vfs.FS) *host {
		return &host{compiler.NewCompilerHost(fs, libs, nil, func(message *diagnostics.Message, args ...any) {
			o.add("trace", message.Localize(locale.Default, args...))
		}, mappers), &configs}
	}
	if parsed.CompilerOptions().RunExternalCode.IsTrue() {
		mapperHost := contentmapper.NewHost(context.Background(), contentmapper.SpawnerFunc(spawnProcess), locale.Default)
		defer mapperHost.Close()
		if mappers = s.contentMappers(mapperHost, parsed, newHost(fs), caseSensitivity); mappers != nil {
			defer mappers.Close()
		}
	}
	start := time.Now()
	program, err := compiler.NewProgram(context.Background(), compiler.ProgramOptions{
		ProgramConfig: compiler.ProgramConfig{Config: parsed, UseSourceOfProjectReference: s.UseSource, SingleThreaded: core.TSTrue},
		ProgramHosts:  compiler.ProgramHosts{Host: newHost(fs)},
	})
	if err != nil {
		panic(err)
	}
	if os.Getenv("ORACLE_TIME") != "" {
		fmt.Fprintf(os.Stderr, "%s: %v\n", s.Name, time.Since(start))
	}
	o.program(program, cwd, len(s.Edits) == 0)
	for _, edit := range s.Edits {
		path := program.PathKeyForFileName(tspath.ToRootedFilePath(edit.Path, cwd))
		if program.GetSourceFileByPath(path) == nil {
			o.add("not in the program", edit.Path)
			continue
		}
		files[edit.Path] = edit.Text
		updated, _, reused, err := program.UpdateProgram(context.Background(), path, newHost(bundled.WrapFS(vfstest.FromMap(files, caseSensitivity))), nil, nil)
		if err != nil {
			panic(err)
		}
		program = updated
		o.add("edit", edit.Path, reused)
		o.program(program, cwd, false)
	}
}

func packageID(id module.PackageId) string {
	if id.Name == "" {
		return ""
	}
	return id.String()
}

// program writes what a program says. The question for the common directory comes last and only without
// edits: Go then also notes the files outside of it, and a program after an edit has them as errors.
func (o *output) program(p *compiler.Program, cwd tspath.RootedDirectoryPath, withDirectory bool) {
	// As in tsc. The first call decides how names are shown in some texts of the second.
	p.GetProgramDiagnostics()
	var explained strings.Builder
	p.ExplainFiles(context.Background(), &explained, locale.Default, cwd)
	for line := range strings.SplitSeq(strings.TrimSuffix(explained.String(), "\n"), "\n") {
		o.add("explain", strings.ToValidUTF8(line, "\uFFFD"))
	}
	modules := p.GetResolvedModules()
	types := p.GetResolvedTypeReferenceDirectives()
	names := func(path tspath.PathKey) {
		var lines []string
		for key, r := range modules[path] {
			lines = append(lines, strings.Join([]string{key.Name, fmt.Sprint(int(key.Mode)), r.ResolvedFileName.AsString(), packageID(r.PackageId), fmt.Sprint(r.IsExternalLibraryImport)}, "|"))
		}
		o.resolutions("module", lines)
		lines = nil
		for key, r := range types[path] {
			lines = append(lines, strings.Join([]string{key.Name, fmt.Sprint(int(key.Mode)), r.ResolvedFileName.AsString(), packageID(r.PackageId), fmt.Sprint(r.IsExternalLibraryImport)}, "|"))
		}
		o.resolutions("type", lines)
	}
	seen := collections.Set[tspath.PathKey]{}
	for _, file := range p.GetSourceFiles() {
		meta := p.GetSourceFileMetaData(file.PathKey())
		kind := meta.PackageJsonType
		if kind != "" && kind != "module" && kind != "commonjs" {
			kind = "other" // nothing asks for more
		}
		o.add("file", file.FileName(), file.PathKey(), kind, meta.PackageJsonDirectory, int(meta.ImpliedNodeFormat), int(p.GetImpliedNodeFormatForEmit(file)), int(p.GetEmitModuleFormatOfFile(file)),
			int(p.GetDefaultResolutionModeForFile(file)), p.IsSourceFileFromExternalLibrary(file), p.IsSourceFileDefaultLibrary(file.PathKey()), p.IsLibFile(file), ast.IsExternalOrCommonJSModule(file),
			p.SourceFileMayBeEmitted(file, false), p.SourceFileMayBeEmitted(file, true), p.SkipTypeChecking(file, false), p.IsSourceFromProjectReference(file.PathKey()))
		if file.IsContentMapped() {
			canonical := ""
			if file.IsContentMapperSupplemental() {
				canonical = file.CanonicalSourceFile().FileName().AsString()
			}
			var segments strings.Builder
			if file.SpanMap() != nil {
				for _, segment := range file.SpanMap().Segments() {
					fmt.Fprintf(&segments, "%d-%d=%d-%d ", segment.VirtualStart, segment.VirtualEnd, segment.OriginalStart, segment.OriginalEnd)
				}
			}
			mapper := "none"
			if found := p.GetContentMapper(file); found != nil {
				mapper = found.DiagnosticName()
			}
			o.add("mapped", file.ContentMapper(), file.ContentMapperTransformIdentity(), file.VirtualFileName(), int(file.ScriptKind), file.IsContentMapperFailureStub(), canonical, len(file.SupplementalSourceFiles()),
				len(file.DiagnosticDirectives()), mapper, segments.String(), len(file.OriginalText()), file.Text())
		}
		reference, specifier := p.GetJSXRuntimeImportSpecifier(file.PathKey())
		if specifier != nil {
			o.add("jsx", reference)
		}
		if helpers := p.GetImportHelpersImportSpecifier(file.PathKey()); helpers != nil {
			o.add("helpers", helpers.Text())
		}
		for _, target := range p.GetRedirectTargets(file.PathKey()) {
			o.add("redirect target", target)
		}
		for i := range file.Imports() {
			o.add("mode", int(p.GetModeForUsageLocation(file, file.Imports()[i])), int(p.GetEmitSyntaxForUsageLocation(file, file.Imports()[i])))
		}
		for _, reference := range file.ReferencedFiles {
			if found := p.GetSourceFileFromReference(file, reference); found != nil {
				o.add("reference", found.FileName())
			}
		}
		for _, reference := range file.LibReferenceDirectives {
			if found := p.GetLibFileFromReference(reference); found != nil {
				o.add("lib reference", found.FileName())
			}
		}
		o.diagnostics("include", p.GetIncludeProcessorDiagnostics(file))
		o.add("scope", p.GetNearestAncestorDirectoryWithPackageJson(file.FileName().Directory()))
		names(file.PathKey())
		seen.Add(file.PathKey())
	}
	// The automatic type directives and the replaced library files have files that don't exist.
	var others []tspath.PathKey
	for path := range modules {
		if !seen.Has(path) {
			others = append(others, path)
		}
	}
	for path := range types {
		if !seen.Has(path) && !slices.Contains(others, path) {
			others = append(others, path)
		}
	}
	slices.Sort(others)
	for _, path := range others {
		o.add("other", path)
		names(path)
	}
	for _, step := range p.GetResolvedProjectReferences() {
		if step == nil {
			o.add("project", "nil")
		} else {
			o.add("project", step.ConfigName())
		}
	}
	var packages []string
	for name, hasTypes := range p.GetPackagesMap() {
		packages = append(packages, name+"|"+fmt.Sprint(hasTypes))
	}
	o.resolutions("package", packages)
	o.resolutions("imported package", slices.Collect(keys(p.ResolvedPackageNames())))
	o.resolutions("missing package", slices.Collect(keys(p.UnresolvedPackageNames())))
	o.resolutions("deep import", slices.Collect(keys(p.DeepImportPackageNames())))
	// How a link is spelled depends on the order of a map. tools/oracle/modulespecifiers compares that, too.
	var links []string
	for path, link := range p.GetSymlinkCache().Directories().Range {
		links = append(links, string(path)+"|"+string(link.RealPath))
	}
	o.resolutions("link", links)
	links = nil
	for path, real := range p.GetSymlinkCache().Files().Range {
		links = append(links, string(path)+"|"+string(p.PathKeyForFileName(real)))
	}
	o.resolutions("linked file", links)
	if withDirectory {
		o.add("common directory", p.CommonSourceDirectory())
	}
	o.add("counts", p.LineCount(), p.IdentifierCount(), p.HasTSFile(), p.UsesUriStyleNodeCoreModules() == core.TSTrue)
	o.resolutions("unresolved", slices.Collect(keys(p.GetUnresolvedImports())))
	o.diagnostics("config", p.GetConfigFileParsingDiagnostics())
	o.diagnostics("program", p.GetProgramDiagnostics())
	o.diagnostics("options", p.GetOptionsDiagnostics())
	o.diagnostics("syntax", p.GetSyntacticDiagnostics(context.Background(), nil))
	o.diagnostics("bind", p.GetBindDiagnostics(context.Background(), nil))
	symbols := 0
	for _, file := range p.SourceFiles() {
		symbols += file.SymbolCount // not SymbolCount of the program, which makes checkers
	}
	o.add("symbols", symbols)
}

func keys(set *collections.Set[string]) func(func(string) bool) {
	return func(yield func(string) bool) {
		if set == nil {
			return
		}
		for key := range set.Keys() {
			if !yield(key) {
				return
			}
		}
	}
}

// watchMemory ends the program before it takes the whole machine: a mistake in the resolver once took 136 GB.
func watchMemory() {
	debug.SetMemoryLimit(1 << 30)
	go func() {
		for {
			var stats runtime.MemStats
			runtime.ReadMemStats(&stats)
			if stats.HeapAlloc > 2<<30 {
				fmt.Fprintln(os.Stderr, "stopped at 2 GB of memory")
				os.Exit(3)
			}
			time.Sleep(200 * time.Millisecond)
		}
	}()
}

func main() {
	if len(os.Args) == 3 && os.Args[1] == "mapper" {
		runMapper(os.Args[2])
		return
	}
	full := flag.Bool("full", false, "write the lines")
	libs := flag.String("libs", "", "small library files")
	flag.Parse()
	watchMemory()
	if *libs != "" {
		text, err := os.ReadFile(*libs)
		if err != nil {
			panic(err)
		}
		if err := json.Unmarshal(text, &smallLibs); err != nil {
			panic(err)
		}
	}
	out := bufio.NewWriterSize(os.Stdout, 1<<20)
	defer out.Flush()
	encoder := json.NewEncoder(out)
	encoder.SetEscapeHTML(false)
	decoder := json.NewDecoder(bufio.NewReaderSize(os.Stdin, 1<<20))
	for decoder.More() {
		var s scenario
		if err := decoder.Decode(&s); err != nil {
			panic(err)
		}
		o := output{Name: s.Name, Lines: []string{}}
		func() {
			defer func() {
				if err := recover(); err != nil {
					o.Error = fmt.Sprint(err)
					if os.Getenv("ORACLE_STACK") != "" {
						debug.PrintStack()
					}
				}
			}()
			o.run(&s)
		}()
		hash := fnv.New64a()
		for i, line := range o.Lines {
			// json/v2 chooses one of the two for each process, so that nobody relies on the text.
			line = strings.ReplaceAll(line, "json: unable to ", "json: cannot ")
			o.Lines[i] = line
			hash.Write([]byte(line))
			hash.Write([]byte{'\n'})
		}
		o.Hash = fmt.Sprintf("%016x", hash.Sum64())
		if !*full {
			o.Lines = nil
		}
		if err := encoder.Encode(o); err != nil {
			panic(err)
		}
	}
}
