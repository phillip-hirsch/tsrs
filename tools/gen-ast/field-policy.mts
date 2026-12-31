// Which AST schema fields the reparser writes after construction, and which the parser leaves nil: shared by the
// Rust generator (gen-ast.ts) and the Blood generator (gen-blood.mjs).
import * as fs from "node:fs";
import * as path from "node:path";

export function snake(s: string): string {
    s = s.replace(/JSDoc/g, "Jsdoc");
    return s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").toLowerCase();
}

// ── Cell policy: fields Go mutates after construction ─────────────────────────
// goOnly fields (symbol, locals, flow nodes, ...) are always Cells. The list below is exactly the set of
// fields the parser's reparser writes after construction (MutableNode.SetType/SetExpression/
// SetInitializer/SetModifiers call sites and direct writes in reparser.go). Mirrored in docs/AST.md.
// They are `OwnedCell`s: after binding, only nodes a checker created itself are written (docs/PORTING.md,
// "Threading").

export const CELL_EXPLICIT = new Set([
    "ModifiersBase.modifiers",
    "FunctionLikeBase.TypeParameters",
    "FunctionLikeBase.Parameters",
    "FunctionLikeBase.Type",
    "FunctionLikeBase.FullSignature",
    "ClassLikeBase.TypeParameters",
    "ClassLikeBase.HeritageClauses",
    "VariableDeclaration.Type",
    "VariableDeclaration.Initializer",
    "ParameterDeclaration.Type",
    "ParameterDeclaration.QuestionToken",
    "PropertyDeclaration.Type",
    "PropertyDeclaration.Initializer",
    "PropertySignatureDeclaration.Type",
    "PropertyAssignment.Type",
    "PropertyAssignment.Initializer",
    "ShorthandPropertyAssignment.Type",
    "ShorthandPropertyAssignment.ObjectAssignmentInitializer",
    "ExportAssignment.Type",
    "ExportAssignment.Expression",
    "ReturnStatement.Expression",
    "ParenthesizedExpression.Expression",
    "BinaryExpression.Type",
    "BinaryExpression.Right",
    "TypeAliasDeclaration.TypeParameters",
    "TypeAliasDeclaration.Type",
    "ImportClause.PhaseModifier",
    "ExpressionWithTypeArguments.TypeArguments",
    "HeritageClause.Types",
    // Written by the checker's node builder (nodecopy.go: `c.AsStringLiteral().TokenFlags ^= ast.TokenFlagsSingleQuote` on a clone).
    "LiteralLikeNodeBase.TokenFlags",
]);

// Fields the Go parser was observed to leave nil although ast.json does not mark them optional
// (tools/oracle/nilfields run over the test corpus + lib files, parsed as .ts/.tsx/.js).
export const OBSERVED_NIL = new Set<string>(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "nilable-fields.json"), "utf8")));

// Constructed with nil by the reparser or checker (then assigned, or left nil on synthetic nodes).
export const FORCE_OPTION = new Set(["FunctionLikeBase.Parameters", "TypeAliasDeclaration.Type"]);
