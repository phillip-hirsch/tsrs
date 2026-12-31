// tsrs-oracle-leaf: prints what the small functions under module resolution answer, for tools/oracle/leaf/blood.mjs.
//
// Each line of stdin is a name of a check and its arguments in hex. Each line of stdout has the answers, "name=hex,hex".
package main

import (
	"bufio"
	"encoding/hex"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/microsoft/TypeScript/tsc/internal/collections"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/glob"
	"github.com/microsoft/TypeScript/tsc/internal/module"
	"github.com/microsoft/TypeScript/tsc/internal/packagejson"
	"github.com/microsoft/TypeScript/tsc/internal/semver"
	"github.com/microsoft/TypeScript/tsc/internal/stringutil"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

var out = bufio.NewWriterSize(os.Stdout, 1<<20)

func put(name string, values ...string) {
	out.WriteString(name)
	out.WriteByte('=')
	for i, v := range values {
		if i > 0 {
			out.WriteByte(',')
		}
		out.WriteString(hex.EncodeToString([]byte(v)))
	}
	out.WriteByte(' ')
}

func b(v bool) string {
	if v {
		return "true"
	}
	return "false"
}

func opt(v string, ok bool) string {
	if !ok {
		return "<none>"
	}
	return v
}

var extensions = []string{".ts", ".d.ts", ".vue", ".x.vue", ".JS"}
var sensitivities = []tspath.CaseSensitivity{tspath.CaseSensitive, tspath.CaseInsensitive}

func path(a string, c string) {
	put("root", strconv.Itoa(tspath.GetEncodedRootLength(a)))
	put("combine", tspath.CombinePaths(a, c))
	put("components", tspath.GetPathComponents(a)...)
	put("slashes", tspath.NormalizeSlashes(a))
	put("directory", tspath.GetDirectoryPath(a))
	put("resolve", tspath.ResolvePath(a, c))
	put("resolveNoTrailing", tspath.ResolvePathWithoutTrailingDirectorySeparator(a, c))
	put("normalize", tspath.NormalizePath(a))
	put("lower", tspath.ToFileNameLowerCase(a))
	put("removeTrailing", tspath.RemoveTrailingDirectorySeparator(a))
	put("ensureTrailing", tspath.EnsureTrailingDirectorySeparator(a))
	put("base", tspath.GetBaseFileName(a))
	put("relative", b(tspath.PathIsRelative(a)), b(tspath.IsExternalModuleNameRelative(a)))
	put("nonModule", tspath.EnsurePathIsNonModuleName(a))
	put("hasExtension", b(tspath.HasExtension(a)))
	put("compareSeparators", strconv.Itoa(sign(tspath.CompareNumberOfDirectorySeparators(a, c))))
	put("removeExtension", tspath.RemoveFileExtension(a), tspath.RemoveAnyFileExtension(a))
	put("extension", tspath.TryGetExtensionFromPath(a), tspath.TryExtractTSExtension(a))
	put("is", b(tspath.HasTSFileExtension(a)), b(tspath.HasImplementationTSFileExtension(a)), b(tspath.HasJSFileExtension(a)), b(tspath.HasJSONFileExtension(a)), b(tspath.IsDeclarationFileName(a)))
	put("declaration", tspath.GetDeclarationFileExtension(a), tspath.GetDeclarationEmitExtensionForPath(a))
	put("change", tspath.ChangeExtension(a, ".js"), tspath.ChangeFullExtension(a, ".x"))
	put("original", tspath.GetPossibleOriginalInputExtensionForExtension(a)...)
	put("packageName", module.GetTypesPackageName(a), module.GetPackageNameFromTypesPackageName(a), b(module.IsApplicableVersionedTypesKey(a)))
	packageName, rest := module.ParsePackageName(a)
	put("parsePackageName", packageName, rest)
	put("patternKeys", strconv.Itoa(module.ComparePatternKeys(a, c)))
	put("trim", strings.TrimSpace(a))
	for _, s := range sensitivities {
		put("anyExtension", tspath.GetAnyExtensionFromPath(a, extensions, s), tspath.GetAnyExtensionFromPath(a, nil, s), tspath.GetLongestExtensionFromPath(a, extensions, s))
		put("changeAny", tspath.ChangeAnyExtension(a, ".q", extensions, s))
		put("compareText", strconv.Itoa(sign(s.GetComparer()(a, c))), s.Canonicalize(a), opt(s.TrimPrefix(a, c)))
		put("compare", strconv.Itoa(sign(tspath.ComparePaths(a, c, s))), b(tspath.ContainsPath(a, c, s)), b(tspath.StartsWithDirectory(a, c, s)))
		if (tspath.GetRootLength(a) > 0) == (tspath.GetRootLength(c) > 0) {
			put("relativeFrom", tspath.GetRelativePathFromDirectory(a, c, s))
		}
	}
	put("foldCompare", strconv.Itoa(sign(stringutil.CompareStringsCaseInsensitiveThenSensitive(a, c))))
}

func sign(n int) int { return min(1, max(-1, n)) }

func (r rooted) directory() tspath.RootedDirectoryPath { return tspath.RootedDirectoryPathFromPath(tspath.RootedPath(r)) }

type rooted tspath.RootedPath

func rootedPaths(a string, c string, d string) {
	cwd := tspath.ToRootedDirectoryPath("/w/D", "/")
	first := tspath.ToRootedPath(a, cwd)
	second := tspath.ToRootedPath(c, cwd)
	directory := rooted(first).directory()
	file := tspath.RootedFilePathFromPath(second)
	put("rooted", first.AsString(), second.AsString())
	put("absolute", tspath.GetNormalizedAbsolutePath(a, cwd))
	put("parts", first.Directory().AsString(), first.BaseName(), file.Extension())
	root, relative := first.RootAndRelativePath()
	put("rootAndRelative", root.AsString(), relative)
	put("resolveFile", directory.ResolveFile(d).AsString(), directory.ResolveDirectory(d).AsString())
	resolved, ok := directory.TryResolveDirectory(d)
	put("tryResolve", opt(resolved.AsString(), ok))
	if tspath.GetRootLength(d) == 0 {
		put("toRelative", tspath.ToRelativePath(d).AsString())
	}
	rel, ok := second.RelativeTo(directory)
	put("relativeTo", opt(rel.AsString(), ok))
	if ok {
		put("resolveRelative", directory.ResolveRelativeFile(rel).AsString())
	}
	for _, component := range []string{"node_modules", "a", "B"} {
		before, through, ok := file.SplitAtComponent(component)
		put("split", before.AsString(), through.AsString(), b(ok))
		before, through, ok = file.SplitAtLastComponent(component)
		put("splitLast", before.AsString(), through.AsString(), b(ok))
	}
	put("sequence", b(file.ContainsLowercaseDirectorySequence("/node_modules/")))
	put("ignored", b(tspath.ContainsIgnoredPath(first)))
	// Go panics on a root such as "//node_modules/".
	if !strings.HasSuffix(file.AsString(), "/node_modules/") {
		put("packageRoot", module.NodeModulePackageRootForFile(file).AsString())
	}
	if !strings.HasSuffix(directory.AsString(), "/node_modules/") {
		put("packageRoot", module.NodeModulePackageRootForDirectory(directory).AsString())
	}
	for _, s := range sensitivities {
		put("key", s.PathKey(first).AsString(), b(s.PathKey(first).ContainsPath(s.PathKey(second))))
		put("compare", strconv.Itoa(sign(s.ComparePaths(first, second))), b(s.ContainsPath(directory, second)), b(s.StartsWithDirectory(file, directory)))
		relative, ok := s.RelativePathFromPath(directory, second)
		put("relativeFrom", opt(relative.AsString(), ok))
		within, ok := s.RelativePathWithinDirectory(directory, second)
		put("within", opt(within.AsString(), ok))
		put("common", s.CommonDirectoryOfFiles([]tspath.RootedFilePath{tspath.RootedFilePathFromPath(first), file}).AsString())
	}
	for directory := directory; ; {
		put("ancestor", directory.AsString())
		next := directory.AsPath().Directory()
		if next == directory {
			break
		}
		directory = next
	}
}

// orbit gives the smallest rune that folds to the same as r.
func orbit(r rune) rune {
	least := r
	for next := unicode.SimpleFold(r); next != r; next = unicode.SimpleFold(next) {
		least = min(least, next)
	}
	return least
}

func version(a string, c string) {
	v, err := semver.TryParseVersion(a)
	if err != nil {
		put("version", "<none>")
	} else {
		put("version", v.String())
		if w, err := semver.TryParseVersion(c); err == nil {
			put("compare", strconv.Itoa(sign(v.Compare(&w))))
		}
	}
}

func versionRange(a string, versions []string) {
	r, ok := semver.TryParseVersionRange(a)
	if !ok {
		put("range", "<none>")
		return
	}
	put("range", r.String())
	for _, text := range versions {
		if v, err := semver.TryParseVersion(text); err == nil {
			put("test", b(r.Test(&v)))
		}
	}
}

func globs(pattern string, inputs []string) {
	g, err := glob.Parse(pattern)
	if err != nil {
		put("glob", "<none>", err.Error())
		return
	}
	put("glob", g.String())
	for _, input := range inputs {
		put("match", b(g.Match(input)))
	}
}

func patterns(candidate string, keys []string) {
	paths := collections.NewOrderedMapWithSizeHint[string, []string](len(keys))
	for i, key := range keys {
		paths.Set(key, []string{strconv.Itoa(i)})
	}
	matched := module.MatchPatternOrExact(module.TryParsePatterns(paths), candidate)
	if !matched.IsValid() {
		put("pattern", "<none>")
		return
	}
	put("pattern", matched.Text, matched.MatchedText(candidate), paths.GetOrZero(matched.Text)[0])
}

func field(name string, e *packagejson.Expected[string]) {
	put(name, e.ActualJSONType(), b(e.Null), b(e.Valid), e.Value)
}

func stringMap(name string, e *packagejson.Expected[map[string]string]) {
	values := []string{e.ActualJSONType(), b(e.Null), b(e.Valid)}
	for _, key := range slices.Sorted(func(yield func(string) bool) {
		for key := range e.Value {
			if !yield(key) {
				return
			}
		}
	}) {
		values = append(values, key, e.Value[key])
	}
	put(name, values...)
}

func stringList(name string, e *packagejson.Expected[[]string]) {
	put(name, append([]string{e.ActualJSONType(), b(e.Null), b(e.Valid)}, e.Value...)...)
}

func jsonValue(v packagejson.JSONValue) string {
	text := v.Type.String() + "/" + b(v.IsFalsy())
	switch v.Type {
	case packagejson.JSONValueTypeString:
		text += " " + v.AsString()
	case packagejson.JSONValueTypeArray:
		for _, element := range v.AsArray() {
			text += "[" + jsonValue(element) + "]"
		}
	case packagejson.JSONValueTypeObject:
		for key, element := range v.AsObject().Entries() {
			text += "{" + key + ":" + jsonValue(element) + "}"
		}
	}
	return text
}

func exports(v packagejson.ExportsOrImports) string {
	text := v.Type.String() + "/" + b(v.IsFalsy())
	switch v.Type {
	case packagejson.JSONValueTypeString:
		text += " " + v.AsString()
	case packagejson.JSONValueTypeArray:
		for _, element := range v.AsArray() {
			text += "[" + exports(element) + "]"
		}
	case packagejson.JSONValueTypeObject:
		for key, element := range v.AsObject().Entries() {
			text += "{" + key + ":" + exports(element) + "}"
		}
	}
	return text
}

func packageJson(text string) {
	fields, err := packagejson.Parse([]byte(text))
	put("parsed", b(err == nil))
	field("name", &fields.Name)
	field("version", &fields.Version)
	field("type", &fields.Type)
	field("tsconfig", &fields.TSConfig)
	field("main", &fields.Main)
	field("types", &fields.Types)
	field("typings", &fields.Typings)
	put("typesVersions", jsonValue(fields.TypesVersions))
	for _, v := range []packagejson.ExportsOrImports{fields.Imports, fields.Exports} {
		put("exports", exports(v), b(v.IsSubpaths()), b(v.IsImports()), b(v.IsConditions()))
	}
	stringMap("dependencies", &fields.Dependencies)
	stringMap("dev", &fields.DevDependencies)
	stringMap("peer", &fields.PeerDependencies)
	stringMap("optional", &fields.OptionalDependencies)
	put("runtime", slices.Sorted(func(yield func(string) bool) {
		for key := range fields.GetRuntimeDependencyNames().Keys() {
			if !yield(key) {
				return
			}
		}
	})...)
	put("has", b(fields.HasDependency("a")), b(fields.HasDependency("")))
	mapper := fields.ContentMapper
	put("mapper", mapper.ActualJSONType(), b(mapper.Null), b(mapper.Valid))
	stringList("extensions", &mapper.Value.Extensions)
	stringList("exec", &mapper.Value.Exec)
	stringList("compilerOptions", &mapper.Value.CompilerOptions)
	put("dynamicConfig", mapper.Value.DynamicConfig.ActualJSONType(), b(mapper.Value.DynamicConfig.Null), b(mapper.Value.DynamicConfig.Valid), b(mapper.Value.DynamicConfig.Value))
	stringMap("outputExtensions", &mapper.Value.OutputExtensions)

	p := &packagejson.PackageJson{Fields: fields, Parseable: err == nil}
	paths := p.GetVersionPaths(func(m *diagnostics.Message, args ...any) {
		text := []string{strconv.Itoa(int(m.Code()))}
		for _, arg := range args {
			text = append(text, fmt.Sprint(arg))
		}
		put("trace", text...)
	})
	if paths.Exists() {
		put("versionPaths", paths.Version)
		for key, values := range paths.GetPaths().Entries() {
			put("paths", append([]string{key}, values...)...)
		}
	}
}

func main() {
	defer out.Flush()
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(nil, 1<<26)
	for in.Scan() {
		words := strings.Split(in.Text(), " ")
		args := make([]string, len(words)-1)
		for i, word := range words[1:] {
			bytes, err := hex.DecodeString(word)
			if err != nil {
				panic(err)
			}
			args[i] = string(bytes)
		}
		switch words[0] {
		case "path":
			path(args[0], args[1])
		case "rooted":
			rootedPaths(args[0], args[1], args[2])
		case "fold":
			for r := range utf8.MaxRune + 1 {
				if orbit(r) != r || unicode.ToLower(r) != r {
					fmt.Fprintf(out, "%d:%d,%d ", r, orbit(r), unicode.ToLower(r))
				}
			}
		case "version":
			version(args[0], args[1])
		case "range":
			versionRange(args[0], args[1:])
		case "glob":
			globs(args[0], args[1:])
		case "pattern":
			patterns(args[0], args[1:])
		case "json":
			packageJson(args[0])
		default:
			panic(words[0])
		}
		out.WriteByte('\n')
	}
	if err := in.Err(); err != nil {
		panic(err)
	}
}
