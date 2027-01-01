// This file is added to Go's checker package when the comparison is built (see blood.mjs), since the questions need functions that
// aren't exported. It asks a checker about the symbols, types and type nodes of a program and writes the answers as lines.
package checker

import (
	"fmt"
	"regexp"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// OracleStop is what a function that the Blood version doesn't have yet panics with.
type OracleStop struct{ Name string }

// OracleHits counts the calls of each function, in a build that counts.
var OracleHits [8192]uint32

var oracleIds = regexp.MustCompile(`^(#)\d+@|@\d+$`)

// The limits keep one program from walking the whole library. Blood has the same ones.
const (
	oracleDepth      = 3
	oracleTypes      = 400
	oracleProperties = 24
	oracleSignatures = 6
	oraclePairs      = 60
)

type oracle struct {
	c       *Checker
	skip    map[string]string // the questions that stop, with the function that they need
	fresh   map[string]string // the ones found in this pass
	lines   []string
	types   map[*Type]int
	queue   []oracleType
	symbols map[*ast.Symbol]int
	asked   map[*ast.Symbol]bool
	path    string
	depth   int
	crashed string
	hit     func(key string)
}

type oracleType struct {
	t     *Type
	path  string
	depth int
}

// OracleResult is what one pass over a program gives.
type OracleResult struct {
	Lines   []string
	Fresh   map[string]string // questions that stopped and weren't in `skip`
	Crashed string            // a panic of Go itself, after which the pass ended
}

// OracleCounts adds to each answer how many types, signatures and instantiations there are then.
var OracleCounts bool

// OracleRun asks a fresh checker. The order is "source", "backwards" (the files) or "types" (type nodes before symbols).
func OracleRun(p Program, files []*ast.SourceFile, order string, skip map[string]string, hit func(key string)) OracleResult {
	o := &oracle{skip: skip, fresh: map[string]string{}, types: map[*Type]int{}, symbols: map[*ast.Symbol]int{}, asked: map[*ast.Symbol]bool{}, hit: hit}
	for _, file := range files {
		oracleNumber(file.AsNode())
	}
	if !o.ask("new", func() string {
		o.c, _ = NewChecker(p, nil)
		return fmt.Sprint(o.c.TypeCount, " ", o.c.SymbolCount, " ", o.c.SignatureCount)
	}) {
		return OracleResult{o.lines, o.fresh, o.crashed}
	}
	o.ask("globals", o.globals)
	files = slices.Clone(files)
	if order == "backwards" {
		slices.Reverse(files)
	}
	for i, file := range files {
		if order == "types" {
			o.file(i, file, true, false)
			o.file(i, file, false, true)
		} else {
			o.file(i, file, true, true)
		}
	}
	for i := 0; i < len(o.queue) && i < oracleTypes && o.crashed == ""; i++ {
		o.describe(o.queue[i])
	}
	if o.crashed == "" {
		o.diagnostics()
	}
	return OracleResult{o.lines, o.fresh, o.crashed}
}

// oracleNumber gives the symbols of a file their numbers. Go numbers a symbol when its number is first needed, and the numbers are the
// last resort in the order of types. In Blood the symbols of a file come before the copies that a checker makes, in the order of the binder.
func oracleNumber(node *ast.Node) {
	if symbol := node.LocalSymbol(); symbol != nil {
		ast.GetSymbolId(symbol)
	}
	if symbol := node.Symbol(); symbol != nil {
		ast.GetSymbolId(symbol)
	}
	node.ForEachChild(func(child *ast.Node) bool {
		oracleNumber(child)
		return false
	})
}

// ask writes the answer of one question. It says whether there was one.
func (o *oracle) ask(key string, question func() string) (ok bool) {
	if o.crashed != "" {
		return false
	}
	if _, found := o.skip[key]; found {
		o.lines = append(o.lines, "-")
		return false
	}
	defer func() {
		if err := recover(); err != nil {
			if stop, isStop := err.(OracleStop); isStop {
				o.fresh[key] = stop.Name
				o.lines = append(o.lines, "-")
				if o.c != nil {
					o.reset()
				}
				return
			}
			if len(o.fresh) == 0 {
				o.fresh[key] = "panic: " + strings.ReplaceAll(fmt.Sprint(err), "\n", " ")
				o.crashed = fmt.Sprint(err, "\n", string(debug.Stack()))
			} else {
				o.crashed = "after a stop: " + fmt.Sprint(err, "\n", string(debug.Stack()))
			}
		}
	}()
	o.path = key
	if o.c != nil {
		o.c.instantiationCount = 0
	}
	answer := question()
	if o.hit != nil {
		o.hit(key)
	}
	if OracleCounts && o.c != nil {
		answer += fmt.Sprint("\t", o.c.TypeCount, " ", o.c.SignatureCount, " ", o.c.TotalInstantiationCount)
	}
	o.lines = append(o.lines, key+" "+answer)
	return true
}

// reset drops what a stop left behind, so that this pass can find more questions that stop. Its answers aren't used.
func (o *oracle) reset() {
	c := o.c
	c.typeResolutions = nil
	c.instantiationStack = nil
	c.resolutionStart = 0
	c.inlineLevel = 0
	c.currentNode = nil
}

func (o *oracle) globals() string {
	c := o.c
	return fmt.Sprint(c.globals.Len(), " ", o.ts([]*Type{c.globalArrayType, c.globalObjectType, c.globalFunctionType, c.globalStringType, c.globalRegExpType, c.anyArrayType, c.autoArrayType, c.globalThisType}))
}

// t gives the number of a type. The first time the type is put into the queue of types to describe.
func (o *oracle) t(t *Type) string {
	if t == nil {
		return "nil"
	}
	n, found := o.types[t]
	if !found {
		n = len(o.types)
		o.types[t] = n
		if o.depth < oracleDepth {
			o.queue = append(o.queue, oracleType{t, "t" + o.path, o.depth + 1})
		}
		return "+t" + strconv.Itoa(n)
	}
	return "t" + strconv.Itoa(n)
}

func (o *oracle) ts(list []*Type) string {
	return "[" + strings.Join(core.Map(list, o.t), " ") + "]"
}

// s gives the number of a symbol, and what it is the first time.
func (o *oracle) s(s *ast.Symbol) string {
	if s == nil {
		return "nil"
	}
	if n, found := o.symbols[s]; found {
		return "s" + strconv.Itoa(n)
	}
	n := len(o.symbols)
	o.symbols[s] = n
	return fmt.Sprintf("s%d(%s %d %d %s %s)", n, oracleName(s.Name()), s.Flags(), s.CheckFlags(), o.nodes(s.Declarations()), o.s(s.Parent()))
}

func (o *oracle) ss(list []*ast.Symbol, limit int) string {
	text := strconv.Itoa(len(list)) + "["
	for i, s := range list {
		if i == limit {
			break
		}
		if i > 0 {
			text += " "
		}
		text += o.s(s)
	}
	return text + "]"
}

// oracleName leaves out the ids that Go puts into the names of some symbols. Their numbers are counted across all checkers.
func oracleName(name string) string {
	if !strings.HasPrefix(name, ast.InternalSymbolNamePrefix) {
		return oracleQuote(name)
	}
	name = oracleIds.ReplaceAllString(name[len(ast.InternalSymbolNamePrefix):], "$1@")
	return "internal " + oracleQuote(name)
}

// oracleQuote writes what isn't a printable ASCII character as the numbers of its bytes.
func oracleQuote(text string) string {
	quoted := []byte{'"'}
	for i := range len(text) {
		if b := text[i]; b < ' ' || b > '~' || b == '"' || b == '\\' {
			quoted = fmt.Appendf(quoted, "\\x%02x", b)
		} else {
			quoted = append(quoted, b)
		}
	}
	return string(append(quoted, '"'))
}

func oracleValue(value any) string {
	switch value := value.(type) {
	case nil:
		return "computed"
	case string:
		return oracleQuote(value)
	}
	return ValueToString(value)
}

func (o *oracle) n(node *ast.Node) string {
	if node == nil {
		return "nil"
	}
	file := ast.GetSourceFileOfNode(node)
	if file == nil {
		return fmt.Sprintf("?:%d", node.Kind)
	}
	return fmt.Sprintf("%d:%d:%d:%d", o.c.fileIndexMap[file], node.Pos(), node.End(), node.Kind)
}

func (o *oracle) nodes(list []*ast.Node) string {
	return "[" + strings.Join(core.Map(list, o.n), " ") + "]"
}

func (o *oracle) sig(s *Signature) string {
	if s == nil {
		return "nil"
	}
	return fmt.Sprintf("sig(%d %d %d %s %s %s %s %s)", s.flags, s.minArgumentCount, s.resolvedMinArgumentCount, o.n(s.declaration), o.ts(s.TypeParameters()), o.s(s.ThisParameter()), o.ss(s.parameters, oracleProperties), core.IfElse(s.target != nil, "target", "-"))
}

func (o *oracle) sigs(list []*Signature) string {
	return strconv.Itoa(len(list)) + "[" + strings.Join(core.Map(list[:min(len(list), oracleSignatures)], o.sig), " ") + "]"
}

func (o *oracle) infos(list []*IndexInfo) string {
	return "[" + strings.Join(core.Map(list, func(info *IndexInfo) string {
		return fmt.Sprintf("(%s %s %t %s %d)", o.t(info.keyType), o.t(info.valueType), info.isReadonly, o.n(info.declaration), len(info.components))
	}), " ") + "]"
}

func (o *oracle) file(index int, file *ast.SourceFile, types bool, symbols bool) {
	o.depth = 0
	prefix := "f" + strconv.Itoa(index) + "."
	c := o.c
	if symbols && file.Symbol != nil {
		o.symbol(prefix+"module", file.Symbol)
	}
	count, pairs := 0, 0
	var last *Type
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		if o.crashed != "" {
			return true
		}
		count++
		key := prefix + strconv.Itoa(count)
		if symbols {
			if s := node.Symbol(); s != nil && ast.IsDeclaration(node) {
				o.symbol(key, s)
			}
			if ast.IsFunctionLike(node) {
				o.ask(key+".signature", func() string {
					s := c.getSignatureFromDeclaration(node)
					return o.sig(s)
				})
				o.ask(key+".return", func() string { return o.t(c.getReturnTypeOfSignature(c.getSignatureFromDeclaration(node))) })
				o.ask(key+".predicate", func() string { return o.predicate(c.getTypePredicateOfSignature(c.getSignatureFromDeclaration(node))) })
			}
		}
		if types && ast.IsPartOfTypeNode(node) {
			var t *Type
			o.ask(key+".type", func() string {
				t = c.getTypeFromTypeNode(node)
				return o.n(node) + " " + o.t(t)
			})
			if t != nil && last != nil && t != last && pairs < oraclePairs {
				pairs++
				a, b := last, t
				o.ask(key+".union", func() string { return o.t(c.getUnionType([]*Type{a, b})) })
				o.ask(key+".intersection", func() string { return o.t(c.getIntersectionType([]*Type{a, b})) })
				o.ask(key+".access", func() string {
					return o.t(c.getIndexedAccessTypeOrUndefined(a, b, AccessFlagsNone, nil, nil))
				})
			}
			if t != nil {
				last = t
			}
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
}

func (o *oracle) predicate(p *TypePredicate) string {
	if p == nil {
		return "nil"
	}
	return fmt.Sprintf("%d %d %s %s", p.kind, p.parameterIndex, oracleQuote(p.parameterName), o.t(p.t))
}

func (o *oracle) symbol(key string, symbol *ast.Symbol) {
	c := o.c
	if o.asked[symbol] {
		return
	}
	o.asked[symbol] = true
	o.ask(key+".symbol", func() string { return o.s(symbol) + " " + o.s(c.getMergedSymbol(symbol)) + " " + o.s(c.getExportSymbolOfValueSymbolIfExported(symbol)) })
	symbol = c.getMergedSymbol(symbol)
	flags := symbol.Flags()
	if flags&ast.SymbolFlagsAlias != 0 {
		o.ask(key+".alias", func() string { return o.s(c.resolveAlias(symbol)) })
		o.ask(key+".typeOnly", func() string { return o.n(c.getTypeOnlyAliasDeclaration(symbol)) })
	}
	if flags&ast.SymbolFlagsType != 0 {
		o.ask(key+".declared", func() string { return o.t(c.getDeclaredTypeOfSymbol(symbol)) })
	}
	if flags&(ast.SymbolFlagsValue|ast.SymbolFlagsAlias) != 0 {
		o.ask(key+".typeOf", func() string { return o.t(c.getTypeOfSymbol(symbol)) })
	}
	if flags&ast.SymbolFlagsAccessor != 0 {
		o.ask(key+".write", func() string { return o.t(c.getWriteTypeOfSymbol(symbol)) })
	}
	if flags&(ast.SymbolFlagsModule|ast.SymbolFlagsClass|ast.SymbolFlagsEnum) != 0 {
		o.ask(key+".exports", func() string { return o.table(c.getExportsOfSymbol(symbol)) })
	}
	if flags&(ast.SymbolFlagsClass|ast.SymbolFlagsInterface|ast.SymbolFlagsTypeLiteral) != 0 {
		o.ask(key+".members", func() string { return o.table(c.getMembersOfSymbol(symbol)) })
	}
}

func (o *oracle) table(table ast.SymbolTable) string {
	var list []*ast.Symbol
	for _, symbol := range table.All() {
		list = append(list, symbol)
	}
	return o.ss(list, 2*oracleProperties)
}

func (o *oracle) head(t *Type) string {
	text := fmt.Sprintf("%d %d %d %s", t.kind, t.flags, t.objectFlags, o.s(t.symbol))
	if t.alias != nil {
		text += " alias " + o.s(t.alias.symbol) + " " + o.ts(t.alias.typeArguments)
	}
	switch t.kind {
	case typeKindIntrinsic:
		text += " " + t.AsIntrinsicType().intrinsicName
	case typeKindLiteral:
		literal := t.AsLiteralType()
		text += fmt.Sprintf(" %s %s %s", oracleValue(literal.value), o.t(literal.freshType), o.t(literal.regularType))
	case typeKindUniqueESSymbol:
		text += " " + oracleName(t.AsUniqueESSymbolType().name)
	case typeKindTypeParameter:
		p := t.AsTypeParameter()
		text += fmt.Sprintf(" %t %s", p.isThisType, o.t(p.target))
	case typeKindIndex:
		text += fmt.Sprintf(" %s %d", o.t(t.AsIndexType().target), t.AsIndexType().indexFlags)
	case typeKindIndexedAccess:
		i := t.AsIndexedAccessType()
		text += fmt.Sprintf(" %s %s %d", o.t(i.objectType), o.t(i.indexType), i.accessFlags)
	case typeKindTemplateLiteral:
		text += fmt.Sprintf(" %s %s", core.Map(t.AsTemplateLiteralType().texts, oracleQuote), o.ts(t.AsTemplateLiteralType().types))
	case typeKindStringMapping:
		text += " " + o.t(t.AsStringMappingType().target)
	case typeKindSubstitution:
		text += " " + o.t(t.AsSubstitutionType().baseType) + " " + o.t(t.AsSubstitutionType().constraint)
	case typeKindConditional:
		conditional := t.AsConditionalType()
		text += fmt.Sprintf(" %s %s %s", o.n(conditional.root.Node()), o.t(conditional.checkType), o.t(conditional.extendsType))
	case typeKindUnion:
		text += " " + o.ts(t.Types()) + " " + o.t(t.AsUnionType().origin)
	case typeKindIntersection:
		text += " " + o.ts(t.Types())
	default:
		text += " " + o.t(t.AsObjectType().target)
		if t.objectFlags&ObjectFlagsClassOrInterface != 0 {
			i := t.AsInterfaceType()
			text += fmt.Sprintf(" %s %d %s", o.ts(i.allTypeParameters), i.outerTypeParameterCount, o.t(i.thisType))
		}
		if t.kind == typeKindTuple {
			tuple := t.AsTupleType()
			text += fmt.Sprintf(" %d %d %d %t", tuple.minLength, tuple.fixedLength, tuple.combinedFlags, tuple.readonly)
			for _, info := range tuple.elementInfos {
				text += fmt.Sprintf(" %d %s", info.flags, o.n(info.labeledDeclaration))
			}
		}
	}
	return text
}

// describe asks everything about one type.
func (o *oracle) describe(entry oracleType) {
	c, t, key := o.c, entry.t, entry.path
	o.depth = entry.depth
	o.ask(key+".head", func() string { return "t" + strconv.Itoa(o.types[t]) + " " + o.head(t) })
	if t.flags&TypeFlagsObject != 0 && t.objectFlags&ObjectFlagsReference != 0 {
		o.ask(key+".arguments", func() string { return o.ts(c.getTypeArguments(t)) })
	}
	if t.flags&TypeFlagsObject != 0 && t.objectFlags&ObjectFlagsClassOrInterface != 0 {
		o.ask(key+".bases", func() string { return o.ts(c.getBaseTypes(t)) })
		if t.objectFlags&ObjectFlagsClass != 0 {
			o.ask(key+".constructor", func() string { return o.t(c.getBaseConstructorTypeOfClass(t)) })
		}
	}
	if t.flags&TypeFlagsObject != 0 && t.objectFlags&ObjectFlagsMapped != 0 {
		o.ask(key+".mapped", func() string {
			return o.t(c.getTypeParameterFromMappedType(t)) + " " + o.t(c.getConstraintTypeFromMappedType(t)) + " " + o.t(c.getNameTypeFromMappedType(t)) + " " + o.t(c.getTemplateTypeFromMappedType(t)) + " " + o.t(c.getModifiersTypeFromMappedType(t))
		})
	}
	if t.flags&TypeFlagsStructuredType != 0 {
		var properties []*ast.Symbol
		var signatures []*Signature
		o.ask(key+".members", func() string {
			resolved := c.resolveStructuredTypeMembers(t)
			signatures = resolved.getSignatures()
			properties = resolved.getProperties()
			return o.ss(properties, oracleProperties) + " " + strconv.Itoa(len(resolved.CallSignatures())) + " " + o.sigs(signatures) + " " + o.infos(resolved.getIndexInfos())
		})
		if t.flags&TypeFlagsUnionOrIntersection != 0 {
			o.ask(key+".properties", func() string {
				properties = c.getPropertiesOfType(t)
				return o.ss(properties, oracleProperties)
			})
		}
		for i, p := range properties[:min(len(properties), oracleProperties)] {
			o.ask(key+"."+strconv.Itoa(i), func() string { return o.t(c.getTypeOfSymbol(p)) })
		}
		for i, s := range signatures[:min(len(signatures), oracleSignatures)] {
			o.ask(key+".return"+strconv.Itoa(i), func() string { return o.t(c.getReturnTypeOfSignature(s)) + " " + o.predicate(c.getTypePredicateOfSignature(s)) })
			for j, p := range s.parameters[:min(len(s.parameters), oracleSignatures)] {
				o.ask(key+".parameter"+strconv.Itoa(i)+"."+strconv.Itoa(j), func() string { return o.t(c.getTypeOfSymbol(p)) })
			}
		}
	}
	if t.flags&TypeFlagsTypeParameter != 0 {
		o.ask(key+".default", func() string { return o.t(c.getDefaultFromTypeParameter(t)) })
	}
	if t.flags&(TypeFlagsInstantiable|TypeFlagsUnionOrIntersection) != 0 {
		o.ask(key+".constraint", func() string { return o.t(c.getConstraintOfType(t)) })
		o.ask(key+".baseConstraint", func() string { return o.t(c.getBaseConstraintOfType(t)) })
		o.ask(key+".reduced", func() string { return o.t(c.getReducedType(t)) })
		o.ask(key+".simplified", func() string { return o.t(c.getSimplifiedType(t, false)) + " " + o.t(c.getSimplifiedType(t, true)) })
	}
	o.ask(key+".apparent", func() string { return o.t(c.getApparentType(t)) })
	o.ask(key+".index", func() string { return o.t(c.getIndexType(t)) })
	o.ask(key+".widened", func() string { return o.t(c.getWidenedType(t)) + " " + o.t(c.getRegularTypeOfLiteralType(t)) })
	o.ask(key+".length", func() string {
		s := c.getPropertyOfType(t, "length")
		if s == nil {
			return "nil"
		}
		return o.s(s) + " " + o.t(c.getTypeOfSymbol(s))
	})
}

func (o *oracle) diagnostics() {
	for _, d := range o.c.diagnostics.GetDiagnostics() {
		o.diagnostic("diagnostic", d)
	}
	for _, d := range o.c.suggestionDiagnostics.GetDiagnostics() {
		o.diagnostic("suggestion", d)
	}
	o.lines = append(o.lines, fmt.Sprint("types ", o.c.TypeCount, " signatures ", o.c.SignatureCount, " instantiations ", o.c.TotalInstantiationCount))
}

func (o *oracle) diagnostic(name string, d *ast.Diagnostic) {
	file := ""
	if d.File() != nil {
		file = d.File().FileName().AsString()
	}
	o.lines = append(o.lines, fmt.Sprintf("%s %s %d %d %d %s", name, oracleQuote(file), d.Pos(), d.End(), d.Code(), oracleQuote(d.String())))
	for _, chain := range d.MessageChain() {
		o.diagnostic(name+" chain", chain)
	}
	for _, related := range d.RelatedInformation() {
		o.diagnostic(name+" related", related)
	}
}
