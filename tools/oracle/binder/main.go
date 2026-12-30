// tsrs-oracle-binder: what the pinned Go binder makes of a file, for the Rust and the Blood binder to match.
//
//	tsrs-oracle-binder dump FILE [FLAGS]   print the binder dump of FILE
//	tsrs-oracle-binder hash < list         print "hash path" for every "path[\tFLAGS]" line of stdin
//
// FLAGS and the lists are those of the AST oracle (tools/oracle/ast/main.go), whose driver also splits the test files into units.
//
// The dump has a line per node in ForEachChild order: kind, position, end, flags and what the binder keeps in the node. Symbols
// and flow nodes are numbered in the order the dump first refers to them, and each has a line of its own after the nodes. Tables are
// in insertion order. Then come the bind diagnostics, the global exports, the symbol count and the pattern ambient modules.
//
// The JSDoc comments of a node follow its line, with a line per node of them. The Blood binder oracle parses them as a checker does, into
// a tree of its own.
//
// The line of an identifier also has what the name resolver finds from there for each of three meanings, with every call of the
// hooks that `names` sets, and what the reference resolver answers without hooks. A node with a symbol has the answer for a member. All of it
// stays in one file, so the branches for a symbol of another file are not reached.
//
// The names of private identifiers and of pattern modules hold an id that differs between the binders. The dump has the number of the id
// among those in the dump. The prefix byte of internal names is printed as "@@" (Go and Blood use 0xFE, Rust 0x7F).
//
// Keep this file in sync with crates/tsrs_binder/examples/binder_oracle.rs and blood/src/binder_oracle/main.blood.
package main

import (
	"bufio"
	"fmt"
	"hash/fnv"
	"os"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/binder"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/osvfs"
)

type dumper struct {
	file    *ast.SourceFile
	sb      strings.Builder
	flows   []*ast.FlowNode
	flowIds map[*ast.FlowNode]int
	symbols []*ast.Symbol
	symIds  map[*ast.Symbol]int
	nameIds map[string]int

	names      *binder.NameResolver
	references binder.ReferenceResolver
}

// The options that make the resolver ask the most questions.
var options = &core.CompilerOptions{Target: core.ScriptTargetES2015, IsolatedModules: core.TSTrue}

func newDumper(file *ast.SourceFile) *dumper {
	d := &dumper{file: file, flowIds: map[*ast.FlowNode]int{}, symIds: map[*ast.Symbol]int{}, nameIds: map[string]int{}}
	require := ast.NewSymbol()
	require.SetName("require")
	require.SetFlags(ast.SymbolFlagsProperty)
	d.names = &binder.NameResolver{
		CompilerOptions: options,
		RequireSymbol:   require,
		Error: func(location *ast.Node, message *diagnostics.Message, args ...any) *ast.Diagnostic {
			fmt.Fprintf(&d.sb, " E%d", message.Code())
			for _, arg := range args {
				d.sb.WriteByte(',')
				d.escape(arg.(string))
			}
			return nil
		},
		SymbolReferenced: func(symbol *ast.Symbol, meaning ast.SymbolFlags) {
			d.sb.WriteString(" U")
			d.symbolRef(symbol)
		},
		OnPropertyWithInvalidInitializer: func(location *ast.Node, name string, declaration *ast.Node, result *ast.Symbol) bool {
			d.sb.WriteString(" I")
			d.nodeRef(declaration)
			return result == nil
		},
		OnFailedToResolveSymbol: func(location *ast.Node, name string, meaning ast.SymbolFlags, nameNotFoundMessage *diagnostics.Message) {
			d.sb.WriteString(" F")
		},
		OnSuccessfullyResolvedSymbol: func(location *ast.Node, result *ast.Symbol, meaning ast.SymbolFlags, lastLocation *ast.Node, associatedDeclaration *ast.Node, withinDeferredContext bool) {
			d.sb.WriteString(" O")
			d.nodeRef(lastLocation)
			d.sb.WriteByte(',')
			d.nodeRef(associatedDeclaration)
			if withinDeferredContext {
				d.sb.WriteString(",D")
			}
		},
	}
	if ast.IsGlobalSourceFile(file.AsNode()) {
		d.names.Globals = file.AsNode().Locals()
	}
	d.references = binder.NewReferenceResolver(options, binder.ReferenceResolverHooks{})
	return d
}

func (d *dumper) resolve(n *ast.Node) {
	for _, meaning := range []ast.SymbolFlags{ast.SymbolFlagsValue | ast.SymbolFlagsExportValue | ast.SymbolFlagsAlias, ast.SymbolFlagsType, ast.SymbolFlagsNamespace} {
		result := d.names.Resolve(n, n.Text(), meaning, diagnostics.Cannot_find_name_0, true /*isUse*/, false /*excludeGlobals*/)
		d.sb.WriteString(" ?")
		d.symbolRef(result)
	}
	d.sb.WriteString(" c=")
	d.nodeRef(d.references.GetReferencedExportContainer(n, false /*prefixLocals*/))
	d.sb.WriteByte(',')
	d.nodeRef(d.references.GetReferencedExportContainer(n, true /*prefixLocals*/))
	d.sb.WriteString(" i=")
	d.nodeRef(d.references.GetReferencedImportDeclaration(n))
	d.sb.WriteString(" v=")
	d.nodeRef(d.references.GetReferencedValueDeclaration(n))
	for _, declaration := range d.references.GetReferencedValueDeclarations(n) {
		d.sb.WriteByte(',')
		d.nodeRef(declaration)
	}
}

func (d *dumper) escape(s string) {
	for i := 0; i < len(s); i++ {
		b := s[i]
		if b >= 0x20 && b < 0x7f && b != '\\' && b != ' ' {
			d.sb.WriteByte(b)
		} else {
			fmt.Fprintf(&d.sb, "\\x%02x", b)
		}
	}
}

// nameId prints the number of an id. A pattern module and a private name may have the same id, so the callers put the kind before it.
func (d *dumper) nameId(id string) {
	n, ok := d.nameIds[id]
	if !ok {
		n = len(d.nameIds) + 1
		d.nameIds[id] = n
	}
	fmt.Fprintf(&d.sb, "%d", n)
}

func (d *dumper) name(s string) {
	rest, internal := strings.CutPrefix(s, ast.InternalSymbolNamePrefix)
	if !internal {
		d.escape(s)
		return
	}
	d.sb.WriteString("@@")
	if strings.HasPrefix(rest, "#") {
		id, name, _ := strings.Cut(rest[1:], "@")
		d.sb.WriteString("#")
		d.nameId("#" + id)
		d.sb.WriteString("@")
		d.escape(name)
		return
	}
	if i := strings.LastIndex(rest, "\"pattern@"); strings.HasPrefix(rest, "\"") && i >= 0 {
		i += len("\"pattern@")
		d.escape(rest[:i])
		d.nameId("p" + rest[i:])
		return
	}
	d.escape(rest)
}

func (d *dumper) flowRef(f *ast.FlowNode) {
	if f == nil {
		d.sb.WriteString("-")
		return
	}
	id, ok := d.flowIds[f]
	if !ok {
		d.flows = append(d.flows, f)
		id = len(d.flows)
		d.flowIds[f] = id
	}
	fmt.Fprintf(&d.sb, "#%d", id)
}

func (d *dumper) flowList(l *ast.FlowList) {
	d.sb.WriteString("[")
	for first := true; l != nil; l = l.Next {
		if !first {
			d.sb.WriteString(",")
		}
		first = false
		d.flowRef(l.Flow)
	}
	d.sb.WriteString("]")
}

func (d *dumper) symbolRef(s *ast.Symbol) {
	if s == nil {
		d.sb.WriteString("-")
		return
	}
	id, ok := d.symIds[s]
	if !ok {
		d.symbols = append(d.symbols, s)
		id = len(d.symbols)
		d.symIds[s] = id
	}
	fmt.Fprintf(&d.sb, "$%d", id)
}

func (d *dumper) nodeRef(n *ast.Node) {
	if n == nil {
		d.sb.WriteString("-")
		return
	}
	fmt.Fprintf(&d.sb, "%d@%d:%d", int(n.Kind), n.Pos(), n.End())
}

func (d *dumper) table(tag string, t ast.SymbolTable) {
	if t == nil {
		return
	}
	d.sb.WriteString(" " + tag + "{")
	first := true
	for name := range t.Keys() {
		if !first {
			d.sb.WriteByte(' ')
		}
		first = false
		d.name(name)
		d.sb.WriteByte(':')
		d.symbolRef(t.Get(name))
	}
	d.sb.WriteString("}")
}

func (d *dumper) flowField(tag string, f *ast.FlowNode) {
	if f != nil {
		d.sb.WriteString(tag)
		d.flowRef(f)
	}
}

func (d *dumper) visit(n *ast.Node) bool {
	fmt.Fprintf(&d.sb, "N %d %d %d %x", int(n.Kind), n.Pos(), n.End(), uint32(n.Flags))
	if data := n.DeclarationData(); data != nil && data.Symbol != nil {
		d.sb.WriteString(" S=")
		d.symbolRef(data.Symbol)
		d.sb.WriteString(" m=")
		d.nodeRef(d.references.GetReferencedMemberValueDeclaration(n))
	}
	if data := n.ExportableData(); data != nil && data.LocalSymbol != nil {
		d.sb.WriteString(" LS=")
		d.symbolRef(data.LocalSymbol)
	}
	if data := n.LocalsContainerData(); data != nil {
		d.table("L", data.Locals)
		if data.NextContainer != nil {
			d.sb.WriteString(" next=")
			d.nodeRef(data.NextContainer)
		}
	}
	if data := n.FlowNodeData(); data != nil {
		d.flowField(" f=", data.FlowNode)
	}
	if data := n.BodyData(); data != nil {
		d.flowField(" e=", data.EndFlowNode)
	}
	switch n.Kind {
	case ast.KindConstructor:
		d.flowField(" r=", n.AsConstructorDeclaration().ReturnFlowNode)
	case ast.KindFunctionDeclaration:
		d.flowField(" r=", n.AsFunctionDeclaration().ReturnFlowNode)
	case ast.KindFunctionExpression:
		d.flowField(" r=", n.AsFunctionExpression().ReturnFlowNode)
	case ast.KindClassStaticBlockDeclaration:
		d.flowField(" r=", n.AsClassStaticBlockDeclaration().ReturnFlowNode)
	case ast.KindCaseClause, ast.KindDefaultClause:
		d.flowField(" t=", n.CaseOrDefaultClauseData().FallthroughFlowNode)
	}
	if n.Kind == ast.KindIdentifier {
		d.resolve(n)
	}
	d.sb.WriteByte('\n')
	for _, comment := range n.JSDoc(d.file) {
		d.jsdoc(comment)
	}
	return n.ForEachChild(d.visit)
}

func (d *dumper) jsdoc(n *ast.Node) bool {
	fmt.Fprintf(&d.sb, "J %d %d %d %x ", int(n.Kind), n.Pos(), n.End(), uint32(n.Flags))
	if n.Kind == ast.KindIdentifier {
		d.escape(n.Text())
	}
	d.sb.WriteByte('\n')
	return n.ForEachChild(d.jsdoc)
}

func (d *dumper) symbol(id int, s *ast.Symbol) {
	fmt.Fprintf(&d.sb, "S $%d ", id)
	d.name(s.Name())
	fmt.Fprintf(&d.sb, " %x d=[", uint32(s.Flags()))
	for i, declaration := range s.Declarations() {
		if i > 0 {
			d.sb.WriteByte(',')
		}
		d.nodeRef(declaration)
	}
	d.sb.WriteString("] v=")
	d.nodeRef(s.ValueDeclaration())
	d.sb.WriteString(" p=")
	d.symbolRef(s.Parent())
	d.sb.WriteString(" x=")
	d.symbolRef(s.ExportSymbol())
	d.table("X", s.Exports())
	d.table("M", s.Members())
	d.sb.WriteByte('\n')
}

func (d *dumper) flowNode(id int, f *ast.FlowNode) {
	fmt.Fprintf(&d.sb, "F #%d %x ", id, uint32(f.Flags))
	switch {
	case f.Flags&ast.FlowFlagsSwitchClause != 0:
		data := f.Node.AsFlowSwitchClauseData()
		d.sb.WriteString("SW(")
		d.nodeRef(data.SwitchStatement)
		fmt.Fprintf(&d.sb, ",%d,%d)", data.ClauseStart, data.ClauseEnd)
	case f.Flags&ast.FlowFlagsReduceLabel != 0:
		data := f.Node.AsFlowReduceLabelData()
		d.sb.WriteString("RL(")
		d.flowRef(data.Target)
		d.sb.WriteByte(',')
		d.flowList(data.Antecedents)
		d.sb.WriteByte(')')
	default:
		d.nodeRef(f.Node)
	}
	d.sb.WriteByte(' ')
	d.flowRef(f.Antecedent)
	d.sb.WriteByte(' ')
	d.flowList(f.Antecedents)
	d.sb.WriteByte('\n')
}

func (d *dumper) diagnostic(tag string, diag *ast.Diagnostic) {
	fmt.Fprintf(&d.sb, "%s %d %d %d ", tag, diag.Code(), diag.Pos(), diag.Len())
	d.escape(diag.String())
	d.sb.WriteByte('\n')
}

func parseFlags(flags string) ast.ExternalModuleIndicatorOptions {
	return ast.ExternalModuleIndicatorOptions{JSX: strings.Contains(flags, "j"), Force: strings.Contains(flags, "f")}
}

func dump(path string, flags string) (string, error) {
	name := tspath.RootedFilePath(tspath.RootedPathFromAbsolute(path))
	text, ok := osvfs.FS().ReadFile(name)
	if !ok {
		return "", fmt.Errorf("cannot read %s", path)
	}
	opts := ast.SourceFileParseOptions{FileName: name, PathKey: tspath.PathKey(path), ExternalModuleIndicatorOptions: parseFlags(flags)}
	file := parser.ParseSourceFile(opts, text, core.EnsureScriptKindFromFileName(name))
	binder.BindSourceFile(file)
	d := newDumper(file)
	d.visit(file.AsNode())
	d.table("G", file.GlobalExports)
	d.sb.WriteByte('\n')
	for _, p := range file.PatternAmbientModules {
		d.sb.WriteString("P ")
		d.escape(p.Pattern.Text)
		fmt.Fprintf(&d.sb, " %d ", p.Pattern.StarIndex)
		d.symbolRef(p.Symbol)
		d.sb.WriteByte('\n')
	}
	for i := 0; i < len(d.symbols); i++ {
		d.symbol(i+1, d.symbols[i])
	}
	for i := 0; i < len(d.flows); i++ {
		d.flowNode(i+1, d.flows[i])
	}
	for _, diag := range file.BindDiagnostics() {
		d.diagnostic("B", diag)
		for _, related := range diag.RelatedInformation() {
			d.diagnostic("R", related)
		}
	}
	fmt.Fprintf(&d.sb, "C %d\n", file.SymbolCount)
	return d.sb.String(), nil
}

func main() {
	flags := "-"
	switch os.Args[1] {
	case "dump":
		if len(os.Args) > 3 {
			flags = os.Args[3]
		}
		out, err := dump(os.Args[2], flags)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		os.Stdout.WriteString(out)
	case "hash":
		in := bufio.NewScanner(os.Stdin)
		in.Buffer(make([]byte, 1<<20), 1<<20)
		w := bufio.NewWriter(os.Stdout)
		defer w.Flush()
		for in.Scan() {
			path, flags, _ := strings.Cut(in.Text(), "\t")
			out, err := dump(path, flags)
			if err != nil {
				fmt.Fprintln(os.Stderr, err)
				continue
			}
			h := fnv.New64a()
			h.Write([]byte(out))
			fmt.Fprintf(w, "%016x %s\n", h.Sum64(), path)
		}
	}
}
