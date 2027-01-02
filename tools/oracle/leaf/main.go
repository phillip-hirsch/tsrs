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
	"github.com/microsoft/TypeScript/tsc/internal/contentmapper"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/glob"
	"github.com/microsoft/TypeScript/tsc/internal/module"
	"github.com/microsoft/TypeScript/tsc/internal/packagejson"
	"github.com/microsoft/TypeScript/tsc/internal/semver"
	"github.com/microsoft/TypeScript/tsc/internal/stringutil"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfsmatch"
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

func (r rooted) directory() tspath.RootedDirectoryPath {
	return tspath.RootedDirectoryPathFromPath(tspath.RootedPath(r))
}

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
	isRoot := func(path string) bool { return tspath.GetRootLength(path) == len(path) }
	for _, s := range sensitivities {
		put("key", s.PathKey(first).AsString(), b(s.PathKey(first).ContainsPath(s.PathKey(second))))
		put("compare", strconv.Itoa(sign(s.ComparePaths(first, second))), b(s.ContainsPath(directory, second)), b(s.StartsWithDirectory(file, directory)))
		relative, ok := s.RelativePathFromPath(directory, second)
		put("relativeFrom", opt(relative.AsString(), ok))
		within, ok := s.RelativePathWithinDirectory(directory, second)
		put("within", opt(within.AsString(), ok))
		// A root is no file: Go panics on some.
		if !isRoot(first.AsString()) && !isRoot(second.AsString()) {
			put("common", s.CommonDirectoryOfFiles([]tspath.RootedFilePath{tspath.RootedFilePathFromPath(first), file}).AsString())
		}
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

func dynamic(a string, suffix string) {
	put("encoded", b(tspath.IsEncodedDynamicFileName(a)))
	put("encode", tspath.EncodeDynamicURIPath(a), tspath.EncodeDynamicURIPathWithSuffix(a, suffix), tspath.EncodeDynamicURIDirectoryPath(a))
	put("encodeRelative", tspath.EncodeDynamicRelativeURIPath(a), tspath.EncodeDynamicRelativeURIDirectoryPath(a))
	put("force", tspath.ForceEncodeDynamicURIPathSegment(a, true), tspath.ForceEncodeDynamicURIPathSegment(a, false))
	put("specifier", tspath.EncodeDynamicModuleSpecifier(a), tspath.EncodeDynamicDirectorySpecifier(a))
	put("toSpecifier", tspath.DynamicURIPathToModuleSpecifier(a), tspath.EncodeDynamicLogicalModuleSpecifier(a))
	put("noPath", tspath.EncodeDynamicURINoPath(suffix), opt(tspath.DecodeDynamicURINoPath(a)))
	put("decode", tspath.DecodeDynamicURIPath(a), opt(tspath.TryDecodeDynamicURIPath(a)), opt(tspath.DecodeDynamicURIPathForDisk(a)))
	put("decodeSegment", tspath.DecodeDynamicURIPathSegment(a), opt(tspath.TryDecodeDynamicURIPathSegment(a)))
}

func specs(usage string, count string, args []string) {
	n, _ := strconv.Atoi(count)
	u, _ := strconv.Atoi(usage)
	put("implicit", b(vfsmatch.IsImplicitGlob(args[0])))
	for _, s := range sensitivities {
		matcher := vfsmatch.NewSpecMatcher(args[:n], tspath.ToRootedDirectoryPath("/w", "/"), vfsmatch.Usage(u), s)
		put("matcher", b(matcher != nil))
		if matcher == nil {
			continue
		}
		for _, input := range args[n:] {
			put("match", strconv.Itoa(matcher.MatchIndex(input)), b(matcher.MatchString(input)))
		}
	}
}

func split(text string) []string {
	if text == "" {
		return []string{}
	}
	return strings.Split(text, "|")
}

func mapper(name string, specifier string, extension string, args []string) {
	file := tspath.ToRootedFilePath(name, "/")
	for _, s := range sensitivities {
		var mappers []*contentmapper.Mapper
		var rewrites []tspath.ExtensionRewrite
		for i := 0; i < len(args); i += 2 {
			m := &contentmapper.Mapper{Definition: contentmapper.Definition{Extensions: split(args[i])}}
			if args[i+1] != "-" {
				m.Include = split(args[i+1])
			}
			mappers = append(mappers, m)
			for j, source := range m.Extensions {
				rewrites = append(rewrites, tspath.ExtensionRewrite{Source: source, Target: []string{".js", source}[(i/2+j)%2], Runtime: j == 0})
			}
		}
		m := contentmapper.NewFileMatcher(mappers, tspath.ToRootedDirectoryPath("/w", "/"), s)
		put("mapper", strconv.Itoa(slices.Index(mappers, m.GetMapperForFileName(file))), m.ExtensionForFileName(file), b(m.HasRegisteredExtension(file)), b(m.IsUnclaimed(file)))
		sources := func(name string, list []tspath.ExtensionRewrite) {
			values := []string{}
			for _, r := range list {
				values = append(values, r.Source, r.Target)
			}
			put(name, values...)
		}
		sources("filter", contentmapper.FilterExtensionRewrites(rewrites, extension, s))
		sources("import", contentmapper.RewritesForImport(rewrites, file, tspath.ToModuleSpecifier(specifier), m.ExtensionForFileName, s))
		rewritten, ok := file.RewriteExtension(rewrites, s)
		put("rewrite", opt(rewritten.AsString(), ok), b(tspath.HasRuntimeExtensionRewrites(rewrites)))
		again, ok := tspath.ToModuleSpecifier(specifier).RewriteExtension(rewrites, s)
		put("rewriteSpecifier", opt(again.AsString(), ok), b(tspath.ToModuleSpecifier(specifier).ShouldRewriteExtension(rewrites, s)))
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
				if orbit(r) != r || unicode.ToLower(r) != r || unicode.ToUpper(r) != r {
					fmt.Fprintf(out, "%d:%d,%d,%d ", r, orbit(r), unicode.ToLower(r), unicode.ToUpper(r))
				}
			}
		case "runes":
			for r := range utf8.MaxRune + 1 {
				s := stringutil.EncodeJSStringRune(r)
				lower, upper, before, after := stringutil.ToLowerJS(s), stringutil.ToUpperJS(s), stringutil.ToLowerJS(s+"\u03a3"), stringutil.ToLowerJS("A\u03a3"+s+"A")
				if lower != s || upper != s || before != s+"\u03c3" || after != "a\u03c3"+s+"a" {
					fmt.Fprintf(out, "%d:%x,%x,%x,%x ", r, lower, upper, before, after)
				}
			}
		case "case":
			put("lower", stringutil.ToLowerJS(args[0]))
			put("upper", stringutil.ToUpperJS(args[0]))
			put("combined", stringutil.CombineSurrogatePairs(args[0]+args[1]))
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
		case "dynamic":
			dynamic(args[0], args[1])
		case "spec":
			specs(args[0], args[1], args[2:])
		case "spelling":
			put("spelling", core.GetSpellingSuggestionForStrings(args[0], slices.Values(args[1:])))
		case "mapper":
			mapper(args[0], args[1], args[2], args[3:])
		default:
			panic(words[0])
		}
		out.WriteByte('\n')
	}
	if err := in.Err(); err != nil {
		panic(err)
	}
}
