// The modes that only the Blood version (blood/src/printer_oracle) has. They do what the transformers, the node builder and the change tracker
// do with a printer: source maps, trees changed by code, generated names, emit flags, comments and helpers made by code. All of them print
// files with parse errors too.
//
//	maps, maps-plain, maps-preserve   the text and the source map
//	jsdocstyle                        OnlyPrintJSDocStyle, with a source map
//	parts                             each call of the text writer
//	position, position-clone          PrintAndPositionNode of each top-level statement, and of a clone without a file
//	change:MASK:SEED                  a visitor changes the tree by chance: 1 replaces, drops and adds nodes, 2 puts in generated names, 4 sets
//	                                  what an EmitContext knows of a node. Printed with a source map.
//	factory:SEED                      calls of the functions of NodeFactory with nodes of the file, and the helpers that they ask for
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
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

var allModes = []string{
	"default", "nocomments", "omitsemi", "preserve", "synth", "synthflags", "synthmulti", "maps", "maps-plain", "maps-preserve", "jsdocstyle",
	"parts", "position", "position-clone", "change:1:1", "change:2:1", "change:4:1", "change:7:2", "change:0:1", "factory:1",
}

func isCase(mode string) bool {
	switch mode {
	case "maps", "maps-plain", "maps-preserve", "jsdocstyle", "parts", "position", "position-clone", "all":
		return true
	}
	return strings.HasPrefix(mode, "change:") || strings.HasPrefix(mode, "factory:")
}

// The same pseudo-random numbers as on the other side.
type choices struct{ state uint32 }

// Each file gets other numbers.
func choicesOf(file *ast.SourceFile, seed uint32) choices { return choices{seed + uint32(file.End())*7919} }

func (c *choices) below(n uint32) uint32 {
	c.state = c.state*1664525 + 1013904223
	return (c.state >> 16) % n
}

func printCase(mode string, file *ast.SourceFile) string {
	switch {
	case mode == "all":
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
		w := &partWriter{EmitTextWriter: printer.NewTextWriter("\n", 2)}
		printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, nil).Write(file.AsNode(), file, w, nil)
		return w.log.String()
	case mode == "position", mode == "position-clone":
		return printPositions(mode, file)
	case strings.HasPrefix(mode, "change:"):
		_, rest, _ := strings.Cut(mode, ":")
		mask, seed, _ := strings.Cut(rest, ":")
		return printChanged(file, atoi(mask), uint32(atoi(seed)))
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
	path := original.FileName()
	generator := sourcemap.NewGenerator("out.js", "", path.Directory(), tspath.CaseSensitive)
	w := printer.NewTextWriter(o.NewLine.GetNewLineCharacter(), 0)
	printer.NewPrinter(o, printer.PrintHandlers{}, ec).Write(file.AsNode(), file, w, generator)
	return w.String() + "\n//map " + generator.String() + "\n"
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
	w.add("Symbol", s)
	w.EmitTextWriter.WriteSymbol(s, symbol)
}
func (w *partWriter) RawWrite(s string)     { w.add("Raw", s); w.EmitTextWriter.RawWrite(s) }
func (w *partWriter) WriteLiteral(s string) { w.add("Literal", s); w.EmitTextWriter.WriteLiteral(s) }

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
	return printWithMap(file, changed, o, t.ec)
}

func (t *changer) visit(node *ast.Node) *ast.Node {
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
		t.ec.AddVariableDeclaration(t.f.NewIdentifier("hoisted"))
	case 4:
		t.ec.AddLexicalDeclaration(t.f.NewIdentifier("lexical"))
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
	}
	return node
}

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
		switch c.below(60) {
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
			add(f.NewAwaitHelper(x()))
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
			add(f.NewRewriteRelativeImportExtensionsHelper(x(), coin(), nil, tspath.CaseSensitive))
		case 58:
			var elements []*ast.Node
			value := x()
			for n := c.below(4); n > 0; n-- {
				elements = append(elements, f.NewBindingElement(nil, nil, f.NewIdentifier([]string{"a", "b"}[c.below(2)]), nil))
			}
			add(f.NewRestHelper(value, elements, nil, file.Loc))
		case 59:
			ec.SetAssignedName(declaration(), name())
		}
	}
	changed := f.UpdateSourceFile(file, f.NewNodeList(statements), file.EndOfFileToken).AsSourceFile()
	ec.AddEmitHelper(changed.AsNode(), ec.ReadEmitHelpers()...)
	return printWithMap(file, changed, printer.PrinterOptions{SourceMap: true}, ec)
}
