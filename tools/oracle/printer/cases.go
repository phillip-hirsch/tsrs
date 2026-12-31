// The modes that only the Blood version (blood/src/printer_oracle) has. They do what the transformers, the node builder and the change tracker
// do with a printer: source maps, trees changed by code, generated names, emit flags, comments and helpers made by code. All of them print
// files with parse errors too.
//
//	maps, maps-plain, maps-preserve   the text and the source map
//	jsdocstyle                        OnlyPrintJSDocStyle, with a source map
//	parts                             each call of the text writer
//	nodes                             the first 400 nodes, each one on its own, some without the file, with the symbols of the names
//	position, position-clone          PrintAndPositionNode of each top-level statement, and of a clone without a file
//	change:MASK:SEED                  a visitor changes the tree by chance: 1 replaces, drops and adds nodes, 2 puts in generated names, 4 sets
//	                                  what an EmitContext knows of a node, 8 gives nodes the place of others, and type arguments for display.
//	                                  Printed with a source map, and then the whole tree with flags, positions and originals.
//	writer:SEED                       pieces of the text go to the three writers, cut inside characters too
//	mapped:SEED                       with the source map of a file that a content mapper made, as the declaration emitter prints one
//	factory:SEED                      calls of the functions of NodeFactory with nodes of the file, and the helpers that they ask for
//	kept:SEED                         texts of clones and new names. Some of the nodes go to a cache, are used again, and the others are let go
//	all                               all of these and those of main.go, one after the other
package main

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/binder"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/sourcemap"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

var allModes = []string{
	"default", "nocomments", "omitsemi", "preserve", "synth", "synthflags", "synthmulti", "maps", "maps-plain", "maps-preserve", "jsdocstyle",
	"parts", "position", "position-clone", "change:1:1", "change:2:1", "change:4:1", "change:7:2", "change:0:1", "factory:1", "mapped:1", "nodes",
	"change:8:1", "change:8:2", "writer:1", "kept:1", "source:1",
}

func isCase(mode string) bool {
	switch mode {
	case "maps", "maps-plain", "maps-preserve", "jsdocstyle", "parts", "nodes", "position", "position-clone", "all":
		return true
	}
	return strings.HasPrefix(mode, "change:") || strings.HasPrefix(mode, "factory:") || strings.HasPrefix(mode, "mapped:") || strings.HasPrefix(mode, "writer:") || strings.HasPrefix(mode, "kept:") || strings.HasPrefix(mode, "source:")
}

// The same pseudo-random numbers as on the other side.
type choices struct{ state uint32 }

// Each file gets other numbers.
func choicesOf(file *ast.SourceFile, seed uint32) choices {
	return choices{seed + uint32(file.End())*7919}
}

func (c *choices) below(n uint32) uint32 {
	c.state = c.state*1664525 + 1013904223
	return (c.state >> 16) % n
}

func printCase(mode string, file *ast.SourceFile) string {
	switch {
	case mode == "all":
		binder.BindSourceFile(file) // some of them need it, and the flags of the nodes show it
		var sb strings.Builder
		for _, m := range allModes {
			sb.WriteString("\n=== " + m + "\n")
			sb.WriteString(printAny(m, file))
		}
		return sb.String()
	case mode == "maps":
		return printWithMap(file, file, printer.PrinterOptions{SourceMap: true, NewLine: core.NewLineKindLF}, nil)
	case mode == "maps-plain":
		return printWithMap(file, file, printer.PrinterOptions{SourceMap: true, InlineSources: true, RemoveComments: true, OmitTrailingSemicolon: true}, nil)
	case mode == "maps-preserve":
		o := options("preserve")
		o.SourceMap = true
		o.OmitBraceSourceMapPositions = true
		return printWithMap(file, file, o, nil)
	case mode == "jsdocstyle":
		return printWithMap(file, file, printer.PrinterOptions{SourceMap: true, OnlyPrintJSDocStyle: true, OmitBraceSourceMapPositions: true}, nil)
	case mode == "parts":
		return printParts(file, nil)
	case mode == "nodes":
		return printNodes(file)
	case mode == "position", mode == "position-clone":
		return printPositions(mode, file)
	case strings.HasPrefix(mode, "change:"):
		_, rest, _ := strings.Cut(mode, ":")
		mask, seed, _ := strings.Cut(rest, ":")
		return printChanged(file, atoi(mask), uint32(atoi(seed)))
	case strings.HasPrefix(mode, "mapped:"):
		return printContentMapped(file, uint32(atoi(strings.TrimPrefix(mode, "mapped:"))))
	case strings.HasPrefix(mode, "writer:"):
		return printWriter(file, uint32(atoi(strings.TrimPrefix(mode, "writer:"))))
	case strings.HasPrefix(mode, "source:"):
		return printWithSource(file, uint32(atoi(strings.TrimPrefix(mode, "source:"))))
	case strings.HasPrefix(mode, "kept:"):
		return printKept(file, uint32(atoi(strings.TrimPrefix(mode, "kept:"))))
	default:
		_, seed, _ := strings.Cut(mode, ":")
		return printFactory(file, uint32(atoi(seed)))
	}
}

func atoi(s string) int {
	n, err := strconv.Atoi(s)
	if err != nil {
		panic(err)
	}
	return n
}

func printAny(mode string, file *ast.SourceFile) string {
	if isCase(mode) {
		return printCase(mode, file)
	}
	if strings.HasPrefix(mode, "synth") {
		return printSynthesized(mode, file)
	}
	return printer.NewPrinter(options(mode), printer.PrintHandlers{}, nil).EmitSourceFile(file)
}

func printWithMap(original *ast.SourceFile, file *ast.SourceFile, o printer.PrinterOptions, ec *printer.EmitContext) string {
	return printMapped(original, file, file, o, printer.PrintHandlers{}, ec)
}

// `source` is the source of the map.
func printMapped(original *ast.SourceFile, file *ast.SourceFile, source *ast.SourceFile, o printer.PrinterOptions, handlers printer.PrintHandlers, ec *printer.EmitContext) string {
	path := original.FileName()
	generator := sourcemap.NewGenerator("out.js", "", path.Directory(), tspath.CaseSensitive)
	w := printer.NewTextWriter(o.NewLine.GetNewLineCharacter(), 0)
	printer.NewPrinter(o, handlers, ec).Write(file.AsNode(), source, w, generator)
	return w.String() + "\n//map " + generator.String() + "\n"
}

func printParts(file *ast.SourceFile, ec *printer.EmitContext) string {
	w := &partWriter{EmitTextWriter: printer.NewTextWriter("\n", 2)}
	printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, ec).Write(file.AsNode(), file, w, nil)
	return w.log.String()
}

// Writes down what is written and with which function. It does not say how many calls of RawWrite the white space in a comment took.
type partWriter struct {
	printer.EmitTextWriter
	log  strings.Builder
	last string
}

func (w *partWriter) add(kind string, text string) {
	if text == "" {
		return
	}
	if kind != "Raw" || w.last != kind {
		w.log.WriteString("\n" + kind + " ")
	}
	w.log.WriteString(text)
	w.last = kind
}
func (w *partWriter) Write(s string) { w.add("None", s); w.EmitTextWriter.Write(s) }
func (w *partWriter) WriteTrailingSemicolon(s string) {
	w.add("TrailingSemicolon", s)
	w.EmitTextWriter.WriteTrailingSemicolon(s)
}
func (w *partWriter) WriteComment(s string)  { w.add("Comment", s); w.EmitTextWriter.WriteComment(s) }
func (w *partWriter) WriteKeyword(s string)  { w.add("Keyword", s); w.EmitTextWriter.WriteKeyword(s) }
func (w *partWriter) WriteOperator(s string) { w.add("Operator", s); w.EmitTextWriter.WriteOperator(s) }
func (w *partWriter) WritePunctuation(s string) {
	w.add("Punctuation", s)
	w.EmitTextWriter.WritePunctuation(s)
}
func (w *partWriter) WriteSpace(s string) { w.add("Space", s); w.EmitTextWriter.WriteSpace(s) }
func (w *partWriter) WriteStringLiteral(s string) {
	w.add("StringLiteral", s)
	w.EmitTextWriter.WriteStringLiteral(s)
}
func (w *partWriter) WriteParameter(s string) {
	w.add("Parameter", s)
	w.EmitTextWriter.WriteParameter(s)
}
func (w *partWriter) WriteProperty(s string) { w.add("Property", s); w.EmitTextWriter.WriteProperty(s) }
func (w *partWriter) WriteSymbol(s string, symbol *ast.Symbol) {
	if s != "" {
		w.add("Symbol", s+" of "+symbol.Name())
	}
	w.EmitTextWriter.WriteSymbol(s, symbol)
}
func (w *partWriter) WriteLine() {
	before := w.GetTextPos()
	w.EmitTextWriter.WriteLine()
	if w.GetTextPos() > before {
		w.add("Line", "-")
	}
}
func (w *partWriter) WriteLineForce(force bool) {
	before := w.GetTextPos()
	w.EmitTextWriter.WriteLineForce(force)
	if w.GetTextPos() > before {
		w.add("Line", "-")
	}
}
func (w *partWriter) RawWrite(s string)     { w.add("Raw", s); w.EmitTextWriter.RawWrite(s) }
func (w *partWriter) WriteLiteral(s string) { w.add("Literal", s); w.EmitTextWriter.WriteLiteral(s) }

func printNodes(file *ast.SourceFile) string {
	binder.BindSourceFile(file)
	var sb strings.Builder
	ec := printer.NewEmitContext()
	symbols := map[*ast.IdentifierNode]*ast.Symbol{}
	count := 0
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		if count == 400 {
			return true
		}
		if node.Symbol() != nil && node.Name() != nil && ast.IsIdentifier(node.Name()) {
			symbols[node.Name()] = node.Symbol()
		}
		switch {
		case ast.IsJSDocKind(node.Kind), node.Kind == ast.KindEndOfFile, node.Kind == ast.KindJSImportDeclaration, node.Kind == ast.KindTemplateLiteralTypeSpan, node.Kind == ast.KindBlock && !ast.IsStatement(node): // `Write` does not know them
		default:
			owner := file
			if count%2 == 0 {
				owner = nil
			}
			o := printer.PrinterOptions{PreserveSourceNewlines: count%3 == 0}
			if count%8 == 1 {
				w, done := printer.GetSingleLineStringWriter()
				printer.NewPrinter(o, printer.PrintHandlers{}, ec).Write(node, owner, w, nil)
				sb.WriteString("\n===" + w.String())
				done()
			} else {
				w := &partWriter{EmitTextWriter: printer.NewTextWriter("\n", 2)}
				p := printer.NewPrinter(o, printer.PrintHandlers{}, ec)
				p.IdToSymbol = symbols
				p.Write(node, owner, w, nil)
				sb.WriteString("\n===" + w.log.String())
			}
			count++
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
	return sb.String()
}

func printPositions(mode string, file *ast.SourceFile) string {
	var sb strings.Builder
	var log *ast.NodeVisitor
	list := func(tag string, nodes *ast.NodeList) {
		if nodes != nil {
			fmt.Fprintf(&sb, "%s%d %d %d\n", tag, len(nodes.Nodes), nodes.Pos(), nodes.End())
		}
	}
	log = ast.NewNodeVisitor(func(node *ast.Node) *ast.Node {
		if node != nil {
			fmt.Fprintf(&sb, "%d %d %d\n", node.Kind, node.Pos(), node.End())
			node.ForEachChild(func(child *ast.Node) bool {
				if child.Parent != node {
					sb.WriteString("wrong parent\n")
				}
				return false
			})
			node.VisitEachChild(log)
		}
		return node
	}, nil, ast.NodeVisitorHooks{
		VisitNodes: func(nodes *ast.NodeList, v *ast.NodeVisitor) *ast.NodeList {
			list("L", nodes)
			return v.VisitNodes(nodes)
		},
		VisitModifiers: func(nodes *ast.ModifierList, v *ast.NodeVisitor) *ast.ModifierList {
			if nodes != nil {
				list("M", &nodes.NodeList)
			}
			return v.VisitModifiers(nodes)
		},
	})
	ec := printer.NewEmitContext()
	shared := printer.NewChangeTrackerWriter("\n", 0)
	for _, statement := range file.Statements.Nodes {
		source := file
		if mode == "position-clone" {
			statement = ec.Factory.DeepCloneNode(statement)
			source = nil
		}
		text, positioned := printer.PrintAndPositionNode(ec.Factory.AsNodeFactory(), statement, source, "\n", 3, ec)
		sb.WriteString(text)
		sb.WriteString("\n---\n")
		log.VisitNode(positioned)
		fragment := printer.CreateSyntheticSourceFile(ec.Factory.AsNodeFactory(), text, ast.SourceFileParseOptions{FileName: "/fragment.ts"})
		log.VisitNode(fragment.AsNode())
		fmt.Fprintf(&sb, "%s %s %d\n", fragment.FileName(), fragment.Text(), len(fragment.ECMALineMap()))
		if mode == "position-clone" {
			if ast.GetSourceFileOfNode(statement) != nil {
				sb.WriteString("a file has the clone\n")
			}
			printer.NewPrinter(printer.PrinterOptions{}, shared.GetPrintHandlers(), ec).Write(statement, nil, shared, nil)
			sb.WriteString(shared.String())
			log.VisitNode(shared.AssignPositionsToNode(statement, ec.Factory.AsNodeFactory()))
		}
	}
	return sb.String()
}

func inStatementList(node *ast.Node) bool {
	if node.Parent == nil || !ast.IsStatement(node) {
		return false
	}
	switch node.Parent.Kind {
	case ast.KindSourceFile, ast.KindBlock, ast.KindModuleBlock, ast.KindCaseClause, ast.KindDefaultClause:
		return true
	}
	return false
}

// As `declarationMapSource` of the emitter.
type originalSource struct {
	fileName tspath.RootedFilePath
	text     string
	lineMap  []core.TextPos
}

func (s *originalSource) FileName() tspath.RootedFilePath { return s.fileName }
func (s *originalSource) Text() string                    { return s.text }
func (s *originalSource) ECMALineMap() []core.TextPos     { return s.lineMap }

// Cuts the text of the file into pieces and makes the text that they come from. Some pieces come from nowhere.
func printContentMapped(file *ast.SourceFile, seed uint32) string {
	c := choicesOf(file, seed)
	text := file.Text()
	var original strings.Builder
	var segments []spanmap.Segment
	for pos := 0; pos < len(text); {
		end := min(pos+1+int(c.below(60)), len(text))
		for end < len(text) && text[end]&0xc0 == 0x80 {
			end++
		}
		kind := spanmap.KindVerbatim
		switch c.below(8) {
		case 0:
			pos = end
			continue
		case 1:
			kind = spanmap.KindAtom
		case 2, 3:
			original.WriteString("\u00e9\n")
		}
		start := core.TextPos(original.Len())
		original.WriteString(text[pos:end])
		segments = append(segments, spanmap.Segment{VirtualStart: core.TextPos(pos), VirtualEnd: core.TextPos(end), OriginalStart: start, OriginalEnd: core.TextPos(original.Len()), Kind: kind, Features: spanmap.FeatureAll})
		pos = end
	}
	spanMap := spanmap.New(segments)
	// Go adds no source for a JSON file.
	name := string(file.FileName()) + map[uint32]string{0: ".json", 2: ".vue"}[seed%4]
	source := &originalSource{tspath.RootedFilePath(name), original.String(), core.ComputeECMALineStarts(original.String())}
	handlers := printer.PrintHandlers{MapSourcePosition: func(s sourcemap.Source, pos int) (sourcemap.Source, int, bool) {
		if s.FileName() != file.FileName() {
			return s, pos, true
		}
		mapped, ok := spanMap.VirtualToOriginalPositionExact(core.TextPos(pos))
		if !ok {
			return nil, 0, false
		}
		return source, int(mapped), true
	}}
	// Some nodes get another range, which may start or end inside a character.
	ec := printer.NewEmitContext()
	c = choicesOf(file, seed+1)
	var move func(node *ast.Node) bool
	move = func(node *ast.Node) bool {
		if c.below(12) == 0 {
			pos := int(c.below(uint32(len(text) + 1)))
			ec.SetSourceMapRange(node, core.NewTextRange(pos, min(pos+int(c.below(5)), len(text))))
		}
		return node.ForEachChild(move)
	}
	move(file.AsNode())
	node := file
	if seed%8 >= 4 {
		// Another tree of the same name than the source of the map.
		node = ec.Factory.UpdateSourceFile(file, file.Statements.Clone(ec.Factory), file.EndOfFileToken).AsSourceFile()
	}
	return printMapped(file, node, file, printer.PrinterOptions{SourceMap: true, InlineSources: true, OmitBraceSourceMapPositions: true}, handlers, ec)
}

// Prints a file with another one as the source of the map, which has the text of the file in another order.
func printWithSource(file *ast.SourceFile, seed uint32) string {
	c := choicesOf(file, seed)
	text := file.Text()
	at := int(c.below(uint32(len(text) + 1)))
	for at < len(text) && text[at]&0xc0 == 0x80 {
		at++
	}
	name := "/w/other.ts"
	if seed%4 == 0 {
		name = "/w/other.json"
	}
	ec := printer.NewEmitContext()
	source := printer.CreateSyntheticSourceFile(ec.Factory.AsNodeFactory(), text[at:]+text[:at], ast.SourceFileParseOptions{FileName: tspath.RootedFilePath(name)})
	return printMapped(file, file, source, printer.PrinterOptions{SourceMap: true, InlineSources: true}, printer.PrintHandlers{}, ec)
}

// A changer is a transformer without a purpose.
type changer struct {
	ec      *printer.EmitContext
	f       *printer.NodeFactory
	c       choices
	mask    int
	file    *ast.SourceFile
	visitor *ast.NodeVisitor
	last    *ast.Node // the node that was visited before
	name    *ast.Node // a generated name
}

func printChanged(file *ast.SourceFile, mask int, seed uint32) string {
	if mask&2 != 0 {
		binder.BindSourceFile(file)
	}
	t := &changer{ec: printer.NewEmitContext(), mask: mask, c: choicesOf(file, seed), file: file, last: file.AsNode()}
	t.f = t.ec.Factory
	t.visitor = t.ec.NewNodeVisitor(t.visit)
	changed := t.visitor.VisitNode(file.AsNode()).AsSourceFile()
	t.ec.AddEmitHelper(changed.AsNode(), t.ec.ReadEmitHelpers()...)
	o := printer.PrinterOptions{SourceMap: true}
	if seed%2 == 0 {
		o.PreserveSourceNewlines = true
		o.NeverAsciiEscape = true
	}
	return printWithMap(file, changed, o, t.ec) + describe(t.ec, changed) + printParts(changed, t.ec)
}

// The whole tree. Emit reads the flags and the originals of a changed tree.
func describe(ec *printer.EmitContext, file *ast.SourceFile) string {
	var sb strings.Builder
	fmt.Fprintf(&sb, "%t %d %d %d %d %d %d\n", file.IsBound(), file.IdentifierCount, file.NodeCount, file.TextCount, len(file.Diagnostics()), len(file.BindDiagnostics()), file.SymbolCount)
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		fmt.Fprintf(&sb, "%d %d %d %d", node.Kind, node.Flags, node.Pos(), node.End())
		if parsed := ec.ParseNode(node); parsed != nil {
			fmt.Fprintf(&sb, " of %d %d", parsed.Kind, parsed.Pos())
		}
		sb.WriteString("\n")
		return node.ForEachChild(visit)
	}
	visit(file.AsNode())
	return sb.String()
}

func (t *changer) visit(node *ast.Node) *ast.Node {
	if t.mask&8 != 0 {
		return t.move(node)
	}
	if t.mask&2 != 0 {
		if name := t.generateName(node); name != nil {
			return name
		}
	}
	if t.mask&1 == 0 {
		return t.annotate(t.visitor.VisitEachChild(node))
	}
	switch node.Kind {
	case ast.KindIdentifier:
		switch t.c.below(12) {
		case 0:
			return t.f.DeepCloneNode(node)
		case 1:
			name := t.f.NewIdentifier("q_" + node.Text())
			name.Loc = node.Loc
			t.ec.SetOriginal(name, node)
			return name
		case 2:
			return t.f.NewIdentifier("\u00e9\U0001f600")
		}
		return t.annotate(node)
	case ast.KindStringLiteral:
		switch t.c.below(6) {
		case 0:
			return t.f.NewStringLiteral(node.Text()+"\u2028\u00e9\"'\\\x00\x001\U0001f600", ast.TokenFlagsNone)
		case 1:
			return t.f.NewStringLiteral(node.Text()+"'\"`${\t\r\n", ast.TokenFlagsSingleQuote)
		case 2:
			return t.f.NewStringLiteralFromNode(node)
		}
		return t.annotate(node)
	case ast.KindNumericLiteral:
		switch t.c.below(6) {
		case 0:
			return t.f.NewNumericLiteral(node.Text(), ast.TokenFlagsNone)
		case 1:
			return t.f.NewStringLiteralFromNode(node)
		}
		return t.annotate(node)
	case ast.KindParenthesizedExpression, ast.KindParenthesizedType:
		// The printer has to put them back where they are needed.
		if t.c.below(3) != 0 {
			inner := node.Type()
			if node.Kind == ast.KindParenthesizedExpression {
				inner = node.Expression()
			}
			return t.visitor.VisitNode(inner)
		}
	}
	if !inStatementList(node) {
		return t.annotate(t.visitor.VisitEachChild(node))
	}
	switch t.c.below(20) {
	case 0:
		return nil
	case 1:
		visited := t.visitor.VisitEachChild(node)
		return t.f.NewSyntaxList([]*ast.Node{visited, t.f.DeepCloneNode(node)})
	case 2:
		return t.ec.NewNotEmittedStatement(node)
	case 3:
		name := t.f.NewIdentifier("hoisted")
		name.Loc = node.Loc
		t.ec.AddVariableDeclaration(name)
	case 4:
		name := t.f.NewIdentifier("lexical")
		name.Loc = node.Loc
		t.ec.AddLexicalDeclaration(name)
	case 5:
		t.ec.AddInitializationStatement(t.f.NewExpressionStatement(t.f.NewVoidZeroExpression()))
	case 6:
		visited := t.visitor.VisitEachChild(node)
		block := t.f.NewBlock(t.f.NewNodeList([]*ast.Node{visited}), t.c.below(2) == 0)
		block.Loc = node.Loc
		t.ec.SetOriginal(block, node)
		return block
	case 7:
		return t.f.NewSyntaxList(nil)
	}
	return t.annotate(t.visitor.VisitEachChild(node))
}

// Gives a copy of the node the place of the node before it, as if it came from there, or any other place, or sets type arguments for display.
func (t *changer) move(node *ast.Node) *ast.Node {
	last := t.last
	t.last = node
	visited := t.visitor.VisitEachChild(node)
	if node.Kind == ast.KindIdentifier && t.c.below(20) == 0 {
		switch t.c.below(3) {
		case 0:
			t.ec.SetDisplayTypeArguments(node, nil)
		case 1:
			t.ec.SetDisplayTypeArguments(node, t.f.NewNodeList([]*ast.Node{t.f.NewTypeReferenceNode(t.f.NewIdentifier("T"), nil)}))
		}
		name := t.f.NewIdentifier("shown")
		t.ec.SetDisplayTypeArguments(name, t.f.NewNodeList([]*ast.Node{t.f.NewKeywordTypeNode(ast.KindAnyKeyword), t.f.NewTypeReferenceNode(node, nil)}))
		t.ec.SetOriginal(name, node)
		return name
	}
	if node.Kind == ast.KindSourceFile || t.c.below(8) != 0 {
		return visited
	}
	if visited == node {
		visited = node.Clone(t.f)
	}
	visited.Loc = last.Loc
	if t.c.below(3) == 0 {
		// Anywhere, also inside a comment.
		end := t.c.below(uint32(t.file.End()) + 1)
		visited.Loc = core.NewTextRange(int(t.c.below(end+1)), int(end))
	}
	return visited
}

// Makes texts as the node builder does for diagnostics.
func printKept(file *ast.SourceFile, seed uint32) string {
	var sb strings.Builder
	ec := printer.NewEmitContext()
	var p *printer.Printer
	c := choicesOf(file, seed)
	print := func(node *ast.Node) {
		w := printer.NewTextWriter("\n", 0)
		p.Write(node, nil, w, nil)
		sb.WriteString(w.String() + "\n---\n")
	}
	var cache []*ast.Node
	for i, statement := range file.Statements.Nodes[:min(len(file.Statements.Nodes), 60)] {
		p = printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, ec)
		node := ec.Factory.DeepCloneNode(statement)
		if c.below(2) == 0 {
			ec.AddEmitFlags(node, printer.EFSingleLine)
			ec.AddSyntheticLeadingComment(node, ast.KindMultiLineCommentTrivia, fmt.Sprintf("text %d", i), true)
		}
		name := ec.Factory.NewUniqueName("name")
		ec.SetDisplayTypeArguments(name, ec.Factory.NewNodeList([]*ast.Node{ec.Factory.NewKeywordTypeNode(ast.KindAnyKeyword)}))
		named := ec.Factory.NewExpressionStatement(name)
		// The printer remembers this one by the node, and the other one by a number.
		of := ec.Factory.NewGeneratedNameForNode(ec.Factory.NewIdentifier(fmt.Sprintf("of%d", c.below(9))))
		print(ec.Factory.NewExpressionStatement(of))
		print(node)
		print(named)
		for _, cached := range cache {
			if c.below(4) == 0 {
				print(cached)
				print(ec.Factory.DeepCloneNode(cached))
			}
		}
		ec.ClearDisplayTypeArguments()
		if c.below(3) == 0 {
			cache = append(cache, node, named)
		}
		ec.Factory.ReleaseArenas()
	}
	return sb.String()
}

var writeKinds = []func(w printer.EmitTextWriter, s string){
	printer.EmitTextWriter.Write, printer.EmitTextWriter.WriteComment, printer.EmitTextWriter.WriteKeyword, printer.EmitTextWriter.WriteLiteral,
	printer.EmitTextWriter.WriteStringLiteral, printer.EmitTextWriter.WriteSpace, printer.EmitTextWriter.WriteTrailingSemicolon,
}

func printWriter(file *ast.SourceFile, seed uint32) string {
	var sb strings.Builder
	line, done := printer.GetSingleLineStringWriter()
	defer done()
	for i, w := range []printer.EmitTextWriter{printer.NewTextWriter("\n", 2), line, printer.NewChangeTrackerWriter("\r\n", 0)} {
		c := choicesOf(file, seed+uint32(i))
		text := file.Text()
		text = text[:min(len(text), 3000)]
		for pos := 0; pos < len(text); {
			end := min(pos+int(c.below(12)), len(text))
			piece := text[pos:end]
			pos = end
			switch c.below(20) {
			case 0, 1, 2, 3, 4:
				w.RawWrite(piece)
			case 5:
				w.WriteLine()
			case 6:
				w.WriteLineForce(c.below(2) == 0)
			case 7:
				w.IncreaseIndent()
			case 8:
				if w.GetIndent() > 0 {
					w.DecreaseIndent()
				}
			case 9:
				if c.below(8) == 0 {
					sb.WriteString(w.String() + "\n---\n")
					w.Clear()
				}
			default:
				writeKinds[c.below(uint32(len(writeKinds)))](w, piece)
			}
			if c.below(3) == 0 {
				fmt.Fprintf(&sb, "%d %d %d %d %t %t %t\n", w.GetColumn(), w.GetLine(), w.GetTextPos(), w.GetIndent(), w.IsAtStartOfLine(), w.HasTrailingComment(), w.HasTrailingWhitespace())
			}
		}
		sb.WriteString(w.String() + "\n===\n")
	}
	return sb.String()
}

// Whether the printer takes any expression in place of node.
func isAnyExpression(node *ast.Node) bool {
	if node.Parent == nil {
		return false
	}
	switch node.Parent.Kind {
	case ast.KindBinaryExpression, ast.KindCallExpression, ast.KindReturnStatement, ast.KindArrayLiteralExpression, ast.KindExpressionStatement:
		return true
	}
	return false
}

func (t *changer) generateName(node *ast.Node) *ast.Node {
	if (ast.IsPrivateIdentifier(node) || ast.IsIdentifier(node)) && node.Text() == "" {
		return nil // Go would put a number into the text that says how many names the process has made.
	}
	if ast.IsPrivateIdentifier(node) {
		switch t.c.below(5) {
		case 0:
			return t.f.NewUniquePrivateName(node.Text())
		case 1:
			return t.f.NewUniquePrivateNameEx("#p", printer.AutoGenerateOptions{Prefix: "a", Suffix: "_z"})
		case 2:
			return t.f.NewGeneratedPrivateNameForNode(node)
		case 3:
			return t.f.NewGeneratedPrivateNameForNodeEx(node, printer.AutoGenerateOptions{Prefix: "_", Suffix: "_get"})
		}
		return nil
	}
	if !ast.IsIdentifier(node) {
		return nil
	}
	nested := printer.GeneratedIdentifierFlagsReservedInNestedScopes
	optimistic := printer.GeneratedIdentifierFlagsOptimistic
	fileLevel := printer.GeneratedIdentifierFlagsFileLevel
	switch t.c.below(24) {
	case 0:
		t.name = t.f.NewTempVariable()
	case 1:
		t.name = t.f.NewLoopVariable()
	case 2:
		t.name = t.f.NewUniqueName(node.Text())
	case 3:
		t.name = t.f.NewUniqueNameEx(node.Text(), printer.AutoGenerateOptions{Flags: printer.GeneratedIdentifierFlags(optimistic)})
	case 4:
		t.name = t.f.NewUniqueNameEx(node.Text(), printer.AutoGenerateOptions{Flags: printer.GeneratedIdentifierFlags(optimistic | fileLevel)})
	case 5:
		if node.Parent == nil {
			return nil
		}
		t.name = t.f.NewGeneratedNameForNode(node.Parent)
	case 6:
		t.name = t.f.NewGeneratedNameForNodeEx(node, printer.AutoGenerateOptions{Prefix: "a_", Suffix: "$"})
	case 7:
		t.name = t.f.NewTempVariableEx(printer.AutoGenerateOptions{Flags: printer.GeneratedIdentifierFlags(nested)})
	case 8:
		t.name = t.f.NewLoopVariableEx(printer.AutoGenerateOptions{Flags: printer.GeneratedIdentifierFlags(nested), Suffix: "_1"})
	case 9:
		t.name = t.f.NewUniqueNameEx("_a", printer.AutoGenerateOptions{Flags: printer.GeneratedIdentifierFlags(nested | optimistic), Prefix: "p"})
	case 10:
		if t.name == nil {
			return nil
		}
		return t.name
	case 11:
		if t.name == nil {
			return nil
		}
		return t.f.DeepCloneNode(t.name)
	case 12:
		if t.name == nil {
			return nil
		}
		t.name = t.f.NewGeneratedNameForNode(t.name)
	case 13:
		t.name = t.f.NewUniqueNameEx("i", printer.AutoGenerateOptions{Flags: printer.GeneratedIdentifierFlags(optimistic)})
	case 14:
		if t.name == nil || !isAnyExpression(node) {
			return nil
		}
		return t.f.NewStringLiteralFromNode(t.name)
	case 15:
		t.name = t.f.NewTempVariable()
		t.ec.AddVariableDeclaration(t.name)
	default:
		return nil
	}
	return t.name
}

var tokens = []ast.Kind{
	ast.KindOpenBraceToken, ast.KindCloseBraceToken, ast.KindOpenParenToken, ast.KindCloseParenToken, ast.KindEqualsToken, ast.KindColonToken,
	ast.KindReturnKeyword, ast.KindIfKeyword, ast.KindCommaToken, ast.KindDotToken,
}

func (t *changer) annotate(node *ast.Node) *ast.Node {
	if t.mask&4 == 0 {
		return node
	}
	last := t.last
	t.last = node
	switch t.c.below(40) {
	case 0, 1, 2:
		t.ec.AddEmitFlags(node, printer.EmitFlags(1)<<t.c.below(25))
	case 3:
		t.ec.SetEmitFlags(node, printer.EmitFlags(1)<<t.c.below(13)|printer.EmitFlags(1)<<t.c.below(25))
	case 4:
		t.ec.SetCommentRange(node, last.Loc)
	case 5:
		t.ec.SetSourceMapRange(node, last.Loc)
	case 6:
		t.ec.SetCommentRange(node, core.UndefinedTextRange())
	case 7:
		t.ec.SetSourceMapRange(node, core.UndefinedTextRange())
	case 8:
		t.ec.AddSyntheticLeadingComment(node, ast.KindSingleLineCommentTrivia, " leading \u00e9", t.c.below(2) == 0)
	case 9:
		t.ec.AddSyntheticLeadingComment(node, ast.KindMultiLineCommentTrivia, "*\n * leading\n ", t.c.below(2) == 0)
	case 10:
		t.ec.AddSyntheticTrailingComment(node, ast.KindSingleLineCommentTrivia, " trailing", t.c.below(2) == 0)
	case 11:
		t.ec.AddSyntheticTrailingComment(node, ast.KindMultiLineCommentTrivia, " trailing ", t.c.below(2) == 0)
	case 12, 13:
		t.ec.SetTokenSourceMapRange(node, tokens[t.c.below(uint32(len(tokens)))], last.Loc)
	case 14:
		t.ec.SetTypeNode(node, last)
	case 15:
		t.ec.AssignCommentAndSourceMapRanges(node, last)
	case 16:
		t.ec.AddEmitFlags(node, printer.EFNoComments)
	case 17:
		t.ec.AddEmitFlags(node, printer.EFNoSourceMap)
	case 18:
		t.f.NewAwaitHelper(t.f.NewThisExpression())
	case 19:
		t.f.NewTemplateObjectHelper(t.f.NewThisExpression(), t.f.NewThisExpression())
		t.ec.AddEmitHelper(node, t.ec.ReadEmitHelpers()...)
	case 20, 21, 22, 23, 24:
		if node.Kind == ast.KindEmptyStatement {
			t.ec.SetSnippetElement(node, printer.SnippetElement{Kind: printer.SnippetKindTabStop, Order: int(t.c.below(3))})
		}
	case 25, 26, 27, 28, 29, 30, 31, 32:
		return t.wrap(node)
	}
	return node
}

// Puts a partially emitted expression around the expression of a statement, with a comment that may break the line.
func (t *changer) wrap(node *ast.Node) *ast.Node {
	switch node.Kind {
	case ast.KindReturnStatement, ast.KindThrowStatement, ast.KindYieldExpression, ast.KindExpressionStatement:
	default:
		return node
	}
	expression := node.Expression()
	if expression == nil {
		return node
	}
	outer := t.f.NewPartiallyEmittedExpression(expression)
	switch t.c.below(3) {
	case 0:
		outer.Loc = expression.Loc
	case 1:
		outer.Loc = node.Loc
	}
	if t.c.below(2) == 0 {
		t.ec.SetOriginal(outer, expression)
	}
	kinds := []ast.Kind{ast.KindSingleLineCommentTrivia, ast.KindMultiLineCommentTrivia}
	if t.c.below(2) == 0 {
		at := []*ast.Node{outer, expression}[t.c.below(2)]
		t.ec.AddSyntheticLeadingComment(at, kinds[t.c.below(2)], " w ", t.c.below(2) == 0)
	}
	switch node.Kind {
	case ast.KindReturnStatement:
		return t.f.UpdateReturnStatement(node.AsReturnStatement(), outer)
	case ast.KindThrowStatement:
		return t.f.UpdateThrowStatement(node.AsThrowStatement(), outer)
	case ast.KindYieldExpression:
		return t.f.UpdateYieldExpression(node.AsYieldExpression(), node.AsYieldExpression().AsteriskToken, outer)
	}
	return t.f.UpdateExpressionStatement(node.AsExpressionStatement(), outer)
}

var rewrites = []tspath.ExtensionRewrite{{Source: ".vue", Target: ".js"}, {Source: ".a\"b", Target: ".js", Runtime: true}}

// Calls most functions of the factory.
func printFactory(file *ast.SourceFile, seed uint32) string {
	ec := printer.NewEmitContext()
	f := ec.Factory
	c := choicesOf(file, seed)
	var expressions []*ast.Node
	var declarations []*ast.Node
	var find func(node *ast.Node) bool
	find = func(node *ast.Node) bool {
		if len(expressions) < 60 && ast.IsExpression(node) {
			expressions = append(expressions, node)
		}
		// Go can't make a name from a pattern or a computed name, or for `export { x }`.
		hasName := node.Name() == nil || !ast.IsBindingPattern(node.Name()) && node.Name().Kind != ast.KindComputedPropertyName
		if len(declarations) < 60 && ast.IsDeclaration(node) && hasName && (node.Kind != ast.KindExportDeclaration || node.ModuleSpecifier() != nil) {
			declarations = append(declarations, node)
		}
		node.ForEachChild(find)
		return false
	}
	find(file.AsNode())
	if len(expressions) == 0 || len(declarations) == 0 {
		return ""
	}
	x := func() *ast.Node { return expressions[c.below(uint32(len(expressions)))] }
	some := func() []*ast.Node {
		var nodes []*ast.Node
		for n := c.below(4); n > 0; n-- {
			nodes = append(nodes, x())
		}
		return nodes
	}
	declaration := func() *ast.Node { return declarations[c.below(uint32(len(declarations)))] }
	coin := func() bool { return c.below(2) == 0 }
	maybe := func() *ast.Node {
		if coin() {
			return nil
		}
		return x()
	}
	name := func() *ast.Node { return f.NewIdentifier("name") }
	maybeName := func() *ast.Node {
		if coin() {
			return nil
		}
		return name()
	}
	block := func() *ast.Node {
		return f.NewBlock(f.NewNodeList([]*ast.Node{f.NewExpressionStatement(x())}), coin())
	}
	var statements []*ast.Node
	add := func(node *ast.Node) {
		if node == nil {
			node = f.NewIdentifier("nil")
		}
		if ast.IsStatement(node) {
			statements = append(statements, node)
		} else if ast.IsPropertyAssignment(node) {
			statements = append(statements, f.NewExpressionStatement(f.NewObjectLiteralExpression(f.NewNodeList([]*ast.Node{node}), coin())))
		} else {
			statements = append(statements, f.NewExpressionStatement(node))
		}
	}
	for i := 0; i < 60; i++ {
		switch c.below(74) {
		case 0:
			add(f.NewCommaExpression(x(), x()))
		case 1:
			add(f.NewAssignmentExpression(x(), x()))
		case 2:
			add(f.NewLogicalORExpression(x(), x()))
		case 3:
			add(f.NewLogicalANDExpression(x(), x()))
		case 4:
			add(f.NewStrictEqualityExpression(x(), x()))
		case 5:
			add(f.NewStrictInequalityExpression(x(), x()))
		case 6:
			add(f.NewVoidZeroExpression())
		case 7:
			add(f.InlineExpressions(some()))
		case 8:
			add(f.NewTypeCheck(x(), "undefined"))
		case 9:
			add(f.NewMethodCall(x(), name(), some()))
		case 10:
			add(f.NewGlobalMethodCall("Object", "keys", some()))
		case 11:
			add(f.NewFunctionCallCall(x(), x(), some()))
		case 12:
			add(f.NewArraySliceCall(x(), int(c.below(3))))
		case 13:
			add(f.RestoreOuterExpressions(maybe(), x(), ast.OEKAll))
		case 14:
			add(f.RestoreOuterExpressions(x(), x(), ast.OEKTypeAssertions))
		case 15:
			for _, s := range f.EnsureUseStrict(statements) {
				if len(statements) < 80 {
					add(s)
				}
			}
		case 16:
			a, b := f.SplitStandardPrologue(statements)
			d, e := f.SplitCustomPrologue(statements)
			add(f.NewNumericLiteral(fmt.Sprintf("%d", len(a)*1000000+len(b)*10000+len(d)*100+len(e)), ast.TokenFlagsNone))
		case 17:
			add(f.GetLocalName(declaration()))
		case 18:
			add(f.GetLocalNameEx(declaration(), printer.AssignedNameOptions{AllowComments: coin(), AllowSourceMaps: coin(), IgnoreAssignedName: coin()}))
		case 19:
			add(f.GetExportName(declaration()))
		case 20:
			add(f.GetExportNameEx(declaration(), printer.AssignedNameOptions{AllowComments: coin(), AllowSourceMaps: coin(), IgnoreAssignedName: coin()}))
		case 21:
			add(f.GetDeclarationName(declaration()))
		case 22:
			add(f.GetNamespaceMemberName(name(), name(), printer.NameOptions{AllowComments: coin(), AllowSourceMaps: coin()}))
		case 23:
			ns := name()
			if coin() {
				ns = nil
			}
			add(f.GetExternalModuleOrNamespaceExportName(ns, declaration(), coin(), coin()))
		case 24:
			add(f.NewDecorateHelper(some(), x(), maybe(), maybe()))
		case 25:
			add(f.NewMetadataHelper("design:type", x()))
		case 26:
			add(f.NewParamHelper(x(), int(c.below(5)), x().Loc))
		case 27:
			add(f.NewAddDisposableResourceHelper(x(), x(), coin()))
		case 28:
			add(f.NewDisposeResourcesHelper(x()))
		case 29:
			add(f.NewClassPrivateFieldGetHelper(x(), name(), printer.PrivateIdentifierKindField, nil))
		case 30:
			add(f.NewClassPrivateFieldGetHelper(x(), name(), printer.PrivateIdentifierKindMethod, name()))
		case 31:
			add(f.NewClassPrivateFieldSetHelper(x(), name(), x(), printer.PrivateIdentifierKindAccessor, name()))
		case 32:
			add(f.NewClassPrivateFieldInHelper(name(), x()))
		case 33:
			add(f.NewObjectDefinePropertyCall(x(), x(), x()))
		case 34:
			add(f.NewReflectGetCall(x(), x(), x()))
		case 35:
			add(f.NewReflectSetCall(x(), x(), x(), x()))
		case 36:
			add(f.NewFunctionBindCall(x(), x(), some()))
		case 37:
			add(f.NewImmediatelyInvokedArrowFunction([]*ast.Node{f.NewExpressionStatement(x())}))
		case 38:
			add(f.NewExportDefault(x()))
		case 39:
			add(f.NewExternalModuleExport(name()))
		case 40:
			add(f.NewAssignHelper(some(), core.ScriptTargetES2015))
		case 41:
			call := f.NewAwaitHelper(x())
			if ec.IsCallToHelper(call, "__await") && !ec.IsCallToHelper(call, "__rest") && !ec.IsCallToHelper(x(), "__await") {
				add(call)
			}
		case 42:
			add(f.NewAsyncGeneratorHelper(f.NewFunctionExpression(nil, f.NewToken(ast.KindAsteriskToken), nil, nil, f.NewNodeList(nil), nil, nil, block()), coin()))
		case 43:
			add(f.NewAsyncDelegatorHelper(x()))
		case 44:
			add(f.NewAsyncValuesHelper(x()))
		case 45:
			add(f.NewAwaiterHelper(coin(), maybe(), nil, block()))
		case 46:
			add(f.NewESDecorateClassContextObject(x(), name()))
		case 47:
			computed := coin()
			nameExpression := name()
			if computed {
				nameExpression = x()
			}
			add(f.NewESDecorateClassElementContextObject("method", computed, nameExpression, coin(), coin(), coin(), coin(), name()))
		case 48:
			add(f.NewESDecorateHelper(x(), x(), x(), x(), x(), x()))
		case 49:
			add(f.NewRunInitializersHelper(x(), x(), maybe()))
		case 50:
			add(f.NewTemplateObjectHelper(x(), x()))
		case 51:
			add(f.NewPropKeyHelper(x()))
		case 52:
			add(f.NewSetFunctionNameHelper(x(), x(), []string{"", "get"}[c.below(2)]))
		case 53:
			add(f.NewImportDefaultHelper(x()))
		case 54:
			add(f.NewImportStarHelper(x()))
		case 55:
			add(f.NewExportStarHelper(x(), x()))
		case 56:
			add(f.NewAssignmentTargetWrapper(name(), x()))
		case 57:
			add(f.NewRewriteRelativeImportExtensionsHelper(x(), coin(), rewrites[:c.below(3)], []tspath.CaseSensitivity{tspath.CaseSensitive, tspath.CaseInsensitive}[c.below(2)]))
		case 58:
			var elements []*ast.Node
			value := x()
			for n := c.below(4); n > 0; n-- {
				elements = append(elements, f.NewBindingElement(nil, nil, f.NewIdentifier([]string{"a", "b"}[c.below(2)]), nil))
			}
			add(f.NewRestHelper(value, elements, nil, file.Loc))
		case 59:
			ec.SetAssignedName(declaration(), name())
		// The printer leaves these children out if they are nil.
		case 60:
			spread := f.NewSpreadAssignment(maybe())
			add(f.NewObjectLiteralExpression(f.NewNodeList([]*ast.Node{spread}), coin()))
		case 61:
			property := f.NewPropertyAssignment(nil, maybeName(), nil, nil, x())
			add(f.NewObjectLiteralExpression(f.NewNodeList([]*ast.Node{property}), coin()))
		case 62:
			add(f.NewModuleDeclaration(nil, ast.KindNamespaceKeyword, maybeName(), nil, nil))
		case 63:
			specifier := f.NewExportSpecifier(coin(), nil, maybeName())
			add(f.NewExportDeclaration(nil, false, f.NewNamedExports(f.NewNodeList([]*ast.Node{specifier})), nil, nil))
		// The children of a SyntaxList take its place.
		case 64:
			first := x()
			list := f.NewNodeList([]*ast.Node{first, f.NewSyntaxList(some()), x()})
			add(f.DeepCloneNode(f.NewArrayLiteralExpression(list, coin())))
		case 65:
			first := x()
			list := f.NewNodeList([]*ast.Node{first, x(), f.NewSyntaxList(some()), x()})
			visitor := ec.NewNodeVisitor(func(node *ast.Node) *ast.Node {
				if node == first {
					return name()
				}
				return node
			})
			add(visitor.VisitEachChild(f.NewArrayLiteralExpression(list, coin())))
		case 66:
			add(f.DeepCloneNode(f.NewParenthesizedExpression(f.NewSyntaxList([]*ast.Node{x()}))))
		// An updated node keeps its kind. Go doesn't print the ones from JSDoc.
		case 67:
			create := f.NewImportDeclaration
			if coin() {
				create = f.NewJSImportDeclaration
			}
			node := create(nil, nil, f.NewStringLiteral("a", ast.TokenFlagsNone), nil)
			updated := f.UpdateImportDeclaration(node.AsImportDeclaration(), nil, nil, f.NewStringLiteral("b", ast.TokenFlagsNone), nil)
			if updated.Kind == ast.KindJSImportDeclaration {
				updated = f.NewIdentifier("js")
			}
			add(updated)
		case 68:
			create := f.NewTypeAliasDeclaration
			if coin() {
				create = f.NewJSTypeAliasDeclaration
			}
			node := create(nil, name(), nil, f.NewKeywordTypeNode(ast.KindAnyKeyword))
			updated := f.UpdateTypeAliasDeclaration(node.AsTypeAliasDeclaration(), nil, name(), nil, f.NewKeywordTypeNode(ast.KindStringKeyword))
			if updated.Kind == ast.KindJSTypeAliasDeclaration {
				updated = f.NewIdentifier("js")
			}
			add(updated)
		case 69:
			list := f.NewSyntaxList(some())
			if f.UpdateSyntaxList(list.AsSyntaxList(), some()) == list {
				add(f.NewIdentifier("same"))
			}
		case 70:
			create := f.NewGetAccessorDeclaration
			if coin() {
				create = f.NewSetAccessorDeclaration
			}
			accessor := create(nil, maybeName(), nil, f.NewNodeList(nil), nil, nil, block())
			add(f.NewObjectLiteralExpression(f.NewNodeList([]*ast.Node{accessor}), coin()))
		// Names with the same prefix and suffix count together. A lone hash is dropped, but doesn't count as none.
		case 71:
			affixes := []string{"", "#", "a", "#a", "##", "##a"}
			var names []*ast.Node
			for n := c.below(5); n > 0; n-- {
				options := printer.AutoGenerateOptions{Prefix: affixes[c.below(6)], Suffix: affixes[c.below(6)]}
				if coin() {
					names = append(names, f.NewTempVariableEx(options))
				} else {
					private := f.NewUniquePrivateNameEx("###x", options)
					if coin() {
						private = f.NewGeneratedPrivateNameForNodeEx(f.NewVoidZeroExpression(), options)
					}
					names = append(names, f.NewPropertyAccessExpression(name(), nil, private, ast.NodeFlagsNone))
				}
			}
			add(f.NewArrayLiteralExpression(f.NewNodeList(names), coin()))
		// A SyntaxList becomes a block where a statement has one statement as its body.
		case 72:
			var body []*ast.Node
			for n := c.below(4); n > 0; n-- {
				body = append(body, f.NewExpressionStatement(x()))
			}
			statement := f.NewWhileStatement(x(), f.NewSyntaxList(body))
			if coin() {
				statement = f.NewIfStatement(x(), f.NewSyntaxList(body), nil)
			}
			add(f.DeepCloneNode(statement))
		// A SyntaxList in a SyntaxList is its only child.
		case 73:
			inner := f.NewSyntaxList([]*ast.Node{x()})
			add(f.DeepCloneNode(f.NewArrayLiteralExpression(f.NewNodeList([]*ast.Node{f.NewSyntaxList([]*ast.Node{x(), inner})}), coin())))
			add(f.DeepCloneNode(nil))
		}
	}
	changed := f.UpdateSourceFile(file, f.NewNodeList(statements), file.EndOfFileToken).AsSourceFile()
	ec.AddEmitHelper(changed.AsNode(), ec.ReadEmitHelpers()...)
	if coin() {
		ec.MoveEmitHelpers(changed.AsNode(), changed.EndOfFileToken, func(helper *printer.EmitHelper) bool { return len(helper.ImportName)%2 == 0 })
	}
	return printWithMap(file, changed, printer.PrinterOptions{SourceMap: true}, ec) + "//list " + printPicked(&c) + "\n"
}

// Prints a list with any of three nodes, in any order and more than once, and keeps the lines of the source.
func printPicked(c *choices) string {
	ec := printer.NewEmitContext()
	f := ec.Factory
	file := printer.CreateSyntheticSourceFile(f.AsNodeFactory(), "a\nb\n\nc", ast.SourceFileParseOptions{FileName: "/input.ts"})
	nodes := []*ast.Node{f.NewIdentifier("a"), f.NewIdentifier("b"), f.NewIdentifier("c")}
	for i, at := range []int{0, 2, 5} {
		nodes[i].Loc = core.NewTextRange(at, at+1)
	}
	var picked []*ast.Node
	for n := c.below(6); n > 0; n-- {
		picked = append(picked, nodes[c.below(3)])
	}
	list := f.NewNodeList(picked)
	list.Loc = core.NewTextRange(0, 6)
	array := f.NewArrayLiteralExpression(list, false)
	array.Loc = list.Loc
	ast.SetParentInChildren(array)
	array.Parent = file.AsNode()
	return printer.NewPrinter(printer.PrinterOptions{PreserveSourceNewlines: true}, printer.PrintHandlers{}, ec).Emit(array, file)
}
