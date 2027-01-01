#!/usr/bin/env node
// Checks that source maps, constant expressions and the numbers under them in the Blood version (blood/) come out as in the pinned Go compiler. It
// asks both about the same made-up inputs, the source maps of the reference baselines and the constants of the test suite. Needs `blood`, `go` and
// `ts-ref`; writes only to target/blood-oracle.
//
//   node tools/oracle/sourcemap/blood.mjs [--count 20000] [--seed 1] [--only generate,file]
import fs from "node:fs";
import path from "node:path";
import { args, main, random as numbers, read, requireValue, ROOT, run, walk, write } from "../../lib/cli.mjs";
import { buildBlood, buildGo } from "../blood.mjs";

/// Random choices. A seed gives the same ones everywhere.
function random(seed) {
    const next = numbers(seed);
    const below = (n) => Math.floor(next() * n);
    return { below, chance: (p) => next() < p, pick: (list) => list[below(list.length)] };
}

const bytes = (...parts) => Buffer.concat(parts.map((part) => (Buffer.isBuffer(part) ? part : Buffer.from(String(part)))));
const many = (r, most, make) => Array.from({ length: r.below(most + 1) }, make);
const oneOf = (r, choices) => r.pick(choices)();

const BAD = [Buffer.from([0xff]), Buffer.from([0xe2, 0x82]), Buffer.from([0xed, 0xa0, 0x80]), Buffer.from([0xc3])];
const PIECES = ["a", "b", "Xy", " ", "\n", "\r\n", "\t", '"', "\\", "/", "<", ">", "&", "\u2028", "\u2029", "\0", "\x1f", "\x7f", "\b", "\f", "é", "\u{1f600}", "\ufffd", "\ufeff", "//# ", "'", ...BAD];
const text = (r, most) => bytes(...many(r, most, () => r.pick(PIECES)));

const FILES = ["a.ts", "A.ts", "b.ts", "a/b.ts", "../a.ts", "é.ts", "É.ts", "\u212a.ts", "k.ts", "a b.ts", 'q".ts', "\\b.ts", ".", "..", "a//b.ts", "./a.ts", ...BAD.map((b) => bytes(b, ".ts"))];
const ROOTS = ["/", "/w/", "/w/", "/w/", "/W/", "/w/src/", "/w/a/", "c:/w/", "C:/", "//srv/w/", "file:///w/", "http://h/w/", "/w/é/"];
const rooted = (r) => bytes(r.pick(ROOTS), r.pick(FILES));
const DIRECTORIES = ["/", "/w", "/w", "/w/", "/W", "/w/src", "/w/a", "c:/w", "//srv/w", "file:///w", "http://h/w", "/w/é", "/x/y/z"];

const NAMES = ["x", "y", "foo", "constructor", "__proto__", "é", "\u{1f600}", "", '"', ...BAD];

/// Calls of the source map generator, most of them right.
function generate(r) {
    const calls = [];
    let [line, character, sources, names] = [0, 0, 0, 0];
    let last = [0, 0, 0, 0];
    const small = () => r.below(r.chance(0.9) ? 20 : 5000);
    for (; r.chance(0.7) && sources < 3; sources++) calls.push("source", rooted(r));
    for (; r.chance(0.6) && names < 3; names++) calls.push("name", r.pick(NAMES));
    for (let i = r.below(r.chance(0.02) ? 400 : 25); i > 0; i--) {
        const kind = r.below(20);
        if (kind < 3) {
            calls.push("source", rooted(r));
            sources++;
        } else if (kind === 3) calls.push("content", r.chance(0.85) ? r.below(sources + 1) : r.pick([-1, 1000]), text(r, 12));
        else if (kind < 6) {
            calls.push("name", r.chance(0.9) ? r.pick(NAMES) : text(r, 5));
            names++;
        } else if (kind === 6 && r.chance(0.3)) calls.push("look");
        else {
            if (r.chance(0.2)) [line, character] = [line + (r.chance(0.98) ? 1 + r.below(3) : r.below(3000)), 0];
            else if (r.chance(0.8)) character += small();
            const huge = () => r.pick([2 ** 31, 2 ** 31 - 1, 2 ** 32, 2 ** 40 + 7, 2 ** 53]);
            const source = r.chance(0.95) ? r.below(sources || 1) : r.pick([-1, sources, sources + 5]);
            if (r.chance(0.7)) last = [source, r.chance(0.7) ? last[1] : small(), Math.max(0, last[2] + (r.chance(0.8) ? small() : -small())), names ? r.below(names) : 0];
            if (r.chance(0.02)) last[1 + r.below(2)] = r.chance(0.5) ? huge() : -1;
            const at = [line - (r.chance(0.02) ? 1 + r.below(3) : 0), r.chance(0.97) ? character : r.pick([-1, huge()])];
            if (kind < 10) calls.push("map0", ...at);
            else if (kind < 16) calls.push("map3", ...at, ...last.slice(0, 3));
            else calls.push("map4", ...at, ...last.slice(0, 3), r.chance(0.95) ? last[3] : r.pick([-1, names, 99]));
        }
    }
    return [r.chance(0.9) ? r.pick(["a.js", "é.js", 'q".js']) : text(r, 4), r.pick(["", "", "/r/", "../src", "http://h/"]), r.pick(DIRECTORIES), r.below(2), ...calls];
}

const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function vlq(value) {
    let [rest, out] = [value < 0 ? -value * 2 + 1 : value * 2, ""];
    do {
        out += DIGITS[(rest % 32) + (rest >= 32 ? 32 : 0)];
        rest = Math.floor(rest / 32);
    } while (rest > 0);
    return out;
}

/// Mappings whose fields stay in the given limits, except for a few.
function mappings(r, segments, sources, lines, wrong) {
    let [out, source, line, character, name, generated] = ["", 0, 0, 0, 0, 0];
    for (let i = 0; i < segments; i++) {
        if (r.chance(0.25)) [out, generated] = [out + ";".repeat(1 + r.below(2)), 0];
        else if (i > 0) out += ",";
        const step = r.below(12);
        out += vlq(r.chance(wrong) ? -step - 9 : step);
        generated += step;
        if (r.chance(0.1)) continue;
        const next = [r.chance(wrong) ? sources + 2 : r.chance(0.8) ? source : r.below(sources), r.chance(wrong) ? -2 : r.chance(0.6) ? line : r.below(lines), r.chance(wrong) ? -3 : r.below(30)];
        out += vlq(next[0] - source) + vlq(next[1] - line) + vlq(next[2] - character);
        [source, line, character] = next;
        if (r.chance(0.2)) [out, name] = [out + vlq(1 - name), 1];
        if (r.chance(wrong)) out += r.pick(["A", "C", "=", "!", "\n", " "]);
    }
    return out;
}

const BROKEN = ["", "A", "g", "gggggggC", "ggggggggggggggC", "//////////////B", "D", "1", "=", "!", "é", ";", ",", ",,", "AAAAAA", "AA", "AAA", "ggggggE", "+/////D", "\0", ...BAD];
function broken(r) {
    const whole = Buffer.from(mappings(r, r.below(12), 3, 9, 0.03));
    if (r.chance(0.4)) return whole;
    const at = r.below(whole.length + 1);
    return bytes(whole.subarray(0, at), ...many(r, 3, () => r.pick(BROKEN)), whole.subarray(at + r.below(3)));
}

const COMMENTS = ["//# sourceMappingURL=", "//@ sourceMappingURL=", "// # sourceMappingURL=", "//# sourceMappingURL", "/*# sourceMappingURL=", "  //#  sourceMappingURL=", "//# SourceMappingURL=", "\u00a0//# sourceMappingURL=", "//#\tsourceMappingURL="];
const comment = (r, url) => bytes(r.pick(r.chance(0.7) ? COMMENTS.slice(0, 1) : COMMENTS), url, r.pick(["", "", "\n", "\r\n", " ", "\n\n", "\n \t\n", "\u2028", "\n}", "\nx();\n", " x", "\u00a0\n", "\u0085"]));
const code = (r, most) => bytes(...many(r, most, () => bytes(r.pick(["let a = 1;", "é = 2;", "\u{1f600}\u{1f600}x", "", "f(a, b)", "x", BAD[0], BAD[1]]), r.pick(["\n", "\n", "\r\n", "\r", "\u2028", ""]))));

const json = (r, make) => (r.chance(0.96) ? JSON.stringify(make()) : r.pick(["null", "1", "[]", "{}", '"x"', "tru", "", '"\\ud800"', "[null]", '["a",null]', "3.0", "[1]", '"a\\u0000b"']));
function mapText(r, wrong) {
    const sources = 1 + r.below(3);
    const fields = [
        ["version", () => (r.chance(wrong) ? r.pick([2, "3", null, 3.5, 4]) : 3)],
        ["file", () => (r.chance(0.9) ? "a.js" : r.pick(["", "../a.js", "/w/a.js", "c:/q.js", "A.js"]))],
        ["sourceRoot", () => r.pick(["", "", "", "", "", "src", "src/", "/w/src", "../", "./", "http://h/w"])],
        ["sources", () => Array.from({ length: sources }, () => (r.chance(wrong) ? r.pick([null, "", 4]) : r.pick(["a.ts", "b.ts", "a.ts", "../w/a.ts", "A.ts", "/w/b.ts", "é.ts", "./a.ts"])))],
        ["names", () => many(r, 2, () => r.pick(["x", "y", null]))],
        ["mappings", () => mappings(r, r.below(14), sources, 6, wrong / 4)],
    ].filter(([name]) => !r.chance(name === "sourceRoot" ? 0.3 : wrong / 2));
    if (r.chance(wrong)) fields.push(["sourcesContent", () => r.pick([[], null, [null], [null, null], ["x"], [null, "é"]])]);
    if (r.chance(wrong)) fields.push(r.pick([["other", () => ({ a: [1, { b: null }] })], ["Version", () => 2], ["file", () => "b.js"], ["", () => 1], ["ignoreList", () => [0]]]));
    let out = bytes("{", fields.map(([name, make]) => `${JSON.stringify(name)}:${r.chance(0.1) ? " " : ""}${json(r, make)}`).join(","), "}");
    if (r.chance(wrong / 3)) out = bytes(out.subarray(0, r.below(out.length)), r.pick(["", ",", BAD[0], '"', "}"]), out.subarray(r.below(out.length)));
    return r.chance(wrong / 3) ? bytes(out, r.pick([" ", "\n", "x", "{}"])) : out;
}

function mapper(r, marks = false) {
    const map = mapText(r, r.chance(0.6) ? 0 : 0.15);
    const base64 = map.toString("base64");
    const inline = () => bytes(r.pick(r.chance(0.8) ? ["data:application/json;base64,", "data:application/json;charset=utf-8;base64,", "data:application/json;charset=UTF-8;base64,"] : ["data:", "data:application/json,", "data:text/plain;base64,", "data:application/json;charset=x;base64,", "data:application/json;base64"]), r.chance(0.9) ? base64 : r.pick([base64.slice(1), base64.replace(/=+$/, ""), `${base64}=`, "", "=", "====", "QUI=", "QUJ=", "A-_A"]));
    const url = r.chance(0.4) ? inline() : r.pick(["a.js.map", "a.js.map", "maps/a.map", "/w/a.js.map", "missing.map", "../w/a.js.map", ""]);
    const files = [["/w/a.js", bytes(code(r, 8), r.chance(0.9) ? comment(r, url) : "")]];
    if (r.chance(0.9)) files.push(["/w/a.js.map", map]);
    if (r.chance(0.3)) files.push(["/w/maps/a.map", mapText(r, 0.05)]);
    for (const name of ["/w/a.ts", "/w/b.ts", "/w/A.ts", "/w/src/a.ts", "/w/src/b.ts", "/w/é.ts", "http://h/w/a.ts"]) if (r.chance(0.85)) files.push([name, code(r, 8)]);
    const places = Array.from({ length: 12 }, () => [r.pick(["/w/a.js", "/w/a.ts", "/w/a.ts", "/w/b.ts", "/w/A.ts", "/w/src/a.ts", "/w/src/b.ts", "/w/é.ts", "/w/none.ts"]), r.chance(0.95) ? r.below(r.chance(0.7) ? 15 : 80) : r.pick([-1, -5, 10000])]);
    if (r.chance(0.02)) files.shift();
    const ignoresCase = r.below(2);
    // Go can't read a map with a byte order mark, so few have one. A host may count the lines from the mark or from the first character after it.
    if (marks) for (const file of files) if (r.chance(file[0].endsWith(".map") ? 0.02 : 0.5)) file[1] = bytes("\ufeff", r.chance(0.3) ? file[1].subarray(0, file[1].findIndex((b) => b === 10 || b === 13) >>> 0) : file[1]);
    return [ignoresCase, marks ? r.below(2) : 0, "/w/a.js", files.length, ...files.flat(), ...places.flat()];
}

const NUMBERS = [0, 1, 2, 3, 5, 10, 31, 32, 33, 53, 63, 64, 100, 308, 1023, 1024, 1074, 0.5, 0.1, 1.5, 1 / 3, 2 ** 31, 2 ** 31 - 1, 2 ** 32, 2 ** 32 - 1, 2 ** 53, 2 ** 53 - 1, 2 ** 63, 2 ** 64, 1e21, 1e-7, 1.7976931348623157e308, 5e-324, 2.2250738585072014e-308, Infinity, NaN];
function number(r) {
    const word = Buffer.alloc(8);
    const any = () => {
        if (r.chance(0.5)) return r.pick(NUMBERS) * (r.chance(0.4) ? -1 : 1);
        if (r.chance(0.3)) return r.below(2 ** 40) / r.pick([1, 1, 7, 1024]) - 2 ** (30 + r.below(9));
        if (r.chance(0.5)) return (r.below(4000) - 2000) / r.pick([1, 2, 10, 97]);
        word.writeUInt32LE(r.below(2 ** 32), 0);
        word.writeUInt32LE(r.below(2 ** 32), 4);
        return word.readDoubleLE();
    };
    // Whole powers go another way than the rest.
    const whole = () => (r.below(r.pick([4, 12, 100, 100000])) + 2) * r.pick([1, 1, -1, 2 ** r.below(20)]);
    const base = whole();
    const pair = r.chance(0.3) ? [base, r.below(1100 / Math.log2(Math.abs(base))) + r.below(3)] : [any(), any()];
    return pair.map((n) => (word.writeDoubleBE(n), word.toString("hex")));
}

const NUMERALS = ["0", "00", "7", "12", "000123", "999999999999999", "9999999999999999", "123456789012345678", "1.5", ".5", "5.", "1e3", "1E-7", "+1", "-1", "-0", "- 1", "0x1F", "0b2", "0o17", "-0x1", "Infinity", "-Infinity", "+Infinity", "inf", "nan", "1_0", "1n", "", "a", "1e999", "1e", "\u0661"];
const SPACES = ["", "", "", " ", "\t", "\n", "\u00a0", "\ufeff", "\u0085", "\u200b", "\u2028", "\u3000", "\0", "\x1f", BAD[0]];
const numeral = (r) => bytes(r.pick(SPACES), r.chance(0.6) ? r.pick(NUMERALS) : Array.from({ length: 1 + r.below(20) }, () => r.below(10)).join(""), r.chance(0.1) ? r.pick([".", "e", "x", " 1", ":", "/"]) : "", r.pick(SPACES));

const BIGINTS = ["0", "00", "1", "7", "123", "0012", "9007199254740993", "340282366920938463463374607431768211455", "0x0", "0xFf", "0Xdeadbeefcafebabe0123456789", "0b0", "0b1011", "0B1", "0o0", "0o17", "0O777777777777777777777777"];
const bigInt = (r) => `${r.chance(0.4) ? "-" : ""}${r.chance(0.7) ? r.pick(BIGINTS) : Array.from({ length: 1 + r.below(40) }, () => r.below(10)).join("")}${r.chance(0.5) ? "n" : ""}`;

const LITERALS = ["0", "1", "2", "3", "7", "10", "31", "32", "33", "0.5", ".1", "1.", "1e3", "1e21", "1e-7", "1e308", "1e309", "5e-324", "0x10", "0b101", "0o17", "1_000", "4294967295", "2147483648", "9007199254740993", "0xffffffffffffffffff", "123456789012345680000"];
const PARTS = ["a", "b", " ", "", "é", "\u{1f600}", "\\n", "\\u0041", "\\u{1F600}", "\\ud83d", "\\ude00", "\\ud83d\\ude00", "\\x41", "\\\n", "\\0", "\\\\", "\\'", "\\`", "\\$", "1"];
const OPERATORS = ["+", "+", "+", "-", "*", "/", "%", "|", "&", "^", "<<", ">>", ">>>", "&&", "||", "??", ",", "==", "<", "="];
// For another fraction, Go's answer is not the same on each processor. The check `number` has those.
const POWERS = ["0", "1", "2", "3", "33", "1e3", "0.5", "-0.5", "-1", "-7", "Infinity", "NaN", "missing", "'2'"];
const ENTITIES = ["A", "B", "C", "x", "y", "E.A", "E.B", 'E["C"]', "E['A']", "F.A", "E[A]", "E[`A`]", "Infinity", "NaN", "-Infinity", "yes", "no", "big", "zero", "missing", "a.b.c", "x.y", "f().a", "this.x", "E?.A"];
const parts = (r) => many(r, 3, () => r.pick(PARTS)).join("");
function expression(r, depth) {
    const deeper = () => expression(r, depth + 1);
    if (depth > 4 || r.chance(0.25)) return oneOf(r, [() => r.pick(LITERALS), () => r.pick(LITERALS), () => `"${parts(r)}"`, () => `'${parts(r)}'`, () => `\`${parts(r)}\``, () => r.pick(ENTITIES), () => r.pick(ENTITIES)]);
    return oneOf(r, [
        ...Array(5).fill(() => `${deeper()} ${r.pick(OPERATORS)} ${deeper()}`),
        ...Array(3).fill(() => `(${deeper()})`),
        () => `((${deeper()}) ** (${r.pick(POWERS)}))`,
        ...Array(2).fill(() => `${r.pick(["-", "+", "~", "-", "~", "!", "++", "typeof "])}${r.chance(0.7) ? `(${deeper()})` : deeper()}`),
        ...Array(3).fill(() => `\`${parts(r)}${many(r, 3, () => `\${${deeper()}}${parts(r)}`).join("")}\``),
        () => r.pick([`(${deeper()} as any)`, `(<any>${deeper()})`, `(${deeper()})!`, `(${deeper()} satisfies number)`, `/** @type {number} */ (${deeper()})`, `(x = ${deeper()})`, `(1, ${deeper()})`, `f(${deeper()})`, `[${deeper()}]`, "null", "/x/", "10n", "true"]),
    ]);
}
function evaluate(r) {
    const list = (names) => names.map((name) => `${name}${r.chance(0.85) ? ` = ${expression(r, 0)}` : ""}`);
    const [first, second] = [list(["A", "B", "'C'", "D"]), list(["A", "C"])];
    return [`/w/a.${r.pick(["ts", "ts", "tsx", "js"])}`, `enum E { ${first.join(", ")} }\nenum F { ${second.join(", ")} }\nconst ${list(["x", "y", "z"]).join(", ")};\n`];
}

const TESTDATA = path.join(ROOT, "ts-ref/tsc/testdata");
const baselines = () => ["compiler", "conformance"].flatMap((name) => [...walk(path.join(TESTDATA, "baselines/reference", name), (file) => file.endsWith(".js.map"))]).sort();
/// A baseline can have several maps, one in each line that starts with "{".
const baselineMappings = () => baselines().flatMap((file) => read(file).split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line).mappings));
const cases = () => ["compiler", "conformance"].flatMap((name) => [...walk(path.join(TESTDATA, "tests/cases", name))]).sort();

/// The questions of each check: `count` of them, or what a list has.
const CHECKS = {
    generate: (r, count) => Array.from({ length: count }, () => generate(r)),
    decode: (r, count) => Array.from({ length: count }, () => [broken(r)]),
    "decode baselines": () => baselineMappings().map((text) => [text]),
    lines: (r, count) => Array.from({ length: count }, () => [bytes(code(r, 5), r.chance(0.8) ? comment(r, r.pick(["a.map", "é", "a b", "data:x", "", " a.map"])) : "")]),
    mapper: (r, count) => Array.from({ length: count }, () => mapper(r)),
    number: (r, count) => Array.from({ length: count * 5 }, () => number(r)),
    parse: (r, count) => Array.from({ length: count }, () => [numeral(r)]),
    bigint: (r, count) => Array.from({ length: count }, () => [bigInt(r), bigInt(r)]),
    evaluate: (r, count) => Array.from({ length: count }, () => evaluate(r)),
    file: () => cases().map((file) => [file]),
    "mapper marks": (r, count) => Array.from({ length: count }, () => mapper(r, true)),
};

/// `nodebuilder/types.go` has a constant for each bit of the node builder, which nothing here asks. So their names and values are compared as text.
function compareFlags() {
    const go = [...read(path.join(ROOT, "ts-ref/tsc/internal/nodebuilder/types.go")).matchAll(/^\t((?:Internal)?Flags)(\w+)\s+\1 = (.*)$/gm)].map(([, type, name, value]) => `${type}.${name} = ${value.replaceAll(/\bFlags(?=[A-Z])/g, "Flags.")}`);
    const blood = [...read(path.join(ROOT, "blood/nodebuilder/types.blood")).matchAll(/^pub const (\w+\.\w+): u32 = (.*(?:\n +\|.*|(?<=\|)\n.*)*)$/gm)].map(([, name, value]) => `${name} = ${value.replaceAll(/\s+/g, " ")}`);
    const wrong = go.filter((line, i) => line !== blood[i]);
    console.log(`flags: ${go.length - wrong.length}/${go.length} identical`);
    requireValue(go.length > 0 && go.length === blood.length && wrong.length === 0, `the flags of the node builder differ from Go: ${wrong[0]}`);
}

const show = (hex) => JSON.stringify(Buffer.from(hex, "hex").toString()).slice(0, 1500);
const decode = (word) => word.replace(/=(\S*)/, (_, list) => `=${list.split(",").map(show)}`);

/// Go fuses `a * b + c` on arm64 and not on amd64, so its logarithm can end in other bits there. Blood gives the answer of arm64 on every processor.
/// Go's `**` asks for the logarithm only of a finite base above 0, and if the exponent has a fraction and is not 0.5 or -0.5. So only then the last bits may
/// differ on another processor. An error in the last bit of the logarithm grows with the number that `Exp` gets, and so does the limit here. For a base
/// below 2^-1022, Go's logarithm for amd64 is wrong, so there the answer can be any number.
function isSame(question, go, blood) {
    if (go === blood) return true;
    const name = "exponentiate=";
    const bits = (hex) => BigInt(`0x${Buffer.from(hex, "hex")}`);
    const isClose = (x, y) => {
        if (![x, y].every((word) => word.startsWith(name) && word !== name + NAN)) return false;
        const [base, exponent] = question.split(" ").slice(1, 3).map((hex) => toNumber(bits(hex)));
        if (!(base > 0 && base < Infinity && Number.isFinite(exponent)) || Number.isInteger(exponent) || Math.abs(exponent) === 0.5) return false;
        const [p, q] = [x, y].map((word) => bits(word.slice(name.length)));
        const fraction = Math.abs(exponent) % 1;
        const limit = BigInt(4 + Math.ceil(4 * Math.min(fraction, 1 - fraction) * Math.abs(Math.log(base))));
        return base < 2 ** -1022 || (p - q <= limit && q - p <= limit);
    };
    const [a, b] = [go, blood ?? ""].map((line) => line.split(" "));
    return a.length === b.length && a.every((word, i) => word === b[i] || isClose(word, b[i]));
}
const toNumber = (bits) => new Float64Array(BigUint64Array.of(bits).buffer)[0];
const NAN = Buffer.from("NaN").toString("hex");

main(() => {
    const { count, seed, only } = args("Compares source maps and constant expressions in the Blood version with Go.", { count: 20000, seed: 1, only: null });
    const go = buildGo("sourcemap", ["main.go"]);
    const blood = buildBlood("tsrs-blood-sourcemap", "oracle.sourcemap");
    const isFused = run(["go", "env", "GOARCH"]).stdout.trim() === "arm64";
    let different = 0;
    compareFlags();
    for (const [name, make] of Object.entries(CHECKS)) {
        if (only && !only.split(",").includes(name)) continue;
        // Each check has numbers of its own, so `--only` asks what a whole run asks.
        const lines = make(random(seed * 100 + Object.keys(CHECKS).indexOf(name)), count).map((question) => [name.split(" ")[0], ...question.map((arg) => bytes(arg).toString("hex"))].join(" "));
        const file = path.join(ROOT, `target/blood-oracle/sourcemap-${name.replace(" ", "-")}.txt`);
        write(file, `${lines.join("\n")}\n`);
        // From the file and not from this process: a large input through a pipe can stall on macOS.
        const answers = (program) => {
            const input = fs.openSync(file);
            const { stdout } = run([program], { stdio: [input, "pipe", "pipe"] });
            fs.closeSync(input);
            return stdout.split("\n");
        };
        const [expected, found] = [answers(go), answers(blood)];
        requireValue(lines.length > 0 && expected.length === lines.length + 1, `${name}: Go answered ${expected.length - 1} of ${lines.length} questions`);
        const wrong = lines.map((_, i) => i).filter((i) => (isFused ? expected[i] !== found[i] : !isSame(lines[i], expected[i], found[i])));
        const values = expected.reduce((sum, line) => sum + line.split(" ").length - 1, 0);
        console.log(`${name}: ${lines.length - wrong.length}/${lines.length} identical, ${values} answers`);
        for (const i of wrong.slice(0, 5)) {
            const [a, b] = [expected[i], found[i] ?? ""].map((line) => line.split(" "));
            const at = a.findIndex((word, j) => word !== b[j]);
            console.log(`=== ${lines[i].split(" ").slice(1).map(show).join(" ")}\n  Go:    ${decode(a[at])}\n  Blood: ${decode(b[at] ?? "(nothing)")}`);
        }
        different += wrong.length;
    }
    requireValue(different === 0, `${different} answers differ from Go`);
});
