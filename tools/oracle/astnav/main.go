// tsrs-oracle-astnav: what the pinned Go `astnav` answers for a file, for the Blood port to match.
//
//	tsrs-oracle-astnav print FILE [FLAGS]   print all answers for FILE
//	tsrs-oracle-astnav hash < list          print "hash<TAB>panics<TAB>path" for every "path[\tFLAGS]" line of stdin
//	tsrs-oracle-astnav bench ROUNDS < list  time the searches of `bench`
//
// FLAGS and the lists are those of the AST oracle (tools/oracle/ast/main.go). With the flag `n` some nodes lose their start, their end or
// both, as nodes that a transformer makes have none.
//
// Each question has a number. Go stops at some of them: `panics` has their numbers with commas between them, and the Blood program doesn't
// ask those. The searches for a position are asked at each byte of a file, or at POSITIONS places spread over a larger one. Then come
// the questions about nodes: all, or NODES of them, and the tokens that the searches made.
//
// A node is written as its number, in the order of first use, so that a different node with the same range is seen. At its first use
// its kind, range, flags, parent and text follow.
//
// Keep this file in sync with blood/oracle/astnav/main.blood.
package main

import (
	"bufio"
	"fmt"
	"hash/fnv"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/astnav"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/osvfs"
)

const (
	POSITIONS = 6000
	NODES     = 6000
	NAMES     = 30
)

// The tokens and nodes that Go's callers look for, and some that come right after a node of the same kind.
var kinds = []ast.Kind{
	ast.KindOpenParenToken, ast.KindCloseParenToken, ast.KindOpenBraceToken, ast.KindCloseBraceToken, ast.KindOpenBracketToken, ast.KindCloseBracketToken,
	ast.KindCommaToken, ast.KindSemicolonToken, ast.KindColonToken, ast.KindQuestionToken, ast.KindDotToken, ast.KindQuestionDotToken, ast.KindEqualsToken,
	ast.KindEqualsGreaterThanToken, ast.KindLessThanToken, ast.KindGreaterThanToken, ast.KindSlashToken, ast.KindAsteriskToken, ast.KindDotDotDotToken,
	ast.KindAtToken, ast.KindElseKeyword, ast.KindCatchKeyword, ast.KindFinallyKeyword, ast.KindWhileKeyword, ast.KindFunctionKeyword, ast.KindClassKeyword,
	ast.KindConstructorKeyword, ast.KindImportKeyword, ast.KindExportKeyword, ast.KindDefaultKeyword, ast.KindFromKeyword, ast.KindTypeKeyword,
	ast.KindAsKeyword, ast.KindInKeyword, ast.KindOfKeyword, ast.KindReturnKeyword, ast.KindNewKeyword, ast.KindConstKeyword, ast.KindIdentifier,
	ast.KindBlock, ast.KindStringLiteral, ast.KindEndOfFile,
}

type dumper struct {
	file     *ast.SourceFile
	out      []byte
	numbers  map[*ast.Node]int
	nodes    []*ast.Node // in order of first use
	question int
	panics   []string

	hasLostPositions bool
}

// Takes the start, the end or both from about one node in 14. Nodes with JSDoc keep theirs, since the parser of JSDoc needs them.
func (d *dumper) losePositions() {
	nodes := []*ast.Node{d.file.AsNode()}
	for i := 0; i < len(nodes); i++ {
		nodes[i].ForEachChild(func(c *ast.Node) bool {
			nodes = append(nodes, c)
			return false
		})
		n := nodes[i]
		if i == 0 || n.Flags&ast.NodeFlagsHasJSDoc != 0 {
			continue
		}
		switch (i*7919 + len(d.file.Text())) % 41 {
		case 0:
			n.Loc = core.NewTextRange(-1, n.End())
		case 1:
			n.Loc = core.NewTextRange(n.Pos(), -1)
		case 2:
			n.Loc = core.NewTextRange(-1, -1)
		}
	}
}

func (d *dumper) int(n int) { d.out = strconv.AppendInt(append(d.out, ' '), int64(n), 10) }

func (d *dumper) node(n *ast.Node) {
	if n == nil {
		d.out = append(d.out, " -"...)
		return
	}
	number, ok := d.numbers[n]
	if !ok {
		number = len(d.nodes)
		d.numbers[n] = number
		d.nodes = append(d.nodes, n)
	}
	d.int(number)
	if ok {
		return
	}
	d.out = append(d.out, '=')
	d.int(int(n.Kind))
	d.int(n.Pos())
	d.int(n.End())
	d.int(int(n.Flags & (ast.NodeFlagsReparsed | ast.NodeFlagsJSDoc | ast.NodeFlagsHasJSDoc)))
	switch n.Kind {
	case ast.KindStringLiteral, ast.KindNumericLiteral, ast.KindBigIntLiteral, ast.KindRegularExpressionLiteral, ast.KindNoSubstitutionTemplateLiteral,
		ast.KindTemplateHead, ast.KindTemplateMiddle, ast.KindTemplateTail, ast.KindIdentifier, ast.KindPrivateIdentifier:
		d.out = append(append(d.out, ' '), n.Text()...)
	case ast.KindJsxText:
		d.out = append(append(d.out, ' '), n.AsJsxText().Text...)
	}
	if n.Parent != nil {
		d.out = append(d.out, " in"...)
		d.node(n.Parent)
	}
}

// Asks a question and writes down that Go stops, if it does.
func (d *dumper) ask(name byte, question func()) {
	d.question++
	start := len(d.out)
	d.out = append(d.out, name)
	defer func() {
		if r := recover(); r != nil {
			d.panics = append(d.panics, strconv.Itoa(d.question))
			d.out = append(d.out[:start], "stops\n"...)
		}
	}()
	question()
	d.out = append(d.out, '\n')
}

func (d *dumper) positions() {
	length := len(d.file.Text())
	step := length/POSITIONS + 1
	if d.hasLostPositions {
		d.position(-1)
	}
	for p := 0; p <= length+1; p += step {
		d.position(p)
	}
}

func (d *dumper) position(p int) {
	d.ask('n', func() { d.node(astnav.GetTouchingPropertyName(d.file, p)) })
	d.ask('t', func() { d.node(astnav.GetTouchingToken(d.file, p)) })
	d.ask('a', func() { d.node(astnav.GetTokenAtPosition(d.file, p)) })
	d.ask('p', func() { d.node(astnav.FindPrecedingToken(d.file, p)) })
	d.ask('x', func() { d.node(astnav.FindPrecedingTokenEx(d.file, p, nil, true /*excludeJSDoc*/)) })
}

func (d *dumper) children(n *ast.Node) {
	astnav.VisitEachChildAndJSDoc(n, d.file, func(c *ast.Node, _ *ast.NodeVisitor) *ast.Node {
		if c != nil {
			d.node(c)
		}
		return c
	}, func(list *ast.NodeList, _ *ast.NodeVisitor) *ast.NodeList {
		if list != nil {
			d.out = append(d.out, " ["...)
			d.int(list.Pos())
			d.int(list.End())
			d.int(len(list.Nodes))
		}
		return list
	})
}

func (d *dumper) aboutNode(i int, n *ast.Node) {
	file := d.file.AsNode()
	d.ask('s', func() {
		d.node(n)
		d.int(astnav.GetStartOfNode(n, d.file, false /*includeJSDoc*/))
		d.int(astnav.GetStartOfNode(n, d.file, true /*includeJSDoc*/))
	})
	d.ask('v', func() { d.children(n) })
	for j := range 4 {
		d.ask('k', func() { d.node(astnav.FindChildOfKind(n, kinds[(i*4+j)%len(kinds)], d.file)) })
	}
	d.ask('e', func() { d.node(astnav.FindPrecedingTokenEx(d.file, n.End(), n, i%2 == 0)) })
	d.ask('m', func() { d.node(astnav.FindPrecedingTokenEx(d.file, n.Pos()+i*7919%(n.End()-n.Pos()+1), n, i%4 < 2)) })
	if ast.IsTokenKind(n.Kind) {
		d.ask('f', func() { d.node(astnav.FindNextToken(n, n.Parent, d.file)) })
		d.ask('g', func() { d.node(astnav.FindNextToken(n, file, d.file)) })
	}
}

// All nodes that are in the tree and its JSDoc, parents first.
func (d *dumper) all() []*ast.Node {
	nodes := []*ast.Node{d.file.AsNode()}
	for i := 0; i < len(nodes); i++ {
		ast.ForEachChildAndJSDoc(nodes[i], d.file, func(c *ast.Node) bool {
			nodes = append(nodes, c)
			return false
		})
	}
	return nodes
}

func (d *dumper) references(nodes []*ast.Node) {
	seen := map[string]bool{}
	for _, n := range nodes {
		if !ast.IsIdentifier(n) || seen[n.Text()] || len(seen) == NAMES {
			continue
		}
		seen[n.Text()] = true
		name := n.Text()
		if len(seen)%5 == 0 {
			name = name[:len(name)/2]
		}
		container := n.Parent.Parent
		d.ask('r', func() {
			for _, p := range astnav.GetPossibleSymbolReferencePositions(d.file, name, nil) {
				d.int(p)
			}
		})
		d.ask('c', func() {
			for _, p := range astnav.GetPossibleSymbolReferencePositions(d.file, name, container) {
				d.int(p)
			}
		})
		d.ask('o', func() {
			for _, r := range astnav.GetPossibleSymbolReferenceNodes(d.file, name, container) {
				d.node(r)
			}
		})
	}
}

func parseFlags(flags string) ast.ExternalModuleIndicatorOptions {
	return ast.ExternalModuleIndicatorOptions{JSX: strings.Contains(flags, "j"), Force: strings.Contains(flags, "f")}
}

func parse(path string, flags string) *ast.SourceFile {
	name := tspath.RootedFilePath(tspath.RootedPathFromAbsolute(path))
	text, ok := osvfs.FS().ReadFile(name)
	if !ok {
		panic("cannot read " + path)
	}
	opts := ast.SourceFileParseOptions{FileName: name, PathKey: tspath.PathKey(path), ExternalModuleIndicatorOptions: parseFlags(flags)}
	return parser.ParseSourceFile(opts, text, core.EnsureScriptKindFromFileName(name))
}

func dump(path string, flags string) *dumper {
	d := &dumper{file: parse(path, flags), numbers: map[*ast.Node]int{}, hasLostPositions: strings.Contains(flags, "n")}
	if d.hasLostPositions {
		d.losePositions()
	}
	d.positions()
	made := d.nodes
	nodes := d.all()
	step := len(nodes)/NODES + 1
	for i := 0; i < len(nodes); i += step {
		d.aboutNode(i/step, nodes[i])
	}
	step = len(made)/NODES + 1
	for i := 0; i < len(made); i += step {
		if n := made[i]; ast.IsTokenKind(n.Kind) {
			d.ask('f', func() { d.node(astnav.FindNextToken(n, n.Parent, d.file)) })
			d.ask('g', func() { d.node(astnav.FindNextToken(n, d.file.AsNode(), d.file)) })
		}
	}
	d.references(nodes)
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
	var files []*ast.SourceFile
	for in.Scan() {
		path, flags, _ := strings.Cut(in.Text(), "\t")
		if os.Args[1] == "bench" {
			files = append(files, parse(path, flags))
			continue
		}
		d := dump(path, flags)
		h := fnv.New64a()
		h.Write(d.out)
		fmt.Fprintf(w, "%016x\t%s\t%s\n", h.Sum64(), strings.Join(d.panics, ","), path)
	}
	if os.Args[1] == "bench" {
		rounds, _ := strconv.Atoi(os.Args[2])
		for range rounds {
			start := time.Now()
			count := 0
			for _, file := range files {
				for p := 0; p <= len(file.Text()); p += 7 {
					count += astnav.GetTokenAtPosition(file, p).End()
				}
			}
			fmt.Fprintln(w, count, time.Since(start))
		}
	}
}
