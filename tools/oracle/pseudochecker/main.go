// tsrs-oracle-pseudochecker: the pseudo types that the pinned Go `pseudochecker` gives for a file, for the Blood port to match.
//
//	tsrs-oracle-pseudochecker print FILE [FLAGS]   print all answers for FILE
//	tsrs-oracle-pseudochecker hash < list          print "hash<TAB>panics<TAB>path" for every "path[\tFLAGS]" line of stdin
//
// FLAGS and the lists are those of the AST oracle (tools/oracle/ast/main.go).
//
// Each file is bound. Then come the questions about every node of its tree and its JSDoc, parents first. Each question has a number. Go stops
// at some of them: `panics` has their numbers with commas between them, and the Blood program doesn't ask those.
//
// A node is written as its number in that order. One that isn't in it is written as its kind, range and flags.
//
// Keep this file in sync with blood/oracle/pseudochecker/main.blood.
package main

import (
	"bufio"
	"fmt"
	"hash/fnv"
	"os"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/binder"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/pseudochecker"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/osvfs"
)

type dumper struct {
	file     *ast.SourceFile
	out      []byte
	numbers  map[*ast.Node]int
	nodes    []*ast.Node
	question int
	panics   []string
}

func (d *dumper) int(n int) { d.out = strconv.AppendInt(append(d.out, ' '), int64(n), 10) }

func (d *dumper) bool(b bool) {
	if b {
		d.out = append(d.out, '+')
	} else {
		d.out = append(d.out, '-')
	}
}

func (d *dumper) node(n *ast.Node) {
	if number, ok := d.numbers[n]; ok {
		d.int(number)
		return
	}
	d.out = append(d.out, " ?"...)
	d.int(int(n.Kind))
	d.int(n.Pos())
	d.int(n.End())
	d.int(int(n.Flags & (ast.NodeFlagsReparsed | ast.NodeFlagsJSDoc)))
}

func (d *dumper) types(types []*pseudochecker.PseudoType) {
	d.out = append(d.out, '[')
	for _, t := range types {
		d.pseudoType(t)
	}
	d.out = append(d.out, ']')
}

func (d *dumper) parameter(p *pseudochecker.PseudoParameter) {
	d.bool(p.Rest)
	d.bool(p.Optional)
	d.node(p.Name)
	d.pseudoType(p.Type)
}

func (d *dumper) signature(signature *ast.Node, typeParameters []*ast.TypeParameterDeclaration, parameters []*pseudochecker.PseudoParameter, returnType *pseudochecker.PseudoType) {
	d.node(signature)
	d.out = append(d.out, '<')
	for _, p := range typeParameters {
		d.node(p.AsNode())
	}
	d.out = append(d.out, '(')
	for _, p := range parameters {
		d.parameter(p)
	}
	d.out = append(d.out, ')')
	d.pseudoType(returnType)
}

func (d *dumper) element(e *pseudochecker.PseudoObjectElement) {
	d.node(e.Name)
	d.bool(e.Optional)
	switch e.Kind {
	case pseudochecker.PseudoObjectElementKindMethod:
		m := e.AsPseudoObjectMethod()
		d.out = append(d.out, 'm')
		d.signature(e.Signature(), m.TypeParameters, m.Parameters, m.ReturnType)
	case pseudochecker.PseudoObjectElementKindPropertyAssignment:
		d.out = append(d.out, 'p')
		d.bool(e.AsPseudoPropertyAssignment().Readonly)
		d.pseudoType(e.AsPseudoPropertyAssignment().Type)
	case pseudochecker.PseudoObjectElementKindSetAccessor:
		d.out = append(d.out, 's')
		d.node(e.Signature())
		d.parameter(e.AsPseudoSetAccessor().Parameter)
	case pseudochecker.PseudoObjectElementKindGetAccessor:
		d.out = append(d.out, 'g')
		d.node(e.Signature())
		d.pseudoType(e.AsPseudoGetAccessor().Type)
	}
}

func (d *dumper) pseudoType(t *pseudochecker.PseudoType) {
	d.int(int(t.Kind))
	switch t.Kind {
	case pseudochecker.PseudoTypeKindDirect:
		d.node(t.AsPseudoTypeDirect().TypeNode)
	case pseudochecker.PseudoTypeKindInferred:
		inferred := t.AsPseudoTypeInferred()
		d.node(inferred.Expression)
		d.bool(inferred.IsSignatureReturn)
		for _, n := range inferred.ErrorNodes {
			d.node(n)
		}
	case pseudochecker.PseudoTypeKindNoResult:
		d.node(t.AsPseudoTypeNoResult().Declaration)
	case pseudochecker.PseudoTypeKindMaybeConstLocation:
		m := t.AsPseudoTypeMaybeConstLocation()
		d.node(m.Node)
		d.pseudoType(m.ConstType)
		d.pseudoType(m.RegularType)
	case pseudochecker.PseudoTypeKindUnion:
		d.types(t.AsPseudoTypeUnion().Types)
	case pseudochecker.PseudoTypeKindSingleCallSignature:
		s := t.AsPseudoTypeSingleCallSignature()
		d.signature(s.Signature, s.TypeParameters, s.Parameters, s.ReturnType)
	case pseudochecker.PseudoTypeKindTuple:
		d.types(t.AsPseudoTypeTuple().Elements)
	case pseudochecker.PseudoTypeKindObjectLiteral:
		d.out = append(d.out, '{')
		for _, e := range t.AsPseudoTypeObjectLiteral().Elements {
			d.element(e)
		}
		d.out = append(d.out, '}')
	case pseudochecker.PseudoTypeKindStringLiteral, pseudochecker.PseudoTypeKindNumericLiteral, pseudochecker.PseudoTypeKindBigIntLiteral:
		d.node(t.AsPseudoTypeLiteral().Node)
	}
}

// Asks for a type and writes down that Go stops, if it does.
func (d *dumper) ask(name byte, question func() *pseudochecker.PseudoType) {
	d.question++
	start := len(d.out)
	d.out = append(d.out, ' ', name)
	defer func() {
		if r := recover(); r != nil {
			d.panics = append(d.panics, strconv.Itoa(d.question))
			d.out = append(d.out[:start], " stops"...)
		}
	}()
	t := question()
	d.bool(pseudochecker.CouldAlreadyReferToUndefinedType(t))
	d.pseudoType(t)
}

func (d *dumper) aboutNode(ch *pseudochecker.PseudoChecker, n *ast.Node) {
	d.ask('e', func() *pseudochecker.PseudoType { return ch.GetTypeOfExpression(n) })
	switch n.Kind {
	case ast.KindGetAccessor, ast.KindSetAccessor:
		d.ask('a', func() *pseudochecker.PseudoType { return ch.GetTypeOfAccessor(n) })
		d.ask('r', func() *pseudochecker.PseudoType { return ch.GetReturnTypeOfSignature(n) })
	case ast.KindMethodDeclaration, ast.KindFunctionDeclaration, ast.KindConstructor, ast.KindMethodSignature, ast.KindCallSignature,
		ast.KindConstructSignature, ast.KindIndexSignature, ast.KindFunctionType, ast.KindConstructorType, ast.KindFunctionExpression,
		ast.KindArrowFunction, ast.KindJSDocSignature:
		d.ask('r', func() *pseudochecker.PseudoType { return ch.GetReturnTypeOfSignature(n) })
	case ast.KindParameter, ast.KindVariableDeclaration, ast.KindPropertySignature, ast.KindPropertyDeclaration, ast.KindJSDocPropertyTag,
		ast.KindBindingElement, ast.KindExportAssignment, ast.KindPropertyAccessExpression, ast.KindElementAccessExpression, ast.KindBinaryExpression,
		ast.KindPropertyAssignment, ast.KindShorthandPropertyAssignment, ast.KindCallExpression:
		d.ask('d', func() *pseudochecker.PseudoType { return ch.GetTypeOfDeclaration(n) })
	}
}

// All nodes that are in the tree and its JSDoc, parents first.
func (d *dumper) all() {
	d.nodes = []*ast.Node{d.file.AsNode()}
	for i := 0; i < len(d.nodes); i++ {
		d.numbers[d.nodes[i]] = i
		ast.ForEachChildAndJSDoc(d.nodes[i], d.file, func(c *ast.Node) bool {
			d.nodes = append(d.nodes, c)
			return false
		})
	}
}

func dump(path string, flags string) *dumper {
	name := tspath.RootedFilePath(tspath.RootedPathFromAbsolute(path))
	text, ok := osvfs.FS().ReadFile(name)
	if !ok {
		panic("cannot read " + path)
	}
	indicator := ast.ExternalModuleIndicatorOptions{JSX: strings.Contains(flags, "j"), Force: strings.Contains(flags, "f")}
	opts := ast.SourceFileParseOptions{FileName: name, PathKey: tspath.PathKey(path), ExternalModuleIndicatorOptions: indicator}
	file := parser.ParseSourceFile(opts, text, core.EnsureScriptKindFromFileName(name))
	binder.BindSourceFile(file)
	d := &dumper{file: file, numbers: map[*ast.Node]int{}}
	d.all()
	strict := pseudochecker.NewPseudoChecker(true /*strictNullChecks*/, false /*exactOptionalPropertyTypes*/)
	loose := pseudochecker.NewPseudoChecker(false /*strictNullChecks*/, false /*exactOptionalPropertyTypes*/)
	for i, n := range d.nodes {
		d.out = strconv.AppendInt(d.out, int64(i), 10)
		d.int(int(n.Kind))
		if i > 0 {
			d.bool(pseudochecker.IsInConstContext(n))
		}
		d.aboutNode(strict, n)
		d.aboutNode(loose, n)
		d.out = append(d.out, '\n')
	}
	return d
}

func main() {
	if os.Args[1] == "print" {
		flags := "-"
		if len(os.Args) > 3 {
			flags = os.Args[3]
		}
		os.Stdout.Write(dump(os.Args[2], flags).out)
		return
	}
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 1<<20), 1<<20)
	w := bufio.NewWriter(os.Stdout)
	defer w.Flush()
	for in.Scan() {
		path, flags, _ := strings.Cut(in.Text(), "\t")
		d := dump(path, flags)
		h := fnv.New64a()
		h.Write(d.out)
		fmt.Fprintf(w, "%016x\t%s\t%s\n", h.Sum64(), strings.Join(d.panics, ","), path)
	}
}
