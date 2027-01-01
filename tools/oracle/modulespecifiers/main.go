// tsrs-oracle-modulespecifiers: ground truth for tsrs_modulespecifiers (and the compiler's
// ModuleSpecifierGenerationHost / GetSymlinkCache).
//
// Reads JSON-lines scenarios on stdin. Each scenario is an in-memory project (files, symlinks, a
// tsconfig path) plus requests (importing file, target file, ending preference, override mode). For
// each scenario it builds a Program exactly like `tsc -p` and writes one JSON line with the sorted
// symlink cache (realpath directory -> symlink directories) and, per request, the result of
// modulespecifiers.GetModuleSpecifiersForFileWithInfo with the node builder's preferences
// (ImportModuleSpecifierPreferenceProjectRelative). With "op" a request asks another function of the package (see
// ask). A scenario or request that Go can't answer gets the text of the panic as "error".
//
// Build (from ts-ref/tsc, source copied to cmd/tsrs-oracle-modulespecifiers/main.go):
//
//	GOTOOLCHAIN=auto go build -o ../../bin/tsrs-oracle-modulespecifiers ./cmd/tsrs-oracle-modulespecifiers
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strconv"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/collections"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/module"
	"github.com/microsoft/TypeScript/tsc/internal/modulespecifiers"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

type scenario struct {
	Name          string            `json:"name"`
	Cwd           string            `json:"cwd"`
	Config        string            `json:"config"`
	CaseSensitive bool              `json:"caseSensitive"`
	Files         map[string]string `json:"files"`
	Symlinks      map[string]string `json:"symlinks"`
	Requests      []request         `json:"requests"`
	UseSource     bool              `json:"useSource"` // load the sources of referenced projects, as editors do
	Typings       string            `json:"typings"`   // the global cache of typings
}

type request struct {
	From   string `json:"from"`
	To     string `json:"to"`
	Ending string `json:"ending"` // ImportModuleSpecifierEndingPreference
	Mode   int    `json:"mode"`   // OverrideImportMode
	Pref   string `json:"pref"`   // ImportModuleSpecifierPreference; "" means the node builder's "project-relative"

	Op      string   `json:"op"`
	As      string   `json:"as"`      // for "update": the name of the file that is written, if it isn't From
	Old     string   `json:"old"`     // the specifier that an update replaces
	Exclude []string `json:"exclude"` // AutoImportSpecifierExcludeRegexes
	Auto    bool     `json:"auto"`    // forAutoImports, or preferSymlinks for "each"
	Entry   int      `json:"entry"`   // the Ending of an entrypoint
}

type result struct {
	From       string   `json:"from"`
	To         string   `json:"to"`
	Ending     string   `json:"ending"`
	Mode       int      `json:"mode"`
	Pref       string   `json:"pref"`
	Specifiers []string `json:"specifiers"`
	Kind       int      `json:"kind"`
	Error      string   `json:"error,omitempty"`
}

type output struct {
	Name     string   `json:"name"`
	Symlinks []string `json:"symlinks"`
	Results  []result `json:"results"`
	Error    string   `json:"error,omitempty"`
}

func main() {
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 64<<20), 64<<20)
	out := bufio.NewWriter(os.Stdout)
	defer out.Flush()
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var s scenario
		if err := json.Unmarshal(line, &s); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		o := output{Name: s.Name, Symlinks: []string{}, Results: []result{}}
		o.Error = recovered(func() { o = run(&s) })
		b, _ := json.Marshal(o)
		out.Write(b)
		out.WriteString("\n")
	}
}

// recovered returns the text of the panic, if there is one.
func recovered(f func()) (message string) {
	defer func() {
		if err := recover(); err != nil {
			message = "panic: " + fmt.Sprint(err)
		}
	}()
	f()
	return ""
}

func run(s *scenario) output {
	m := map[string]any{}
	for k, v := range s.Files {
		m[k] = v
	}
	for k, v := range s.Symlinks {
		m[k] = vfstest.Symlink(v)
	}
	caseSensitivity := tspath.CaseInsensitive
	if s.CaseSensitive {
		caseSensitivity = tspath.CaseSensitive
	}
	fs := bundled.WrapFS(vfstest.FromMap(m, caseSensitivity))
	host := compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, nil)
	config, errs := tsoptions.GetParsedCommandLineOfConfigFile(tspath.RootedFilePath(tspath.RootedPathFromAbsolute(s.Config)), &core.CompilerOptions{}, nil, tsoptions.NewDefaultParseConfigHost(fs), nil)
	o := output{Name: s.Name, Symlinks: []string{}, Results: []result{}}
	if len(errs) > 0 || config == nil {
		o.Symlinks = append(o.Symlinks, "config error")
		return o
	}
	var typings tspath.RootedDirectoryPath
	if s.Typings != "" {
		typings = tspath.RootedDirectoryPathFromPath(tspath.RootedPathFromAbsolute(s.Typings))
	}
	program, err := compiler.NewProgram(context.Background(), compiler.ProgramOptions{
		ProgramConfig: compiler.ProgramConfig{Config: config, SingleThreaded: core.TSTrue, UseSourceOfProjectReference: s.UseSource, TypingsLocation: typings},
		ProgramHosts:  compiler.ProgramHosts{Host: host},
	})
	if err != nil {
		panic(err)
	}

	o.Symlinks = dumpSymlinks(program)

	for _, r := range s.Requests {
		res := result{From: r.From, To: r.To, Ending: r.Ending, Mode: r.Mode, Pref: r.Pref, Specifiers: []string{}}
		file := program.GetSourceFile(tspath.RootedFilePath(tspath.RootedPathFromAbsolute(r.From)))
		if file == nil {
			res.Error = "no importing file"
			o.Results = append(o.Results, res)
			continue
		}
		prefs := modulespecifiers.UserPreferences{ImportModuleSpecifierPreference: modulespecifiers.ImportModuleSpecifierPreferenceProjectRelative}
		if r.Pref != "" {
			prefs.ImportModuleSpecifierPreference = modulespecifiers.ImportModuleSpecifierPreference(r.Pref)
		}
		prefs.ImportModuleSpecifierEnding = modulespecifiers.ImportModuleSpecifierEndingPreference(r.Ending)
		prefs.AutoImportSpecifierExcludeRegexes = r.Exclude
		if r.Op != "" {
			res.Error = recovered(func() { ask(program, file, &r, prefs, &res) })
			o.Results = append(o.Results, res)
			continue
		}
		res.Error = recovered(func() {
			specifiers, kind := modulespecifiers.GetModuleSpecifiersForFileWithInfo(
				file,
				tspath.RootedFilePath(tspath.RootedPathFromAbsolute(r.To)),
				program.Options(),
				program,
				prefs,
				modulespecifiers.ModuleSpecifierOptions{OverrideImportMode: core.ResolutionMode(r.Mode)},
				r.Auto,
			)
			for _, sp := range specifiers {
				res.Specifiers = append(res.Specifiers, string(sp))
			}
			res.Kind = int(kind)
		})
		o.Results = append(o.Results, res)
	}
	return o
}

// ask answers a request for a function other than GetModuleSpecifiersForFileWithInfo, as texts.
func ask(program *compiler.Program, file *ast.SourceFile, r *request, prefs modulespecifiers.UserPreferences, res *result) {
	add := func(text string) { res.Specifiers = append(res.Specifiers, text) }
	options := modulespecifiers.ModuleSpecifierOptions{OverrideImportMode: core.ResolutionMode(r.Mode)}
	to := func() tspath.RootedFilePath { return tspath.RootedFilePath(tspath.RootedPathFromAbsolute(r.To)) }
	as := file.FileName()
	if r.As != "" {
		as = tspath.RootedFilePath(tspath.RootedPathFromAbsolute(r.As))
	}
	switch r.Op {
	case "update":
		add(string(modulespecifiers.UpdateModuleSpecifier(program.Options(), program, file, as, tspath.ToModuleSpecifier(r.Old), to(), prefs, options)))
	case "get":
		add(string(modulespecifiers.GetModuleSpecifier(program.Options(), program, file, as, tspath.ToModuleSpecifier(r.Old), to(), options)))
	case "package":
		add(string(modulespecifiers.GetNodeModulesPackageName(program.Options(), file, to(), program, prefs, options)))
	case "each":
		for _, p := range modulespecifiers.GetEachFileNameOfModule(as, to(), program, r.Auto) {
			add(fmt.Sprintf("%s|%t|%t", p.FileName, p.IsInNodeModules, p.IsRedirect))
		}
		sort.Strings(res.Specifiers) // the links of one directory have a random order
	case "files": // the links to files
		program.GetSymlinkCache().FilesByRealpath().Range(func(realpath tspath.PathKey, set *collections.SyncSet[tspath.RootedFilePath]) bool {
			for _, link := range set.ToSlice() {
				add(string(realpath) + " <- " + string(link))
			}
			return true
		})
		sort.Strings(res.Specifiers)
	case "endings":
		for _, ending := range modulespecifiers.GetAllowedEndingsInPreferredOrder(prefs, program, program.Options(), file, r.Old, core.ResolutionMode(r.Mode)) {
			add([]string{"Minimal", "Index", "JsExtension", "TsExtension"}[ending])
		}
	case "entrypoint":
		entrypoint := module.ResolvedEntrypoint{ModuleSpecifier: tspath.ToModuleSpecifier(r.To), Ending: module.Ending(r.Entry)}
		add(string(modulespecifiers.ProcessEntrypointEnding(&entrypoint, prefs, program, program.Options(), file, nil)))
	case "parts":
		if parts := modulespecifiers.GetNodeModulePathParts(to()); parts != nil {
			add(fmt.Sprintf("%s|%s|%s|%s|%s|%t|%t", parts.TopLevelNodeModulesSearchRoot, parts.TopLevelNodeModulesDirectory, parts.PackageRootDirectory, parts.PackageName, parts.PackageRelativePath, parts.HasNestedNodeModules, parts.IsDirectNodeModulesFile))
		}
		add(modulespecifiers.GetPackageNameFromDirectory(tspath.RootedPathFromAbsolute(r.To)))
		add(modulespecifiers.TryGetRealFileNameForNonJSDeclarationFileName(r.To))
		add(strconv.Itoa(modulespecifiers.CountPathComponents(r.Old)))
	case "excluded":
		for _, pattern := range r.Exclude {
			add(strconv.FormatBool(modulespecifiers.IsExcludedByRegex(r.To, []string{pattern})))
		}
	case "ambient":
		askForModules(program, file, prefs, options, r.Auto, add)
	default:
		panic("unknown op " + r.Op)
	}
}

// kinds are the names of the Blood port for modulespecifiers.ResultKind.
var kinds = []string{"Unknown", "NodeModules", "Paths", "Redirect", "Relative", "Ambient"}

// askForModules asks for the specifiers of every namespace, ambient module and external module of the program.
func askForModules(program *compiler.Program, file *ast.SourceFile, prefs modulespecifiers.UserPreferences, options modulespecifiers.ModuleSpecifierOptions, auto bool, add func(string)) {
	checker, done := program.GetTypeChecker(context.Background())
	defer done()
	one := func(symbol *ast.Symbol) {
		answer := modulespecifiers.GetModuleSpecifiersWithInfo(symbol, checker, program.Options(), file, program, prefs, options, auto)
		ambient := ""
		if answer.AmbientModuleSymbol != nil {
			ambient = answer.AmbientModuleSymbol.Name()
		}
		specifiers := ""
		for _, sp := range answer.Specifiers {
			specifiers += string(sp) + ","
		}
		add(fmt.Sprintf("%s|%s|%s|%s", symbol.Name(), specifiers, kinds[answer.Kind], ambient))
	}
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		if ast.IsModuleDeclaration(node) && node.Symbol() != nil {
			one(node.Symbol())
		}
		return node.ForEachChild(visit)
	}
	for _, f := range program.GetSourceFiles() {
		if program.IsSourceFileDefaultLibrary(f.PathKey()) {
			continue
		}
		if f.Symbol != nil {
			one(f.Symbol)
		}
		f.AsNode().ForEachChild(visit)
	}
}

func dumpSymlinks(program *compiler.Program) []string {
	var entries []string
	cache := program.GetSymlinkCache()
	cache.DirectoriesByRealpath().Range(func(realpath tspath.PathKey, set *collections.SyncSet[tspath.RootedDirectoryPath]) bool {
		for _, k := range set.ToSlice() {
			// Upstream now keys realpaths without the trailing separator the expected file and the Rust
			// dump still carry, so add it back to keep the output format unchanged.
			entries = append(entries, tspath.EnsureTrailingDirectorySeparator(string(realpath))+" <- "+string(k))
		}
		return true
	})
	sort.Strings(entries)
	if entries == nil {
		entries = []string{}
	}
	return entries
}
