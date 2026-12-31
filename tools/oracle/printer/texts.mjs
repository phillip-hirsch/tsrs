// Random source files for the comparison of the printers: test files with comments, line breaks and escapes in odd places, the same with parts missing
// or repeated, and written ones with every escape or a very long or very deep tree. The same seed gives the same files.
import fs from "node:fs";
import path from "node:path";
import { read, requireValue, ROOT } from "../../lib/cli.mjs";

const TRIVIA = [
    "/*a*/", " /* b */ ", "/** c */", "/*! d */", "// e\n", "\n// f\n", "\n/* g\n   h */\n", "\n/** i\n * j\n */\n", " // k\r\n", "\n\n// l\n\n", "\n\n/*! m\n*/\n\n",
    "\n", "\n\n", "\r\n", "\r", "\u2028", "\u2029", "\t", " ", "\u00a0", "\u3000", "/**/", "/***/", "//\n", "/* \u{1f600} é */", "/// <reference path=\"n.ts\" />\n",
    "//# sourceMappingURL=o.js.map\n", "\n\t/* p\n\t\tq\n  r */", "/*s*//*t*/", "/*u*/ // v\n", "\n@", "// @ts-ignore\n", "/* @__PURE__ */ ", "<!-- w\n",
];
const TOKENS = [
    "(", ")", "{", "}", "[", "]", "<", ">", ",", ";", ".", "?.", "=>", "=", "+", "-", "++", "--", "!", "?", ":", "...", "@", "#a", "`${", "`", "'", "\"", "/", "*", "**", "&&=",
    "async", "await", "yield", "function", "class", "new", "import", "export", "default", "declare", "type", "interface", "enum", "namespace", "const", "let", "using", "get", "static",
    "as", "satisfies", "is", "keyof", "typeof", "in", "of", "if", "else", "for", "while", "do", "switch", "case", "return", "throw", "try", "catch", "finally", "with", "debugger", "0", "1.",
    "1..a", "0x1", "08", "1_0", "1n", "'s'", "/r/g", "a", "<a>", "</a>", "<></>", "{...a}", "super", "this", "null",
];
// Code units and escapes that a literal can have.
const PARTS = [
    "a", "é", "ÿ", "\u0100", "\u{1f600}", "\u007f", "\u0085", "\u00a0", "\ufeff", "\u2028", "\u2029", "\\u2028", "\\u2029", "\\0", "\\00", "\\01", "\\1", "\\7", "\\8", "\\x00", "\\x0", "\\x7f", "\\xff",
    "\\u0000", "\\u0085", "\\u{0}", "\\u{10ffff}", "\\u{110000}", "\\u{}", "\\ud800", "\\udc00", "\\ud83d\\ude00", "\\ud83d", "\\u{d83d}\\u{de00}", "\\uFEFF", "\\n", "\\r", "\\t", "\\v", "\\f", "\\b", "\\\\",
    "\\'", "\\\"", "\\`", "'", "\"", "`", "\\$", "$", "${", "\\${", "$\\{", "{", "}", "\\a", "\\z", "\\\n", "\\\r\n", "\\\u2028", "\n", "\r\n", "\r", "\t", "\u0001", "\u001f", "0", "9", " ", "&amp;", "&#x41;", "&#0;",
    "&lt;", "&nope;", "&", "<", ">", "/", "//", "/*", "*/", "\\", "\\u", "\\x",
];
const NAMES = ["a", "\\u0061", "\\u{61}b", "é", "\u{20bb7}", "\\u{20bb7}", "a\u200d", "$_", "\\u0024", "cl\\u0061ss", "\\u0031", "#\\u0061", "l\\u0065t", "\\u{0}", "ａ"];

class Random {
    constructor(seed) { this.state = seed >>> 0 || 1; }
    below(n) {
        this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
        return (this.state >>> 12) % n;
    }
    of(list) { return list[this.below(list.length)]; }
    many(n, make) { return Array.from({ length: this.below(n) }, make).join(""); }
}

// Words, numbers, texts, comments, white space, and single characters. Not exact: a wrong cut only gives a different file.
const PIECE = /\/\*[^]*?\*\/|\/\/[^\r\n]*|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[\p{L}\p{N}_$]+|\s+|[^]/gu;

function changed(random, text, breaks) {
    const pieces = text.match(PIECE) ?? [];
    const rate = 1 + random.of([1, 3, 10, 40]);
    let out = random.below(8) === 0 ? random.of(["\ufeff", "#!/bin/x\n", "#!/bin/x\r\n\n", "\"use strict\"\n", "/* z */\n\n", "// z\n\n", "\n\n/*! z */\n"]) : "";
    for (let i = 0; i < pieces.length; i++) {
        const piece = pieces[i];
        if (breaks && random.below(rate * 8) === 0) {
            const kind = random.below(5);
            if (kind === 0) continue;
            if (kind === 1) out += piece;
            if (kind === 2) out += random.of(TOKENS);
            if (kind === 3) out += random.of(pieces);
            if (kind === 4 && random.below(4) === 0) break;
        }
        out += piece;
        if (random.below(rate) === 0) out += random.of(TRIVIA);
    }
    return out;
}

function literals(random) {
    const parts = () => random.many(7, () => random.of(PARTS));
    const name = () => random.of(NAMES);
    const text = () => random.of([() => `"${parts()}"`, () => `'${parts()}'`, () => `\`${parts()}\``, () => `\`${parts()}\${${name()}}${parts()}\``, () => `/${parts()}/gu`, () => `"${random.of(PARTS)}"`])();
    const number = () => random.of(["0", "00", "07", "08", "0x0F", "0XfF", "0b11", "0B2", "0o17", "0O8", "1.", "1.0", ".5", "1e3", "1E+3", "1e", "1_000", "1__0", "0x", "10n", "0x1Fn", "0b1n", "1.5n", "1e1000", "123456789012345678901234567890", "0.1e-7"]);
    const line = () => random.of([
        () => `${text()};`, () => `${name()} = ${text()};`, () => `${number()}.toString();`, () => `${number()}..x;`, () => `${number()}[${text()}]`, () => `({ ${text()}: ${number()}, ${name()}: ${text()}, [${text()}]: 1 });`,
        () => `tag${text()};`, () => `type T${random.below(9)} = ${text()} | ${number()} | -${number()} | \`${parts()}\${string}${parts()}\`;`, () => `import ${text()};`, () => `import { ${text()} as ${name()} } from ${text()};`,
        () => `export * as ${text()} from ${text()} with { ${text()}: ${text()} };`, () => `enum E { ${text()}, ${name()} = ${text()}, ${text()} = ${number()} }`, () => `class ${name()} { ${text()} = ${text()}; #${name()}; ${number()}() {} }`,
        () => `<a b=${text()} c={${text()}}>${parts()}</a>;`, () => `<a-b.c x:y=${text()}>${parts()}{${text()}}${parts()}</a-b.c>;`, () => `declare module ${text()} {}`, () => `${name()}: while (1) break ${name()};`,
        () => `-${number()}; - -${number()}; +(+${number()}); - --${name()};`, () => `${number()} in ${text()};`, () => `delete ${text()}[${number()}], void ${number()}.${name()};`,
    ])();
    return Array.from({ length: 1 + random.below(12) }, line).join(random.of(["\n", "\r\n", " ", "\n// x\n"]));
}

const OPERATORS = [
    ",", "=", "+=", "**=", "&&=", "??=", "||", "??", "&&", "|", "^", "&", "==", "!==", "<", ">=", "instanceof", "in", "<<", ">>>", "+", "+", "-", "*", "*", "/", "%", "**", "as any as", "satisfies any as",
];

/// Expressions and types with parentheses around each part. The mode `change` removes most of them, and the printer has to put back those that are needed.
function parenthesized(random) {
    const type = (depth) => {
        const inner = () => `(${type(depth - 1)})`;
        if (depth === 0) return random.of(["A", "B.C", "string", "1", "-1", "'a'", "this", "typeof a", "void", "[a?: B, ...C[]]", "{ a: B }", "`a${B}`", "unique symbol"]);
        return random.of([
            () => `${inner()} | ${inner()}`, () => `${inner()} & ${inner()}`, () => `| ${inner()}`, () => `& ${inner()}`, () => `${inner()}[]`, () => `${inner()}["a"]`, () => `keyof ${inner()}`, () => `readonly ${inner()}[]`,
            () => `(a: ${inner()}) => ${inner()}`, () => `new (a?: ${inner()}) => ${inner()}`, () => `abstract new () => ${inner()}`, () => `${inner()} extends ${inner()} ? ${inner()} : ${inner()}`,
            () => `${inner()} extends (infer U extends ${inner()}) ? U : never`, () => `A extends (infer U) ? ${inner()} : B`, () => `[${inner()}?, ...${inner()}[]]`, () => `{ [K in ${inner()} as ${inner()}]?: ${inner()} }`, () => `A<${inner()}, ${inner()}>`,
            () => `(a: any) => a is ${inner()}`, () => `(<T extends ${inner()}>(a: T) => T)`, () => `typeof a<${inner()}>`, () => `import("a").B<${inner()}>`,
        ])();
    };
    const expression = (depth) => {
        const inner = () => `(${expression(depth - 1)})`;
        if (depth === 0) return random.of(["a", "1", "1.5", "0x10", "1e3", "10n", "'s'", "'t'", "`t`", "/r/", "null", "this", "{}", "{ a: 1 }", "[]", "function () {}", "class {}", "new.target", "import.meta", "a.b", "let", "async", "() => {}", "a?.b", "a?.()", "new A", "new A()", "<any>a", "import('a')", "(class { })"]);
        return random.of([
            () => `${inner()} ${random.of(OPERATORS)} ${inner()}`, () => `${inner()} ${random.of(OPERATORS)} ${inner()}`, () => `${inner()} ${random.of(OPERATORS)} ${inner()}`, () => `'s' + (${random.of(["'t' + 'u'", "1 + 2", "`t` + `u`", "a + 'b'"])})`,
            () => `${random.of(["-", "+", "~", "!", "typeof ", "void ", "delete ", "await ", "++", "--", "<any>", "...[] = "])}${inner()}`, () => `- (${random.of(["-1", "--a", "+a", "1", "- -b"])})`, () => `+ (${random.of(["+1", "++a", "-a", "1"])})`, () => `${inner()}${random.of(["++", "--", "!", " as any", " satisfies any", " as const"])}`,
            () => `${inner()} ? ${inner()} : ${inner()}`, () => `${inner()}.b`, () => `${inner()}?.b`, () => `${inner()}[${inner()}]`, () => `${inner()}?.[${inner()}]`, () => `${inner()}(${inner()}, ...${inner()})`, () => `${inner()}?.(${inner()})`, () => `${inner()}<A>(${inner()})`,
            () => `new ${inner()}`, () => `new ${inner()}(${inner()})`, () => `new ${inner()}<A>()`, () => `new (${inner()}.b.c())`, () => `new (a().b[${inner()}])()`, () => `${inner()}\`t${"${"}${inner()}}\``, () => `(a, b = ${inner()}) => ${inner()}`, () => `async a => ${inner()}`,
            () => `[${inner()}, ...${inner()}]`, () => `{ a: ${inner()}, [${inner()}]: ${inner()}, ...${inner()} }`, () => `function* () { yield ${inner()}; yield* ${inner()}; return ${inner()}; }`, () => `class extends ${inner()} { static a = ${inner()}; }`, () => `${inner()}<A>`,
            () => `async function* () { for await (const x of ${inner()}) await ${inner()}; }`, () => `import(${inner()}, ${inner()})`,
        ])();
    };
    const e = () => `(${expression(random.below(4))})`;
    const line = () => random.of([
        () => `${e()};`, () => `${e()};`, () => `${e()};`, () => `x = ${e()};`, () => `type T${random.below(99)} = (${type(random.below(4))});`, () => `let x: (${type(random.below(4))}) = ${e()};`, () => `export default ${e()};`, () => `throw ${e()};`,
        () => `for (${e()}; ${e()}; ${e()});`, () => `for (x in ${e()});`, () => `for (x of ${e()});`, () => `for (var i = ${e()} in b);`, () => `if (${e()}) ${e()}; else ${e()};`, () => `switch (${e()}) { case ${e()}: }`, () => `@${e()} class C extends ${e()} { @${e()} a = ${e()}; [${e()}]() {} }`,
        () => `interface I extends A<(${type(2)})> { a: (${type(2)}); }`, () => `<a b={${e()}} {...${e()}}>{${e()}}</a>;`, () => `enum E { a = ${e()} }`, () => `label: ${e()};`, () => `export = ${e()};`,
    ])();
    return Array.from({ length: 1 + random.below(10) }, line).join("\n");
}

const DEEP = 1000;
const LONG = 4000;
/// Trees that are very long or very deep. Go takes time with the square of the depth in some modes, so no more than this.
const LARGE = {
    "binary.ts": () => `x = ${"a + ".repeat(DEEP)}b;`,
    "commas.ts": () => `x = (${"a, ".repeat(DEEP)}b);`,
    "right.ts": () => `x = ${"a ?? (".repeat(DEEP)}b${")".repeat(DEEP)};`,
    "power.ts": () => `x = ${"a ** ".repeat(DEEP)}b;`,
    "parentheses.ts": () => `x = ${"(".repeat(DEEP)}a${")".repeat(DEEP)};`,
    "calls.ts": () => `a${".b(1)".repeat(DEEP)};`,
    "breaks.ts": () => `a${"\n  .b(1) // c".repeat(DEEP)};`,
    "arrays.ts": () => `x = ${"[".repeat(DEEP)}${"]".repeat(DEEP)};`,
    "objects.ts": () => `x = ${"{ a: ".repeat(DEEP)}1${" }".repeat(DEEP)};`,
    "blocks.ts": () => `${"{\n".repeat(DEEP)}a;${"}".repeat(DEEP)}`,
    "ifs.ts": () => `${"if (a) b; else ".repeat(DEEP)}c;`,
    "arrows.ts": () => `x = ${"a => ".repeat(DEEP)}b;`,
    "functions.ts": () => `${"function f() {\n".repeat(DEEP)}${"}".repeat(DEEP)}`,
    "conditional.ts": () => `x = ${"a ? b : ".repeat(DEEP)}c;`,
    "types.ts": () => `type T = ${"A<".repeat(DEEP)}B${">".repeat(DEEP)};`,
    "unions.ts": () => `type T = ${"(A | ".repeat(DEEP)}B${")".repeat(DEEP)};`,
    "elements.tsx": () => `x = ${"<a>".repeat(DEEP)}${"</a>".repeat(DEEP)};`,
    "unary.ts": () => `x = ${"- ".repeat(DEEP)}a;`,
    "templates.ts": () => `x = ${"`a${".repeat(DEEP)}1${"}b`".repeat(DEEP)};`,
    "namespaces.ts": () => `namespace ${"a.".repeat(DEEP)}b { }`,
    "statements.ts": () => "a();\n".repeat(LONG),
    "list.ts": () => `x = [${"1, ".repeat(LONG)}];`,
    "line.ts": () => "/* a */ b; ".repeat(LONG),
    "comments.ts": () => `${"// a\n".repeat(LONG)}\nb;`,
    "detached.ts": () => "/* a */\n\n".repeat(LONG),
    "text.ts": () => `x = "${"a\\n\u{1f600}".repeat(LONG)}";`,
    "wide.ts": () => `x = "${"é\u{1f600}".repeat(LONG)}"; y;`,
    "names.ts": () => Array.from({ length: LONG }, (_, i) => `var a_${i}, _${i};`).join("\n"),
    "empty.ts": () => "",
    "space.ts": () => "\n \t\n",
    "comment.ts": () => "/* a */",
    "bom.ts": () => "\ufeff// a",
    "shebang.ts": () => "#!a",
};

/// The inputs of Go's `TestEmit`.
function* unitInputs() {
    const text = read(path.join(ROOT, "ts-ref/tsc/internal/printer/printer_test.go"));
    for (const [, input, rest] of text.matchAll(/\binput: (`[^`]*`|"(?:\\.|[^"\\])*")(.*)/g))
        yield [input[0] === "`" ? input.slice(1, -1) : JSON.parse(input), /jsx: +true/.test(rest)];
}

/// Writes the files to `folder` and returns their list. `tests` is the list of the test files.
export function writeTexts(folder, tests, seed, count) {
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder, { recursive: true });
    const lines = tests.split("\n").filter(Boolean);
    const random = new Random(seed);
    const list = [];
    const write = (name, text, flags) => {
        const file = path.join(folder, name);
        fs.writeFileSync(file, text);
        list.push(`${file}\t${flags}\n`);
    };
    for (const [name, make] of Object.entries(LARGE)) write(name, make(), "-");
    for (const [input, isJsx] of unitInputs()) write(`${list.length}.${isJsx ? "tsx" : "ts"}`, input, "-");
    requireValue(list.length > 500, "found no inputs in printer_test.go");
    while (list.length < count) {
        const kind = random.below(6);
        if (kind === 5) { write(`${list.length}.${random.of(["ts", "tsx"])}`, parenthesized(random), "-"); continue; }
        if (kind === 0) { write(`${list.length}.tsx`, literals(random), "-"); continue; }
        const [file, flags = "-"] = random.of(lines).split("\t");
        // Large files take long and hold little that is new.
        if (fs.statSync(file).size > 6000) continue;
        write(`${list.length}${path.basename(file).match(/\.(d\.)?\w+$/)?.[0] ?? ".ts"}`, changed(random, read(file), kind > 2), flags);
    }
    return list.join("");
}
