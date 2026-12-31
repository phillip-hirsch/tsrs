// Random cases for tools/oracle/contentmapper/blood.mjs: span maps, answers of a mapper, frames of messages, JSON, texts and identities. All of them are
// made right first, and then many get a mistake. Every case is small, since the span map is asked about every pair of positions.
import { random } from "../../lib/cli.mjs";
import { table } from "./scenarios.mjs";

const LETTERS = [..."aab\n (", "\u00e9", "\u20ac", "\ud83d\ude00"];
const FEATURES = [0, 1, 2, 4, 256, 2048, 1048575, 1048574, 3];
const utf8 = (text) => Buffer.byteLength(text);
const utf16 = (text) => text.length;

/// A virtual text for `original`, with its mappings. `length` counts in the encoding of the positions.
function mapped(next, original, length) {
    const letters = [...original];
    const at = (n) => length(letters.slice(0, n).join(""));
    const tuples = [];
    let text = "";
    const count = next.int(0, 4);
    for (let i = 0; i < count; i++) {
        if (next() < 0.5) text += Array.from({ length: next.int(1, 2) }, () => next.choice(LETTERS)).join("");
        const start = next.int(0, letters.length);
        const end = next.int(start, Math.min(letters.length, start + 5));
        const kind = next.choice([0, 0, 0, 1, 1, 2]);
        const part = kind === 0 ? letters.slice(start, end).join("") : Array.from({ length: next.int(0, 3) }, () => next.choice(LETTERS)).join("");
        tuples.push([length(text), length(text + part), at(start), at(end), kind, ...(next() < 0.6 ? [next.choice(FEATURES)] : [])]);
        text += part;
    }
    if (next() < 0.5) text += next.choice(LETTERS);
    return { text, mappings: tuples };
}

function mistake(next, tuples) {
    if (!tuples.length) return;
    const tuple = next.choice(tuples);
    const i = next.int(0, tuple.length - 1);
    next.choice([() => (tuple[i] += next.choice([-1, 1, 2])), () => (tuple[i] = next.choice([-1, 0, 3, 100, 2147483647, -2147483648])), () => tuple.pop(), () => tuple.push(1), () => next.shuffle(tuples), () => tuples.push([...tuple]), () => ([tuple[0], tuple[1]] = [tuple[1], tuple[0]])])();
}

const original = (next, most) => Array.from({ length: next.int(0, most) }, () => next.choice(LETTERS)).join("");

function spanmap(seed) {
    const next = random(seed);
    const text = original(next, 9);
    const { text: virtual, mappings } = mapped(next, text, utf8);
    if (next() < 0.3) mistake(next, mappings);
    return { name: `spanmap ${seed}`, kind: "spanmap", tuples: mappings, virtual, original: text, features: next.sample(FEATURES, 2) };
}

// ── Answers of a mapper ───────────────────────────────────────────────────────

const near = (next, n) => Math.max(0, n + (next() < 0.1 ? next.choice([-1, 1]) : 0));

function output(next, text, encoding) {
    const length = encoding === "utf-8" ? utf8 : utf16;
    const result = { ...mapped(next, text, length), extension: next.choice([".ts", ".ts", ".tsx", ".js", ".d.ts", ".json", ".mts"]) };
    if (next() < 0.1) mistake(next, result.mappings);
    const letters = [...text];
    const virtual = [...result.text];
    const place = (list) => {
        const start = next.int(0, list.length);
        return [start, next.int(start, list.length)].map((n) => near(next, length(list.slice(0, n).join(""))));
    };
    if (next() < 0.4) {
        const unused = Array.from({ length: next.int(0, 2) }, (_, i) => ({ code: i, messageText: `unused ${i}` }));
        const directives = Array.from({ length: next.int(0, 3) }, () => {
            const [start, end] = place(letters);
            const policy = next.int(0, unused.length ? 1 : 0);
            return [start, end - start, ...place(virtual), policy, ...(policy && (unused.length > 1 || next() < 0.3) ? [next.int(0, unused.length - 1)] : [])];
        });
        if (next() < 0.7) directives.sort((a, b) => a[2] - b[2]);
        result.diagnosticDirectives = { unusedExpectDirectiveDiagnostics: unused, directives };
    }
    if (next() < 0.2) delete result.mappings;
    return { result, place: () => place(letters) };
}

function transforms(seed, count, encoding) {
    const next = random(seed);
    const texts = Array.from({ length: count }, () => original(next, 12));
    const results = texts.map((text) => {
        const { result, place } = output(next, text, encoding);
        if (next() < 0.3) result.diagnostics = Array.from({ length: next.int(1, 2) }, (_, i) => (([start, end]) => ({ messageText: `m${i}`, start, length: end - start, code: i }))(place()));
        if (next() < 0.3) result.supplemental = Array.from({ length: next.int(1, 2) }, () => output(next, text, encoding).result);
        return result;
    });
    return table(`random answers ${seed}, ${encoding}`, results, (i) => texts[i], { encoding, op: next() < 0.5 ? "parse" : "transform" });
}

// ── Messages ──────────────────────────────────────────────────────────────────

const latin1 = (text) => Buffer.from(text).toString("latin1");

function edited(next, text, most) {
    for (let i = next.int(0, most); i > 0; i--) {
        const at = next.int(0, text.length);
        const end = Math.min(text.length, at + next.int(1, 4));
        const extra = next.choice(["{", "}", "[", "]", ",", ":", '"', "\\", "\\u", "\\ud800", "0", "-", ".5", "e9", "null", "true", " ", "\n", "\t", "\x00", "\x01", "\xff", "\xc3", "\xed\xa0\x80", "\xef\xbb\xbf", "1e400", "/", "'", latin1("\u00e9")]);
        text = next.choice([() => text.slice(0, at) + text.slice(end), () => text.slice(0, at) + extra + text.slice(at), () => text.slice(0, at) + extra + text.slice(end), () => text.slice(0, at), () => text.slice(0, at) + text.slice(at, end) + text.slice(at)])();
    }
    return text;
}

function framing(seed) {
    const next = random(seed);
    let text = "";
    for (let i = next.int(1, 4); i > 0; i--) {
        const body = latin1(original(next, next() < 0.1 ? 2000 : 10)) || "x";
        const length = next() < 0.15 ? next.choice([0, -1, body.length + 1, Math.max(1, body.length - 1), 70000, "", " 7 ", "07", "x"]) : body.length;
        const headers = [`Content-Length: ${length}`];
        if (next() < 0.2) headers.push(next.choice(["Content-Type: a", "content-length: 3", "a:b:c", "", "no colon", "Content-Length : 4", "Content-Length:4"]));
        text += next.shuffle(headers).map((h) => h + (next() < 0.03 ? "\n" : "\r\n")).join("") + (next() < 0.03 ? "\n" : "\r\n") + body;
    }
    if (next() < 0.2) text = edited(next, text, 2);
    const pieces = [];
    for (let at = 0; at < text.length; ) {
        const size = next() < 0.5 ? next.int(1, 5) : next.int(1, 9000);
        pieces.push(text.slice(at, at + size));
        at += size;
        if (pieces.length > 400) {
            pieces.push(text.slice(at));
            break;
        }
    }
    return { name: `framing ${seed}`, kind: "framing", pieces };
}

const VALUES = ["1", "0", "-1", "1.0", "1e2", "2147483648", "9223372036854775808", "-0", '"a"', '""', '"\\u00e9\\n"', "null", "true", "{}", "[]", '{"a":1,"a":2}', "[1,[2]]", '" "'];
const repeated = (next, list) => (next() < 0.06 ? [...list, next.choice(list)] : list);
const object = (next, members) => `{${repeated(next, next.sample(members, next.int(1, members.length))).map(([name, values]) => `${next() < 0.1 ? " " : ""}"${name}"${next() < 0.05 ? " " : ""}:${next() < 0.75 ? next.choice(values) : next.choice(VALUES)}`).join(next() < 0.05 ? ", " : ",")}}`;

function message(next) {
    const error = object(next, [["code", ["1", "-32601"]], ["message", ['"m"']], ["data", VALUES]]);
    return object(next, [["jsonrpc", ['"2.0"', '"2.0"', '"2.0"', '"2.0"', '"1.0"']], ["id", ["1", '"a"', "null"]], ["method", ['"transform"']], ["params", VALUES], ["result", VALUES], ["error", [error, error, "null"]], ["more", VALUES]]);
}

function result(next) {
    const mappings = '[[0,1,0,1,0],[1,2,1,2,1,3]]';
    const directives = '{"unusedExpectDirectiveDiagnostics":[{"code":1,"messageText":"u"}],"directives":[[0,1,0,1,1,0],[1,1,1,2,0]]}';
    const watched = '["/a","/b"]';
    const diagnostics = '[{"path":["a",0],"messageText":"m","code":1}]';
    return next.choice([
        () => object(next, [["positionEncoding", ['"utf-8"', '"utf-16"']], ["diagnosticSource", ['"m"']], ["more", VALUES]]),
        () => object(next, [["configIdentity", ['"a"']], ["watchedFiles", [watched]], ["optionDiagnostics", [diagnostics]], ["more", VALUES]]),
        () => object(next, [["text", ['"a"', '"\\ud83d\\ude00"']], ["extension", ['".ts"']], ["mappings", [mappings]], ["diagnosticDirectives", [directives]], ["diagnostics", ['[{"messageText":"m","start":0,"length":1,"code":2}]']], ["supplemental", [`[{"text":"b","extension":".js","mappings":${mappings}}]`]]]),
    ])();
}

const texts = (name, kind, make) => (seed) => {
    const next = random(seed);
    return { name: `${name} ${seed}`, kind, texts: Array.from({ length: 10 }, () => make(next)) };
};

const plain = (next) => edited(next, latin1(original(next, next() < 0.05 ? 700 : 40)) + (next() < 0.2 ? next.choice(["\u007f", "\u0080", "\u2028", "\ufeff", "\u0301", "\u00ad", "\ue000", "\u{10ffff}", "\u0378"].map(latin1)) : ""), 2);

// ── Identities ────────────────────────────────────────────────────────────────

const OPTIONS = { strict: ["true", "false", "null"], jsx: ['"react-jsx"', '"preserve"'], target: ['"es2020"', '"esnext"'], module: ['"nodenext"', '"commonjs"'], moduleResolution: ['"bundler"'], lib: ['["es2020","dom"]', "[]"], paths: ['{"b":["./x"],"a":["y","z"]}', "{}"], types: ['["node"]', "[]", '["*"]'], outDir: ['"./out"', '"/abs"'], jsxImportSource: ['"\u00e9<&>"'], maxNodeModuleJsDepth: ["0", "3"], rootDirs: ['["a","../b"]'], customConditions: ['["x"]'], newLine: ['"lf"'], plugins: ['[{"name":"x"}]'], noEmit: ["true"], composite: ["true"], moduleDetection: ['"force"'] };

function identity(seed) {
    const next = random(seed);
    const name = () => next.choice(["", "vue", "a/b", "@s/c", "\u00e9", 'q"', "a b", "a@1", "a\u0000b"]);
    const mappers = Array.from({ length: 4 }, () => ({
        package: name(), name: name(), version: next.choice(["", "1.0.0", "2"]), contribution: next.choice(["", "", "vue-ext"]), exec: ["node"], dir: next.choice(["", "/p/node_modules/x"]), dynamic: next() < 0.5,
        options: next.choice(["", "{}", '{ "a" : 1 }', "null", '{"b":[1,2]}']), declared: next.choice([undefined, [], next.sample([...Object.keys(OPTIONS), "bogus", "", "Strict"], 5), ["strict", "strict"]]),
        include: next.choice([undefined, [], ["**/*.vue", "x"]]), outputExtensions: next.choice([undefined, {}, { ".vue": ".vue.js", ".a": ".js" }]),
    }));
    const projects = Array.from({ length: 2 }, () => ({ config: "", mappers: [0, 1, 2, 3], compilerOptions: `{${next.sample(Object.keys(OPTIONS), next.int(0, 7)).map((key) => `"${key}":${next.choice(OPTIONS[key])}`).join(",")}}` }));
    return { name: `identity ${seed}`, kind: "identity", mappers, projects };
}

/// The groups of random scenarios, each with its share of `count`.
export function randomGroups(seed, count) {
    const make = (one, share, offset) => Array.from({ length: Math.ceil(count * share) }, (_, i) => one(seed * 1_000_000 + offset + i));
    return {
        "span maps": make(spanmap, 1, 0),
        frames: make(framing, 1, 100_000),
        messages: make(texts("messages", "message", (next) => edited(next, latin1(message(next)), next() < 0.5 ? 0 : 2)), 0.5, 200_000),
        results: make(texts("results", "results", (next) => edited(next, latin1(result(next)), next() < 0.6 ? 0 : 2)), 0.5, 300_000),
        texts: make(texts("texts", "text", plain), 0.2, 400_000),
        identities: make(identity, 0.2, 500_000),
    };
}

/// Random answers of real mappers, 100 files for each process.
export const randomTransforms = (seed, count) => Array.from({ length: Math.ceil(count / 100) }, (_, i) => transforms(seed * 1_000_000 + 600_000 + i, 100, i % 2 ? "utf-16" : "utf-8"));
