// Random source files for the comparison of the pseudochecker: declarations without a type, whose initializers, functions, objects and arrays are
// nested in every way, in const assertions, calls and places with a type. The same seed gives the same files.
import fs from "node:fs";
import path from "node:path";
import { random } from "../../lib/cli.mjs";

const some = (r, chance) => r() < chance;
const many = (r, n, make) => Array.from({ length: r.int(0, n) }, () => make(r));
const NAMES = ["a", "b", "c", "undefined", "fn", "x"];
const LITERALS = [
    "1", "-1", "+1", "- 2.5", "~1", "!0", "1n", "-1n", "+1n", "'s'", "\"t\"", "`u`", "`v${1}w`", "`${a}`", "true", "false", "null", "undefined", "void 0", "/r/", "a", "b.c", "this", "class {}",
    "new C()", "a + 1", "a ? 1 : 2", "- -1", "-a", "import.meta", "`x` as const", "super.y",
];
const TYPES = [
    "string", "number", "undefined", "string | undefined", "(undefined)", "T", "T[]", "typeof a", "A & B", "A & string", "{ p: 1 }", "() => void", "keyof T", "T['x']", "[a?: 1]", "import('m')", "A extends B ? C : D",
    "((string) | (T))", "null", "unique symbol", "`t`", "this", "const", "const<T>", "readonly string[]", "[...T]", "new () => C",
];

const annotation = (r, chance) => (some(r, chance) ? `: ${r.choice(TYPES)}` : "");

function propertyName(r) {
    if (some(r, 0.7)) return r.choice(NAMES);
    return r.choice(["'s'", "1", "-1", "1n", "[1]", "[-1]", "[+1]", "['k']", "[`k`]", "[k]", "[a.b]", "[1n]", "[-1n]", "[true]", "[Symbol.iterator]", "#p", "[`a${1}`]", "constructor", "get", "1.50"]);
}

function parameter(r, depth) {
    const kind = r();
    const name = some(r, 0.08) ? r.choice(["{ a, b = 1 }", "[a, , ...b]", "{}"]) : r.choice(NAMES);
    if (kind < 0.07) return `...${name}${annotation(r, 0.5)}`;
    if (kind < 0.18) return `${name}?${annotation(r, 0.5)}`;
    return `${some(r, 0.05) ? "readonly " : ""}${name}${annotation(r, 0.4)}${some(r, 0.5) ? ` = ${expression(r, depth - 1)}` : ""}`;
}

const parameters = (r, depth) => `(${many(r, 4, () => parameter(r, depth)).join(", ")})`;
const typeParameters = (r) => (some(r, 0.15) ? r.choice(["<T>", "<T, const U extends T = T>", "<>"]) : "");
const returnType = (r) => (some(r, 0.2) ? `: ${some(r, 0.2) ? r.choice(["a is string", "asserts a", "this is T"]) : r.choice(TYPES)}` : "");

function statement(r, depth) {
    const kind = r();
    if (kind < 0.45) return some(r, 0.15) ? "return;" : `return ${expression(r, depth - 1)};`;
    if (kind < 0.55) return `if (a) { ${statement(r, depth - 1)} } else return ${expression(r, depth - 1)};`;
    if (kind < 0.6) return r.choice(["for (;;) { return 1; }", "try { return 1 } catch { return 2 } finally {}", "switch (a) { case 1: return 1; default: }", "l: while (a) return 2;", "{ return 3; }"]);
    if (kind < 0.7) return `function g${parameters(r, depth - 1)} { ${statement(r, depth - 1)} }`;
    return declaration(r, depth - 1);
}

const body = (r, depth) => (some(r, 0.05) ? ";" : `{ ${many(r, 3, () => statement(r, depth)).join(" ")} }`);

function member(r, depth) {
    const kind = r();
    const name = propertyName(r);
    if (kind < 0.45) return `${name}: ${expression(r, depth - 1)}`;
    if (kind < 0.6) return `${some(r, 0.2) ? r.choice(["async ", "*", "async *"]) : ""}${name}${some(r, 0.1) ? "?" : ""}${typeParameters(r)}${parameters(r, depth - 1)}${returnType(r)} ${body(r, depth - 1)}`;
    if (kind < 0.9) return accessor(r, depth, some(r, 0.6) ? "a" : name);
    if (kind < 0.94) return r.choice(NAMES);
    if (kind < 0.97) return `...${r.choice(NAMES)}`;
    return `${name}?: ${expression(r, depth - 1)}`;
}

const accessor = (r, depth, name) =>
    some(r, 0.5) ? `get ${name}()${returnType(r)} ${body(r, depth - 1)}` : `set ${name}(${some(r, 0.95) ? parameter(r, depth - 1) : ""}) ${body(r, 1)}`;

function expression(r, depth) {
    if (depth <= 0 || some(r, 0.3)) return r.choice(LITERALS);
    const inner = () => expression(r, depth - 1);
    const kind = r.int(0, 15);
    switch (kind) {
        case 0: return `(${inner()})`;
        case 1: case 2: return `${inner()} as const`.replace(/^(.*=>.*) as const$/s, "($1) as const");
        case 3: return `(${inner()}) as ${r.choice(TYPES)}`;
        case 4: return `<${some(r, 0.5) ? "const" : r.choice(TYPES)}>(${inner()})`;
        case 5: return some(r, 0.5) ? `f(${inner()})` : `(${inner()} satisfies ${r.choice(TYPES)})`;
        case 6: case 7: return `[${many(r, 4, () => (some(r, 0.06) ? `...${inner()}` : some(r, 0.06) ? "" : inner())).join(", ")}]`;
        case 8: case 9: case 10: return `{ ${many(r, 4, () => member(r, depth)).join(", ")} }`;
        case 11: case 12: return `(${some(r, 0.1) ? "async " : ""}${typeParameters(r)}${parameters(r, depth)}${returnType(r)} => ${some(r, 0.5) ? `(${inner()})` : body(r, depth)})`;
        case 13: case 14: return `function ${some(r, 0.1) ? "*" : ""}${typeParameters(r)}${parameters(r, depth)}${returnType(r)} ${body(r, depth)}`;
        default: return `\`a\${${inner()}}b\``;
    }
}

function classMember(r) {
    const kind = r();
    const name = propertyName(r);
    const modifiers = some(r, 0.4) ? `${r.choice(["readonly", "static", "static readonly", "private", "declare", "accessor", "abstract"])} ` : "";
    if (kind < 0.5) return `${modifiers}${name}${some(r, 0.2) ? r.choice(["?", "!"]) : ""}${annotation(r, 0.15)}${some(r, 0.85) ? ` = ${expression(r, 3)}` : ""};`;
    if (kind < 0.65) return `constructor${parameters(r, 2)} ${body(r, 2)}`;
    if (kind < 0.85) return accessor(r, 3, some(r, 0.6) ? "a" : name);
    return `${name}${some(r, 0.1) ? "?" : ""}${typeParameters(r)}${parameters(r, 2)}${returnType(r)} ${body(r, 3)}`;
}

const signature = (r) =>
    r.choice([() => `${r.choice(NAMES)}${parameters(r, 1)}${returnType(r)};`, () => `new ${parameters(r, 1)}${returnType(r)};`, () => `${parameters(r, 1)}${returnType(r)};`, () => `${r.choice(NAMES)}?${annotation(r, 0.6)};`, () => `[k: string]${annotation(r, 0.7)};`, () => `get a()${returnType(r)};`, () => `set a(${parameter(r, 1)});`])();

const COMMENTS = [
    "/** @type {string} */ ", "/** @param {number} a @returns {string} */ ", "/** @satisfies {T} */ ", "/** @type {(a: string) => void} */ ", "/** @template T @param {T} [a] */ ", "/** @typedef {Object} O @property {string} p */ ",
    "/** @callback F @param {number} n @returns {void} */ ", "/** @overload @param {string} a */ ", "/** @type {const} */ ", "/** @const */ ",
];

function declaration(r, depth) {
    const kind = r();
    if (kind < 0.6) return `${some(r, 0.3) ? "export " : ""}${r.choice(["const", "const", "let", "var", "using"])} ${r.choice(NAMES)}${annotation(r, 0.15)}${some(r, 0.9) ? ` = ${expression(r, depth)}` : ""};`;
    if (kind < 0.75) return `function ${r.choice(NAMES)}${typeParameters(r)}${parameters(r, depth)}${returnType(r)} ${body(r, depth)}`;
    if (kind < 0.83) return `var { a, b: [c = ${expression(r, 1)}] } = ${expression(r, depth)};`;
    return `a.${r.choice(NAMES)} = ${expression(r, depth)};`;
}

function topLevel(r, isJs) {
    const kind = r();
    const text =
        kind < 0.6 ? declaration(r, 4)
        : kind < 0.8 ? `class C ${some(r, 0.3) ? "extends B " : ""}{ ${many(r, 5, classMember).join(" ")} }`
        : kind < 0.86 ? `interface I { ${many(r, 4, signature).join(" ")} }`
        : kind < 0.9 ? `export default ${expression(r, 4)};`
        : kind < 0.93 ? `export = ${expression(r, 4)};`
        : kind < 0.96 ? `type F = ${typeParameters(r)}${parameters(r, 2)} => void;`
        : r.choice(["Object.defineProperty(a, 'x', { value: 1 });", "module.exports = { a: 1 };", "exports.b = [1];", "a['x'] = 1;", "a[1] = { b: 2 } as const;", "this.x = 1;"]);
    return `${some(r, isJs ? 0.5 : 0.1) ? r.choice(COMMENTS) : ""}${text}`;
}

/// Writes `count` files into `folder`, and returns a list of them.
export function writeSources(folder, seed, count) {
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder, { recursive: true });
    const r = random(seed);
    return Array.from({ length: count }, (_, i) => {
        const extension = r.choice([".ts", ".ts", ".ts", ".tsx", ".js", ".mts", ".d.ts"]);
        const file = path.join(folder, `${i}${extension}`);
        fs.writeFileSync(file, many(r, 7, () => topLevel(r, extension === ".js")).join("\n") + "\n");
        return `${file}\t-`;
    }).join("\n");
}
