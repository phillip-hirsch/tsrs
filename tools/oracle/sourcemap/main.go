// tsrs-oracle-sourcemap: prints what the source map packages, the evaluator and the numbers under it answer, for tools/oracle/sourcemap/blood.mjs.
//
// Each line of stdin is a name of a check and its arguments in hex. Each line of stdout has the answers, "name=hex,hex".
package main

import (
	"bufio"
	"encoding/hex"
	"fmt"
	"math"
	"os"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/evaluator"
	"github.com/microsoft/TypeScript/tsc/internal/jsnum"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/sourcemap"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/osvfs"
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

func yes(v bool) string { return strconv.FormatBool(v) }

func message(err error) string {
	if err != nil {
		return err.Error()
	}
	return "<none>"
}

func rooted(p string) tspath.RootedFilePath {
	return tspath.RootedFilePath(tspath.RootedPathFromAbsolute(p))
}

func number(text string) int {
	n, err := strconv.Atoi(text)
	if err != nil {
		panic(err)
	}
	return n
}

func sensitivity(text string) tspath.CaseSensitivity {
	if text == "1" {
		return tspath.CaseSensitive
	}
	return tspath.CaseInsensitive
}

func optional(list []*string) (values []string) {
	for _, v := range list {
		if v == nil {
			values = append(values, "<null>")
		} else {
			values = append(values, "="+*v)
		}
	}
	return values
}

// What a generator has after some calls.
func generated(gen *sourcemap.Generator) {
	raw := gen.RawSourceMap()
	put("raw", strconv.Itoa(raw.Version), raw.File, raw.SourceRoot, raw.Mappings)
	put("rawSources", raw.Sources...)
	put("rawNames", raw.Names...)
	put("rawContents", optional(raw.SourcesContent)...)
	put("sources", gen.Sources()...)
	put("string", gen.String())
	put("base64", gen.Base64DataURL())
}

func generate(args []string) {
	gen := sourcemap.NewGenerator(args[0], args[1], tspath.RootedDirectoryPath(rooted(args[2])), sensitivity(args[3]))
	for ops := args[4:]; len(ops) > 0; {
		n := 0
		next := func() string {
			n++
			return ops[n]
		}
		switch ops[0] {
		case "source":
			put("source", strconv.Itoa(int(gen.AddSource(rooted(next())))))
		case "content":
			index := sourcemap.SourceIndex(number(next()))
			put("content", message(gen.SetSourceContent(index, next())))
		case "name":
			put("name", strconv.Itoa(int(gen.AddName(next()))))
		case "map0", "map3", "map4":
			var v [6]int
			for i := range 2 {
				v[i] = number(next())
			}
			if ops[0] == "map0" {
				put("map0", message(gen.AddGeneratedMapping(v[0], core.UTF16Offset(v[1]))))
				break
			}
			for i := 2; i < 5; i++ {
				v[i] = number(next())
			}
			if ops[0] == "map3" {
				put("map3", message(gen.AddSourceMapping(v[0], core.UTF16Offset(v[1]), sourcemap.SourceIndex(v[2]), v[3], core.UTF16Offset(v[4]))))
				break
			}
			v[5] = number(next())
			put("map4", message(gen.AddNamedSourceMapping(v[0], core.UTF16Offset(v[1]), sourcemap.SourceIndex(v[2]), v[3], core.UTF16Offset(v[4]), sourcemap.NameIndex(v[5]))))
		case "look":
			generated(gen)
		default:
			panic(ops[0])
		}
		ops = ops[n+1:]
	}
	generated(gen)
	decode(gen.RawSourceMap().Mappings)
}

func mappingText(m *sourcemap.Mapping) string {
	return fmt.Sprintf("%d %d %d %d %d %d %t", m.GeneratedLine, m.GeneratedCharacter, m.SourceIndex, m.SourceLine, m.SourceCharacter, m.NameIndex, m.IsSourceMapping())
}

func decode(mappings string) {
	d := sourcemap.DecodeMappings(mappings)
	var last *sourcemap.Mapping
	for range len(mappings) + 2 {
		m, done := d.Next()
		if done {
			put("end", strconv.Itoa(d.Pos()), mappingText(d.State()), message(d.Error()))
			_, done = d.Next()
			put("after", yes(done), strconv.Itoa(d.Pos()), mappingText(d.State()))
			return
		}
		put("m", mappingText(m), strconv.Itoa(d.Pos()), yes(last != nil && last.Equals(m)))
		last = m
	}
	panic("no end")
}

func lineInfo(text string) *sourcemap.ECMALineInfo {
	return sourcemap.CreateECMALineInfo(text, core.ComputeECMALineStarts(text))
}

func lines(text string) {
	info := lineInfo(text)
	put("count", strconv.Itoa(info.LineCount()))
	for i := range info.LineCount() {
		put("line", info.LineText(i))
	}
	put("url", sourcemap.TryGetSourceMappingURL(info))
}

type host struct {
	files       map[string]string
	skipsMark   bool
	sensitivity tspath.CaseSensitivity
}

func (h *host) CaseSensitivity() tspath.CaseSensitivity { return h.sensitivity }
func (h *host) GetECMALineInfo(name tspath.RootedFilePath) *sourcemap.ECMALineInfo {
	if text, ok := h.files[string(name)]; ok {
		info := lineInfo(text)
		if h.skipsMark && strings.HasPrefix(text, "\ufeff") {
			starts := core.ComputeECMALineStarts(text)
			starts[0] = 3
			info = sourcemap.CreateECMALineInfo(text, starts)
		}
		return info
	}
	return nil
}
func (h *host) ReadFile(name tspath.RootedFilePath) (string, bool) {
	text, ok := h.files[string(name)]
	return text, ok
}

func mapper(args []string) {
	h := &host{files: map[string]string{}, skipsMark: args[1] == "1", sensitivity: sensitivity(args[0])}
	count := number(args[3])
	rest := args[4:]
	for range count {
		h.files[rest[0]] = rest[1]
		rest = rest[2:]
	}
	m := sourcemap.GetDocumentPositionMapper(h, rooted(args[2]))
	put("mapper", yes(m != nil))
	if m == nil {
		return
	}
	for ; len(rest) > 0; rest = rest[2:] {
		loc := &sourcemap.DocumentPosition{FileName: rooted(rest[0]), Pos: number(rest[1])}
		for i, found := range []*sourcemap.DocumentPosition{m.GetSourcePosition(loc), m.GetGeneratedPosition(loc)} {
			name := [2]string{"source", "generated"}[i]
			if found == nil {
				put(name, "<none>")
			} else {
				put(name, string(found.FileName), strconv.Itoa(found.Pos))
			}
		}
	}
}

func bits(n jsnum.Number) string {
	if n.IsNaN() {
		return "NaN"
	}
	return strconv.FormatUint(math.Float64bits(float64(n)), 16)
}

func parseBits(text string) jsnum.Number {
	n, err := strconv.ParseUint(text, 16, 64)
	if err != nil {
		panic(err)
	}
	return jsnum.Number(math.Float64frombits(n))
}

func numbers(x, y jsnum.Number) {
	put("bits", bits(x.BitwiseNOT()), bits(x.BitwiseOR(y)), bits(x.BitwiseAND(y)), bits(x.BitwiseXOR(y)))
	put("shifts", bits(x.LeftShift(y)), bits(x.SignedRightShift(y)), bits(x.UnsignedRightShift(y)))
	put("remainder", bits(x.Remainder(y)))
	put("exponentiate", bits(x.Exponentiate(y)))
}

func bigInts(a, b string) {
	x, y := jsnum.ParseValidBigInt(a), jsnum.ParseValidBigInt(b)
	put("bigint", x.String(), yes(x.Negative), x.Base10Value, strconv.Itoa(x.Sign()), strconv.Itoa(x.Compare(y)), yes(x == y))
}

// The constants of the file: every enum member as "E.A" and "A", and every variable. The first of a name counts.
type constants struct {
	names    map[string]*ast.Node
	evaluate evaluator.Evaluator
	depth    int
	steps    int
}

func nameOf(n *ast.Node) string {
	if n != nil && (ast.IsIdentifier(n) || ast.IsStringLiteral(n)) {
		return n.Text()
	}
	return "?"
}

func (c *constants) entity(n *ast.Node, location *ast.Node) evaluator.Result {
	name := ""
	switch n.Kind {
	case ast.KindIdentifier:
		name = n.Text()
	case ast.KindPropertyAccessExpression:
		name = nameOf(n.Expression()) + "." + nameOf(n.Name())
	case ast.KindElementAccessExpression:
		name = nameOf(n.Expression()) + "." + nameOf(n.AsElementAccessExpression().ArgumentExpression)
	}
	c.steps++
	found := c.names[name]
	if found == nil || c.depth > 6 || c.steps > 500 {
		switch name {
		case "Infinity":
			return evaluator.NewResult(jsnum.Inf(1), false, false, false)
		case "NaN":
			return evaluator.NewResult(jsnum.NaN(), false, false, true)
		case "yes":
			return evaluator.NewResult(true, false, true, false)
		case "no":
			return evaluator.NewResult(false, false, false, false)
		case "big":
			return evaluator.NewResult(jsnum.NewPseudoBigInt("0012", true), false, false, false)
		case "zero":
			return evaluator.NewResult(jsnum.NewPseudoBigInt("0", true), false, false, false)
		}
		return evaluator.NewResult(nil, false, false, location != nil)
	}
	initializer := found.Initializer()
	if initializer == nil {
		return evaluator.NewResult(jsnum.Number(found.Pos()), false, true, location != nil)
	}
	c.depth++
	result := c.evaluate(initializer, found)
	c.depth--
	return result
}

func evaluate(name string, text string) {
	opts := ast.SourceFileParseOptions{FileName: rooted(name), PathKey: tspath.PathKey(name)}
	file := parser.ParseSourceFile(opts, text, core.EnsureScriptKindFromFileName(rooted(name)))
	var found []*ast.Node
	names := map[string]*ast.Node{}
	add := func(name string, n *ast.Node) {
		if names[name] == nil {
			names[name] = n
		}
	}
	var visit ast.Visitor
	visit = func(n *ast.Node) bool {
		if n.Kind == ast.KindEnumMember || n.Kind == ast.KindVariableDeclaration {
			found = append(found, n)
			if n.Kind == ast.KindEnumMember {
				add(nameOf(n.Parent.Name())+"."+nameOf(n.Name()), n)
			}
			add(nameOf(n.Name()), n)
		}
		n.ForEachChild(visit)
		return false
	}
	file.AsNode().ForEachChild(visit)
	for _, n := range found {
		if n.Initializer() == nil {
			continue
		}
		for _, skip := range []ast.OuterExpressionKinds{0, ast.OEKAll &^ ast.OEKParentheses, 511} {
			c := &constants{names: names}
			c.evaluate = evaluator.NewEvaluator(c.entity, skip)
			r := c.evaluate(n.Initializer(), nil)
			flags := fmt.Sprintf("%t %t %t", r.IsSyntacticallyString, r.ResolvedOtherFiles, r.HasExternalReferences)
			switch v := r.Value.(type) {
			case nil:
				put("nothing", strconv.Itoa(n.Pos()), flags)
				continue
			case jsnum.Number:
				put("number", strconv.Itoa(n.Pos()), flags, bits(v))
			case string:
				put("text", strconv.Itoa(n.Pos()), flags)
			case bool:
				put("bool", strconv.Itoa(n.Pos()), flags)
			case jsnum.PseudoBigInt:
				put("big", strconv.Itoa(n.Pos()), flags)
			}
			put("as", evaluator.AnyToString(r.Value), yes(evaluator.IsTruthy(r.Value)))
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
		case "generate":
			generate(args)
		case "decode":
			decode(args[0])
		case "lines":
			lines(args[0])
		case "mapper":
			mapper(args)
		case "number":
			numbers(parseBits(args[0]), parseBits(args[1]))
		case "parse":
			put("parse", bits(jsnum.FromString(args[0])))
		case "bigint":
			bigInts(args[0], args[1])
		case "evaluate":
			evaluate(args[0], args[1])
		case "file":
			text, ok := osvfs.FS().ReadFile(rooted(args[0]))
			if !ok {
				panic(args[0])
			}
			evaluate(args[0], text)
		default:
			panic(words[0])
		}
		out.WriteByte('\n')
	}
	if err := in.Err(); err != nil {
		panic(err)
	}
}
