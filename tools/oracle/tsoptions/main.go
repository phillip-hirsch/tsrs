// tsrs-oracle-tsoptions: ground truth for tsconfig.json files and command lines.
//
// Reads JSON-lines scenarios on stdin and writes one JSON line per scenario with everything that
// the parsed config or command line says. Each scenario has its files, or takes the real file
// system ("disk"), and a kind:
//
//	command, build  parse "args"
//	config          read each of "configs"; "args" are the options of the command line
//	source, json    parse "text" as "configs"[0] with the base path "base"; json goes through a plain value
//	raw             parse "text" as the options of an API
//	affects         parse "args" and "others", and tell what the difference affects
//	locale          tell which of "args" are locales
//
// "probes" are files and directories to ask about, "later" has files that are added before the
// names of the files are read again. With "latin1", each character of the texts, the arguments and
// the probes is a byte.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"os"
	"reflect"
	"runtime/debug"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/collections"
	"github.com/microsoft/TypeScript/tsc/internal/contentmapper"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	tsjson "github.com/microsoft/TypeScript/tsc/internal/json"
	"github.com/microsoft/TypeScript/tsc/internal/locale"
	"github.com/microsoft/TypeScript/tsc/internal/outputpaths"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/osvfs"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

type scenario struct {
	Name          string                     `json:"name"`
	Kind          string                     `json:"kind"`
	Cwd           string                     `json:"cwd"`
	CaseSensitive bool                       `json:"caseSensitive"`
	Disk          bool                       `json:"disk"`
	Latin1        bool                       `json:"latin1"`
	Files         map[string]json.RawMessage `json:"files"`
	Later         map[string]string          `json:"later"`
	Args          []string                   `json:"args"`
	Others        []string                   `json:"others"`
	Configs       []string                   `json:"configs"`
	Text          string                     `json:"text"`
	Texts         []string                   `json:"texts"`
	Base          string                     `json:"base"`
	Workspace     []string                   `json:"workspace"`
	Probes        []string                   `json:"probes"`
}

func (s *scenario) bytes(text string) string {
	if !s.Latin1 {
		return text
	}
	result := make([]byte, 0, len(text))
	for _, r := range text {
		result = append(result, byte(r))
	}
	return string(result)
}

func (s *scenario) all(texts []string) []string {
	return core.Map(texts, s.bytes)
}

type output struct {
	Name  string   `json:"name"`
	Lines []string `json:"lines"`
	Error string   `json:"error,omitempty"`
}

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

func (o *output) sorted(name string, lines []string) {
	slices.Sort(lines)
	for _, line := range lines {
		o.add(name, line)
	}
}

// host has the rule of the language server for the packages of content mappers.
type host struct {
	fs        vfs.FS
	workspace []tspath.RootedDirectoryPath
}

func (h *host) FS() vfs.FS { return h.fs }

func (h *host) IsContentMapperPackageAllowed(packageDirectory tspath.RootedDirectoryPath) bool {
	if h.workspace == nil {
		return true
	}
	path := packageDirectory.AsPath()
	return slices.ContainsFunc(h.workspace, func(root tspath.RootedDirectoryPath) bool {
		if tspath.CaseSensitive.ContainsPath(root, path) {
			return true
		}
		for ancestor := path; ; {
			if h.fs.CaseSensitivity().ComparePaths(ancestor, root.AsPath()) == 0 {
				return h.fs.Realpath(root.AsPath()) == h.fs.Realpath(ancestor)
			}
			parent := ancestor.Directory().AsPath()
			if parent == ancestor {
				return false
			}
			ancestor = parent
		}
	})
}

func marshal(value any) string {
	text, err := tsjson.Marshal(value)
	if err != nil {
		return "no JSON"
	}
	return string(text)
}

// fields prints the fields of a struct with options that are set.
// What Go makes of a float that an integer type doesn't have depends on the processor: arm64 gives the nearest number, amd64 always the smallest one.
// So the comparison doesn't tell the two ends of the type from each other. Whether two configs are equal can depend on it, too, if one has a number above the type
// and the other one below. The random configs with the same file name never do.
const outOfRange = "out of range"

// The only such number in the text of --showConfig. No string in it has a line break.
const depthInConfig = "\n        \"maxNodeModuleJsDepth\": "

var outOfRangeInConfig = strings.NewReplacer(depthInConfig+"9223372036854775807", depthInConfig+outOfRange, depthInConfig+"-9223372036854775808", depthInConfig+outOfRange)

func number(n, smallest, largest int64) any {
	if n == smallest || n == largest {
		return outOfRange
	}
	return n
}

func (o *output) fields(name string, options any) {
	v := reflect.ValueOf(options)
	if v.IsNil() {
		o.add(name, "nil")
		return
	}
	v = v.Elem()
	for i := range v.NumField() {
		value, field := v.Field(i), v.Type().Field(i)
		if !field.IsExported() || value.IsZero() {
			continue
		}
		key, _, _ := strings.Cut(field.Tag.Get("json"), ",")
		switch value.Kind() {
		case reflect.Int32:
			o.add(name, key, number(value.Int(), math.MinInt32, math.MaxInt32))
		case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int64, reflect.Uint8:
			if value.CanInt() {
				o.add(name, key, value.Int())
			} else {
				o.add(name, key, value.Uint())
			}
		default:
			if plugins, ok := value.Interface().([]core.PluginImport); ok {
				names := make([]string, 0, len(plugins))
				for _, plugin := range plugins {
					names = append(names, plugin.Name)
				}
				o.add(name, key, marshal(names))
				continue
			}
			if n, ok := value.Interface().(*int); ok {
				o.add(name, key, number(int64(*n), math.MinInt64, math.MaxInt64))
				continue
			}
			o.add(name, key, marshal(value.Interface()))
		}
	}
}

func (o *output) diagnostic(name string, d *ast.Diagnostic) {
	if d == nil {
		o.add(name, "nil")
		return
	}
	file := ""
	if d.File() != nil {
		file = d.File().FileName().AsString()
	}
	// The Blood version has the text of a diagnostic as UTF-8.
	o.add(name, file, d.Pos(), d.End(), d.Code(), d.Category(), strings.ToValidUTF8(d.Localize(locale.Default), "\uFFFD"))
	for _, related := range d.RelatedInformation() {
		o.diagnostic(name+" related", related)
	}
}

func (o *output) diagnostics(name string, list []*ast.Diagnostic) {
	for _, d := range list {
		o.diagnostic(name, d)
	}
}

func pairs(m map[string]string) string {
	if m == nil {
		return "nil"
	}
	var list []string
	for _, key := range slices.Sorted(maps.Keys(m)) {
		list = append(list, key+"="+m[key])
	}
	return strings.Join(list, ",")
}

func list[T ~string](values []T) string {
	if values == nil {
		return "nil"
	}
	return fmt.Sprintf("%d:%s", len(values), strings.Join(core.Map(values, func(value T) string { return string(value) }), ","))
}

func (o *output) mapper(m *contentmapper.Mapper) {
	extensions := m.Extensions
	if extensions == nil {
		extensions = []string{}
	}
	o.add("mapper", m.Package, list(extensions), list(m.Include), pairs(m.Definition.OutputExtensions), string(m.Options), m.Options == nil)
	o.add("manifest", m.Name, m.Version, list(append([]string{}, m.Exec...)), list(append([]string{}, m.Manifest.CompilerOptions...)), m.DynamicConfig, pairs(m.Manifest.DefaultOutputExtensions), list(m.DefaultExtensions))
	o.add("mapper place", m.PackageDirectory, m.Identity())
	for _, extension := range append([]string{".js", ".json", ".d.ts", ".TS"}, extensions...) {
		o.add("virtual extension", extension, contentmapper.IsSupportedVirtualExtension(string(extension)))
	}
}

func location(file *ast.SourceFile, loc core.TextRange) string {
	if file == nil {
		return "nowhere"
	}
	return fmt.Sprintf("%s %d-%d", file.FileName(), loc.Pos(), loc.End())
}

func (o *output) commandLine(s *scenario, p *tsoptions.ParsedCommandLine, fs vfs.FS, cwd tspath.RootedDirectoryPath) {
	o.fields("option", p.CompilerOptions())
	o.fields("typeAcquisition", p.TypeAcquisition())
	o.add("raw", marshal(p.Raw))
	if p.CompileOnSave != nil {
		o.add("compileOnSave", *p.CompileOnSave)
	}
	for i, file := range p.FileNames() {
		o.add("file", file, p.RootFileNameForDiagnostic(i))
	}
	o.add("literal", len(p.LiteralFileNames()), p.FilePaths().Len())
	for i, reference := range p.ProjectReferences() {
		o.add("reference", reference.Path, reference.OriginalPath, reference.Circular)
		o.diagnostic("reference error", tsoptions.CreateDiagnosticAtReferenceSyntax(p, i, diagnostics.File_0_not_found, reference.Path))
	}
	for _, path := range p.ResolvedProjectReferencePaths() {
		o.add("reference path", path)
	}
	o.diagnostics("error", p.GetConfigFileParsingDiagnostics())
	o.add("errors", len(p.Errors))
	for _, file := range p.ExtendedSourceFiles() {
		o.add("extended", file)
	}
	o.add("name", p.ConfigName(), p.ConfigFileName(), p.BaseDirectory())
	hasConfig := s.Kind != "command" // Go can't answer the questions about "include" without one
	if hasConfig {
		var directories []string
		for path, recursive := range p.WildcardDirectories() {
			directories = append(directories, fmt.Sprint(path, " ", recursive))
		}
		o.sorted("wildcard", directories)
		var globs []string
		for _, glob := range p.WildcardDirectoryGlobs() {
			globs = append(globs, glob.String())
		}
		o.sorted("glob", globs)
	}
	for i, mapper := range p.ContentMappers() {
		o.mapper(mapper)
		if i == 0 {
			o.add("mapper location", location(tsoptions.GetContentMapperDiagnosticLocation(p, mapper)))
		}
		for _, path := range [][]contentmapper.OptionPathSegment{{}, {{Property: "a"}}, {{Property: "b"}, {Index: 1, IsIndex: true}}, {{Property: "b"}, {Index: 0, IsIndex: true}, {Property: "c"}}} {
			o.add("mapper option", location(tsoptions.GetContentMapperOptionDiagnosticLocation(p, mapper, path)))
		}
	}
	o.add("mapper extensions", list(append([]string{}, p.ContentMapperExtensions()...)))
	for _, rewrite := range p.ContentMapperExtensionRewrites() {
		o.add("rewrite", rewrite)
	}
	for _, text := range s.Probes {
		if !hasConfig {
			break
		}
		path := tspath.ToRootedFilePath(s.bytes(text), cwd)
		key := p.CaseSensitivity().PathKey(path.AsPath())
		spec, isDefault := p.GetMatchedIncludeSpec(path)
		mapper := -1
		if found := p.GetContentMapperForFileName(path); found != nil {
			mapper = slices.Index(p.ContentMappers(), found)
		}
		o.add("probe", path, p.GetMatchedFileSpec(path), spec, isDefault, p.PossiblyMatchesFileName(path), p.PossiblyMatchesDirectoryName(key),
			p.IsExcludedDirectory(tspath.RootedDirectoryPathFromPath(path.AsPath())), mapper, p.ContentMapperExtensionForFileName(path))
	}
	o.outputs(p)
	show := tsoptions.ConvertToTSConfig(p, core.IfElse(p.ConfigName() != "", p.ConfigName(), cwd.ResolveFile("tsconfig.json")))
	var text strings.Builder
	if err := tsjson.MarshalIndentWrite(&text, show, "", "    "); err != nil {
		o.add("show", "no JSON")
	} else {
		o.add("show", outOfRangeInConfig.Replace(text.String()))
	}
}

func (o *output) outputs(p *tsoptions.ParsedCommandLine) {
	o.add("common directory", p.CommonSourceDirectory())
	for file := range p.GetOutputFileNames() {
		o.add("output", file)
	}
	o.add("build info", p.GetBuildInfoFileName())
	o.add("default lib", tsoptions.GetDefaultLibFileName(p.CompilerOptions()))
	for _, lib := range append([]string{"ES5", "Lib.D.ts", "es3"}, p.CompilerOptions().Lib...) {
		for _, name := range []string{lib, strings.TrimSuffix(strings.TrimPrefix(lib, "lib."), ".d.ts")} {
			file, ok := tsoptions.GetLibFileName(name)
			o.add("lib", name, file, ok)
		}
	}
	p.ParseInputOutputNames()
	for _, file := range p.FileNames() {
		found := p.SourceToProjectReference()[p.CaseSensitivity().PathKey(file.AsPath())]
		if found == nil {
			o.add("source", file, "nil")
			continue
		}
		o.add("source", found.Source, found.OutputDts)
		if found.OutputDts != "" {
			o.add("source of output", p.OutputDtsToProjectReference()[p.CaseSensitivity().PathKey(found.OutputDts.AsPath())].Source)
		}
	}
	options := p.CompilerOptions()
	var sources []*ast.SourceFile
	parsed := map[tspath.RootedFilePath]*ast.SourceFile{} // a program has a file once
	for i, file := range p.FileNames() {
		if i == 30 {
			break
		}
		if tspath.IsDeclarationFileName(file.AsString()) {
			continue
		}
		source := parser.ParseSourceFile(ast.SourceFileParseOptions{FileName: file}, "", core.IfElse(core.GetScriptKindFromFileName(file) == core.ScriptKindUnknown, core.ScriptKindTS, core.GetScriptKindFromFileName(file)))
		if earlier := parsed[file]; earlier != nil {
			source = earlier
		} else if parsed[file] = source; p.ContentMapperExtensionForFileName(file) != "" {
			source.SetContentMapperInfo(ast.ContentMapperSourceFileInfo{ContentMapper: "mapper"})
		}
		sources = append(sources, source)
		for _, force := range []outputpaths.ForceEmitPaths{{}, {Dts: true}, {Js: true, DeclarationMap: true, Dts: true}} {
			paths := outputpaths.GetOutputPathsFor(source, options, p, force)
			o.add("paths", paths.JsFilePath(), paths.SourceMapFilePath(), paths.DeclarationFilePath(), paths.DeclarationMapPath(), paths.ExternalOutputFilePath())
		}
		o.add("path", outputpaths.GetOutputJSFileName(file, options, p), outputpaths.GetOutputJSFileNameWorker(file, options, p), outputpaths.GetOutputDeclarationFileNameWorker(file, options, p),
			outputpaths.ChangeToDeclarationExtension(file, p), outputpaths.GetOutputExtension(file.AsString(), options.Jsx))
	}
	// The file in the middle is in both lists.
	middle := len(sources) / 2
	var emitted [][]any
	stopped := outputpaths.ForEachEmittedFile(p, options, func(paths *outputpaths.OutputPaths, source *ast.SourceFile) bool {
		emitted = append(emitted, []any{source.FileName(), paths.JsFilePath(), paths.DeclarationFilePath(), paths.ExternalOutputFilePath()})
		return len(emitted) == 8
	}, sources[:min(middle+1, len(sources))], sources[middle:], false)
	o.add("stopped", stopped)
	for _, line := range emitted {
		o.add("emitted", line...)
	}
}

func (o *output) run(s *scenario) {
	cwd := tspath.RootedDirectoryPath(core.IfElse(s.Cwd == "", "/", s.Cwd))
	caseSensitivity := core.IfElse(s.CaseSensitive, tspath.CaseSensitive, tspath.CaseInsensitive)
	files := map[string]any{}
	for path, raw := range s.Files {
		var text string
		if json.Unmarshal(raw, &text) == nil {
			files[path] = s.bytes(text)
			continue
		}
		var link struct{ Symlink string }
		if err := json.Unmarshal(raw, &link); err != nil {
			panic(err)
		}
		files[path] = vfstest.Symlink(link.Symlink)
	}
	var fs vfs.FS
	if s.Disk {
		fs = osvfs.FS()
	} else {
		fs = vfstest.FromMap(files, caseSensitivity)
	}
	h := &host{fs: fs}
	if s.Workspace != nil {
		h.workspace = core.Map(s.Workspace, func(path string) tspath.RootedDirectoryPath { return tspath.ToRootedDirectoryPath(path, cwd) })
	}
	args := s.all(s.Args)
	configs := core.Map(s.all(s.Configs), func(path string) tspath.RootedFilePath { return tspath.ToRootedFilePath(path, cwd) })
	given := func(args []string) (*core.CompilerOptions, *collections.OrderedMap[string, any]) {
		if len(args) == 0 {
			return nil, nil
		}
		commandLine := tsoptions.ParseCommandLine(args, fs, cwd)
		raw := collections.NewOrderedMapWithSizeHint[string, any](1)
		raw.Set("compilerOptions", commandLine.Raw)
		return commandLine.CompilerOptions(), raw
	}
	switch s.Kind {
	case "command":
		o.commandLine(s, tsoptions.ParseCommandLine(args, fs, cwd), fs, cwd)
	case "build":
		p := tsoptions.ParseBuildCommandLine(args, fs, cwd)
		o.fields("build", p.BuildOptions)
		o.fields("option", p.CompilerOptions)
		o.add("raw", marshal(p.Raw))
		for _, project := range p.Projects {
			o.add("project", project)
		}
		for _, path := range p.ResolvedProjectPaths() {
			o.add("project path", path)
		}
		o.diagnostics("error", p.Errors)
	case "config":
		var parsed []*tsoptions.ParsedCommandLine
		for _, config := range configs {
			o.add("config", config)
			options, raw := given(args)
			p, errors := tsoptions.GetParsedCommandLineOfConfigFile(config, options, raw, h, nil)
			if p == nil {
				o.diagnostics("error", errors)
				continue
			}
			o.commandLine(s, p, fs, cwd)
			parsed = append(parsed, p)
		}
		for i, p := range parsed {
			for _, other := range parsed[:i] {
				o.add("equal", p.ParsedConfig.Equals(other.ParsedConfig))
			}
		}
		if s.Later != nil {
			for path, text := range s.Later {
				files[path] = s.bytes(text)
			}
			later := vfstest.FromMap(files, caseSensitivity)
			for _, p := range parsed {
				again := p.ReloadFileNamesOfParsedCommandLine(later)
				for _, file := range again.FileNames() {
					o.add("later", file)
				}
				o.add("later literal", len(again.LiteralFileNames()))
			}
		}
	case "source", "json":
		text := s.bytes(s.Text)
		base := tspath.ToRootedDirectoryPath(core.IfElse(s.Base == "", ".", s.Base), cwd)
		options, raw := given(args)
		if s.Kind == "source" {
			file := tsoptions.NewTsconfigSourceFileFromFilePath(configs[0], caseSensitivity.PathKey(configs[0].AsPath()), text)
			o.commandLine(s, tsoptions.ParseJsonSourceFileConfigFileContent(file, h, base, options, raw, nil, nil), fs, cwd)
			return
		}
		value, errors := tsoptions.ParseConfigFileTextToJson(configs[0], caseSensitivity.PathKey(configs[0].AsPath()), text)
		o.add("json", marshal(value))
		o.diagnostics("json error", errors)
		name := configs[0]
		if s.Base != "" {
			name = "" // as for a config that has no file
		}
		o.commandLine(s, tsoptions.ParseJsonConfigFileContent(value, h, base, options, name, nil, nil), fs, cwd)
	case "edits":
		parsed := core.Map(s.Texts, func(text string) *tsoptions.ParsedCommandLine {
			file := tsoptions.NewTsconfigSourceFileFromFilePath(configs[0], caseSensitivity.PathKey(configs[0].AsPath()), text)
			return tsoptions.ParseJsonSourceFileConfigFileContent(file, h, configs[0].Directory(), nil, nil, nil, nil)
		})
		for i, p := range parsed {
			o.commandLine(s, p, fs, cwd)
			for _, other := range parsed[:i] {
				o.add("equal", p.ParsedConfig.Equals(other.ParsedConfig))
			}
		}
	case "raw":
		var raw tsoptions.RawCompilerOptions
		if err := tsjson.Unmarshal([]byte(s.Text), &raw); err != nil {
			panic(err)
		}
		options, errors := raw.Finalize(cwd)
		o.fields("option", options)
		o.diagnostics("error", errors)
	case "affects":
		a := tsoptions.ParseCommandLine(args, fs, cwd).CompilerOptions()
		b := tsoptions.ParseCommandLine(s.all(s.Others), fs, cwd).CompilerOptions()
		o.add("affects", tsoptions.CompilerOptionsAffectSemanticDiagnostics(a, b), tsoptions.CompilerOptionsAffectDeclarationPath(a, b), tsoptions.CompilerOptionsAffectEmit(a, b), a.Equals(b))
		tsoptions.ForEachCompilerOptionAffectingBuildInfo(a, func(option *tsoptions.CommandLineOption, value any) {
			o.add("build info", option.Name, marshal(value))
		})
	case "locale":
		for _, text := range args {
			_, ok := locale.Parse(text)
			o.add("locale", text, ok)
		}
	default:
		panic("unknown kind " + s.Kind)
	}
}

func main() {
	in := bufio.NewReaderSize(os.Stdin, 1<<20)
	out := bufio.NewWriterSize(os.Stdout, 1<<20)
	defer out.Flush()
	encoder := json.NewEncoder(out)
	encoder.SetEscapeHTML(false)
	decoder := json.NewDecoder(in)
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
		if err := encoder.Encode(o); err != nil {
			panic(err)
		}
	}
}
