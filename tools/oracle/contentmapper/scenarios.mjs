// Scenarios with real mappers for tools/oracle/contentmapper/blood.mjs. The cases come from Go's host_test.go and hostimpl.go: everything that a
// mapper can do right or wrong. Most mappers are child.mjs with a plan; the others are Go's own test mappers, which main.go serves.
import path from "node:path";
import { ROOT } from "../../lib/cli.mjs";

const CHILD = path.join(ROOT, "tools/oracle/contentmapper/child.mjs");
const OK = { positionEncoding: "utf-8", diagnosticSource: "mapper" };

export const mapper = (plan, more = {}) => ({ package: "p", name: "mapper", version: "1.0.0", exec: [process.execPath, CHILD, JSON.stringify(plan)], ...more });
const project = (mappers = [0], more = {}) => ({ config: "/repo/tsconfig.json", mappers, ...more });
const transform = (n = 0, content = "const a = 1;\n", more = {}) => ({ op: "transform", file: `/repo/${n}.vue`, content, ...more });
const open = (slot = 0, spec = 0) => ({ op: "project", slot, spec });
const op = (name, more = {}) => ({ op: name, ...more });

/// One mapper and one project. `code` is what the mapper ends with before it answers `initialize`. A second file shows in which state the first one left the mapper.
const one = (name, plan, more = {}) => ({
    name, kind: "host", mappers: [mapper(plan, more.mapper)], projects: [project([0], more.project)], logger: more.logger, code: more.code,
    steps: [open(), ...(more.steps ?? [transform(0), transform(1)]), op("close"), ...(more.after ?? [])],
});

const framed = (text) => `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`;
const answer = (result) => `{"jsonrpc":"2.0","id":$ID,"result":${JSON.stringify(result)}}`;

// ── Initialize ────────────────────────────────────────────────────────────────

const INITIALIZE_RESULTS = {
    empty: "{}", null: "null", list: "[]", text: '"x"', number: "5", true: "true",
    utf32: '{"positionEncoding":"utf-32","diagnosticSource":"m"}', "no encoding": '{"diagnosticSource":"m"}', "no source": '{"positionEncoding":"utf-8"}',
    "encoding of the wrong type": '{"positionEncoding":1,"diagnosticSource":"m"}', "source null": '{"positionEncoding":"utf-8","diagnosticSource":null}',
    "source of the wrong type": '{"positionEncoding":"utf-8","diagnosticSource":["m"]}', "unknown members": '{"positionEncoding":"utf-16","diagnosticSource":"m","more":{"a":[1,{}]}}',
    "a member twice": '{"positionEncoding":"utf-8","diagnosticSource":"m","positionEncoding":"utf-16"}', "other case": '{"PositionEncoding":"utf-8","diagnosticSource":"m"}',
    "encoding in capitals": '{"positionEncoding":"UTF-8","diagnosticSource":"m"}',
};
const SOURCES = ["", " ", "\u00a0\t", "ts", "TS", "d.ts", "json", "tsx", "mjs", "typescript", "TypeScript", "tsc", "TSC", "T\u017fC", " ts ", "ts2", "vue", "\u00e9\ud83d\ude00", "a\u0000b", "K"];

/// Answers to `initialize` as text. After each of them comes the right answer, unless it stops the connection.
const RAW = {
    "broken JSON": framed("{"), "broken JSON 2": framed('{"jsonrpc":"2.0","id":$ID,"result":{]}'), "not JSON": framed("hello"), "two values": framed('{"jsonrpc":"2.0","method":"x"} {}'),
    "a list": framed("[]"), "null": framed("null"), "a text": framed('"x"'), "an empty object": framed("{}"), "only spaces": framed("  "),
    "another id": framed('{"jsonrpc":"2.0","id":99,"result":{}}'), "id as text": framed('{"jsonrpc":"2.0","id":"1","result":{}}'), "id null": framed('{"jsonrpc":"2.0","id":null,"result":{}}'),
    "id of the wrong type": framed('{"jsonrpc":"2.0","id":[1],"result":{}}'), "id with a fraction": framed('{"jsonrpc":"2.0","id":1.5,"result":{}}'), "id is too large": framed('{"jsonrpc":"2.0","id":99999999999,"result":{}}'),
    "no id": framed('{"jsonrpc":"2.0","result":{}}'), notification: framed('{"jsonrpc":"2.0","method":"progress","params":{"a":1}}'), "notification without params": framed('{"jsonrpc":"2.0","method":""}'),
    "unknown request": framed('{"jsonrpc":"2.0","id":7,"method":"readFile","params":["/a"]}'), "request with an id as text": framed('{"jsonrpc":"2.0","id":"a","method":"getServerTiming"}'),
    "a known request": framed('{"jsonrpc":"2.0","id":8,"method":"getServerTiming"}'), "the other known request": framed('{"jsonrpc":"2.0","id":9,"method":"resetServerTiming"}'),
    "no version": framed('{"id":$ID,"result":{}}'), "another version": framed('{"jsonrpc":"1.0","id":$ID,"result":{}}'), "version of the wrong type": framed('{"jsonrpc":2,"id":$ID,"result":{}}'),
    "no header": '{"jsonrpc":"2.0"}\n', "a line before the header": `hello\n${framed("{}")}`, "a line with a colon": `note: hello\r\n${framed('{"jsonrpc":"2.0","method":"x"}')}`,
    "a header in small letters": 'content-length: 5\r\n\r\n"abc"', "no length": "Content-Type: x\r\n\r\n", "length 0": "Content-Length: 0\r\n\r\n", "length below 0": "Content-Length: -5\r\n\r\n",
    "length is text": "Content-Length: five\r\n\r\n", "length is empty": "Content-Length:\r\n\r\n", "length with a sign": 'Content-Length: +5\r\n\r\n"abc"', "length too large for 64 bits": "Content-Length: 99999999999999999999\r\n\r\n",
    "length in hex": "Content-Length: 0x10\r\n\r\n", "length with an underscore": "Content-Length: 1_0\r\n\r\n", "length too short": `Content-Length: 5\r\n\r\n${answer(OK)}`, "two lengths": 'Content-Length: 3\r\nContent-Length: 30\r\n\r\n{"jsonrpc":"2.0","method":"x"}',
    "only line feeds": 'Content-Length: 5\n\n"abc"', "bytes that are not text": "\x00\xff\xfe\x01\n",
};

/// The mapper prints this and ends. What Go says then depends on which half came first, so there is only one answer in time.
const UNFINISHED = { "half a header": "Content-Le", "a header without an end": "Content-Length: 10\r\n", "half a message": 'Content-Length: 100\r\n\r\n{"json', "no message": "Content-Length: 100\r\n\r\n", "a large length": "Content-Length: 50000000\r\n\r\n{" };

function initialize() {
    const list = [];
    for (const [name, result] of Object.entries(INITIALIZE_RESULTS)) list.push(one(`initialize gives ${name}`, { initialize: [{ result }] }));
    for (const source of SOURCES) list.push(one(`diagnostic source ${JSON.stringify(source)}`, { initialize: [{ result: { ...OK, diagnosticSource: source } }] }, { steps: [transform(0)] }));
    for (const [name, error] of Object.entries({ usual: { code: -32000, message: "no licence" }, empty: { code: 1, message: "" }, "with data": { code: -1, message: "a\nb \"c\" \u00e9", data: { a: [1] } }, incomplete: {}, "of the wrong type": "no", null: null }))
        list.push(one(`initialize fails: ${name}`, { initialize: [{ error }] }));
    for (const [name, raw] of Object.entries(RAW)) list.push(one(`initialize prints ${name}`, { initialize: [{ raw, latin1: name.startsWith("bytes") }, { sleep: 30 }, { result: OK }] }, { logger: name.length % 2 === 0, after: name.length % 2 === 0 ? [op("closeHost"), op("log")] : [] }));
    for (const [name, raw] of Object.entries(UNFINISHED)) {
        list.push(one(`initialize prints ${name} and closes`, { initialize: [{ raw }, { close: "stdout" }] }));
        list.push(one(`transform prints ${name} and closes`, { transform: [{ raw }, { close: "stdout" }] }));
    }
    for (const code of [0, 1, 3, 255]) {
        list.push(one(`exits at once with ${code}`, { start: [{ exit: code }] }, { code }));
        list.push(one(`exits during initialize with ${code}`, { initialize: [{ exit: code }] }, { code }));
    }
    for (const signal of ["SIGKILL", "SIGTERM", "SIGSEGV"]) list.push(one(`ends during initialize with ${signal}`, { initialize: [{ signal }] }, { steps: [transform(0)], code: -1 }));
    list.push(one("closes stdout at once", { start: [{ close: "stdout" }], endless: true }));
    list.push(one("closes stdin at once, then ends", { start: [{ close: "stdin" }, { exit: 4 }] }, { code: 4 }));
    list.push(one("answers slowly", { initialize: [{ sleep: 700 }, { result: OK }], transform: [[{ sleep: 300 }, { result: { text: "a", extension: ".ts" } }], [{ result: { text: "b", extension: ".ts" } }]] }));
    for (const last of ["initialize", "openProject", "transform"]) list.push(one(`closes stdin at ${last} and goes on`, { last, endless: true }));
    list.push(one("closes stdin while a long text comes", { last: "openProject", endless: true }, { steps: [transform(0, "a".repeat(1000), { repeat: 300 })] }));
    list.push(one("ends right after initialize", { initialize: [{ result: OK }, { exit: 0 }] }, { steps: [op("sleep", { ms: 100 }), transform(0), transform(1)] }));
    return list;
}

// ── Requests ──────────────────────────────────────────────────────────────────

const WRONG_TRANSFORMS = ["{}", "null", "[]", "5", '{"text":1}', '{"text":"a"}', '{"text":"a","extension":""}', '{"text":"a","extension":".coffee"}', '{"text":"a","extension":"ts"}', '{"text":"a","extension":".TS"}', '{"text":"a","extension":".d.ts"}', '{"text":"a","extension":".json"}', '{"text":"a","extension":null}'];
/// Go takes 10,000 levels of nesting. The message and the result are two of them.
const nested = (count, inner = "", [open, close] = ["[", "]"]) => `{"text":"a","extension":".ts","extra":${open.repeat(count)}${inner}${close.repeat(count)}}`;
const DEEP = [9_997, 9_998, 9_999, 10_000, 20_000].flatMap((count) => [nested(count), nested(count, "", ['{"a":[', "]}"]).replaceAll("[]", "[1]"), nested(count, "tru")]);
/// Answers for the text "directive\nsource"; the ones from host_test.go come first.
const DIRECTIVES = [
    ["virtual source", [{ code: 2578, messageText: "Unused framework directive." }], [[0, 9, 8, 14, 1]]],
    ["virtual source", [{ code: 1, messageText: "first" }, { code: 2, messageText: "second" }], [[0, 9, 8, 14, 1, 1]]],
    ["x", [{ code: 0, messageText: "" }], [[-1, 0, 0, 0, 0]]], ["x", [], [[0, 0, -1, 0, 0]]], ["x", [], [[0, 0, 0, 0, 2]]], ["x", [], [[0, 0, 0, 0, 1]]], ["x", [{}, {}], [[0, 0, 0, 0, 1]]], ["x", [{}], [[99, 0, 0, 0, 1]]],
    ["x", [], [[0, 0, 99, 0, 0]]], ["abc", [], [[0, 0, 0, 2, 0], [0, 0, 1, 3, 0]]], ["abc", [], [[0, 1, 2, 3, 0], [1, 1, 0, 2, 0]]], ["abc", [], [[0, 1, 0, 1, 0], [1, 1, 1, 2, 0], [2, 1, 1, 1, 0]]],
    ["abc", [{}], [[0, 1, 0, 1, 1, 1]]], ["abc", [{}], [[0, 1, 0, 1, 1, -1]]], ["abc", [{}, {}], [[0, 1, 0, 1, 0, 1]]], ["abc", [{}], [[0, 1, 0, 1, 0, 0]]], ["abc", [], [[0, 1, 0, 1]]], ["abc", [], [[0, 1, 0, 1, 0, 0, 0]]],
    ["abc", [], [[0, 1, 0, "1", 0]]], ["abc", [], [[0, 1.5, 0, 1, 0]]], ["abc", [], [[0, 1, 0, 1, 256]]], ["abc", [], [[0, 1, 0, 1, -1]]], ["abc", [], [[0, 1, 0, 1, null]]], ["abc", [], [null]], ["abc", [], [{}]], ["abc", [{}], [[0, 1, 0, 1, 1, null]]],
    ["abc", [], [[0, 5, 2, 1, 0]]], ["abc", [], [[5, -2, 0, 1, 0]]], ["abc", null, null], ["abc", [{ code: "1" }], []], ["abc", [{ code: 3000000000 }], []], ["abc", [], [[9223372036854775807n, 1, 0, 1, 0]]], ["abc", [], [[0, 1, 0, 9007199254740993n, 0]]],
].map(([text, unused, directives]) => `{"text":${JSON.stringify(text)},"extension":".ts","diagnosticDirectives":{"unusedExpectDirectiveDiagnostics":${JSON.stringify(unused)},"directives":${JSON.stringify(directives, (_, v) => (typeof v === "bigint" ? `big${v}` : v)).replace(/"big(\d+)"/g, "$1")}}}`);
/// Mappings for the text "abcde" and mappings of supplemental files.
const MAPPINGS = [[[0, 1, 0, 1]], [[0, 1, 0, 1, 0]], [[0, 1, 0, 1, 0, 0]], [[0, 5, 0, 5, 0, 1048575]], [[0, 5, 0, 5, 0, 1048576]], [[0, 5, 0, 5, 0, -1]], [[0, 5, 0, 5, 3]], [[0, 5, 0, 4, 0]], [[0, 5, 0, 4, 1]], [[0, 5, 0, 4, 2]], [[2, 1, 0, 1, 1]], [[0, 1, 2, 1, 1]], [[-1, 1, 0, 1, 1]], [[0, 6, 0, 5, 1]], [[0, 5, 0, 6, 1]], [[0, 2, 0, 2, 0], [1, 3, 1, 3, 0]], [[2, 3, 2, 3, 0], [0, 1, 0, 1, 0]], [[0, 0, 0, 0, 0]], [[0, 0, 0, 0, 1]], [[0, 2, 2, 4, 0]], [[0, 1, 0, 1, 0], [1, 2, 0, 1, 0]], [[0, 1, 0, 1, 0, 1, 2]], [[]], null, [null], [["0", 1, 0, 1, 0]], [[0.5, 1, 0, 1, 0]], [[0, 3000000000, 0, 1, 0]], {}]
    .flatMap((mappings) => {
        const output = { text: "abcde", extension: ".ts", mappings };
        return [output, { text: "abcde", extension: ".ts", supplemental: [output] }];
    });
const MORE = [
    { text: "export {};", extension: ".ts", supplemental: [{ text: "export {};", extension: "" }] }, { text: "export {};", extension: ".ts", supplemental: [{ text: "export {};", extension: ".coffee" }] },
    { text: "a", extension: ".tsx", supplemental: [{ text: "declare const b: 1;", extension: ".d.ts" }, { text: "let c;", extension: ".js" }, { text: "{}", extension: ".json" }] }, { text: "let c;", extension: ".ts", supplemental: [{ text: "b", extension: ".ts" }, { text: "d", extension: ".ts" }] },
    { text: "abcde", extension: ".ts", supplemental: [null] }, { text: "abcde", extension: ".ts", supplemental: {} }, { text: "abcde", extension: ".ts", supplemental: null, diagnostics: null }, { text: "a", extension: ".ts", supplemental: [{ text: "abcde", extension: ".ts", diagnosticDirectives: { directives: [[0, 0, 9, 9, 0]], unusedExpectDirectiveDiagnostics: [] } }] },
    ...[[0, 5], [5, 0], [9, 0], [-1, 2], [2, -1], [0, 99], [4, 2], [2147483648, 1], [1, 9007199254740991]].map(([start, length]) => ({ text: "a", extension: ".ts", diagnostics: [{ messageText: "m", start, length, code: 5 }] })),
    { text: "a", extension: ".ts", diagnostics: [{}] }, { text: "a", extension: ".ts", diagnostics: [{ start: "1" }] }, { text: "a", extension: ".ts", diagnostics: [{ code: 2.5 }] }, { text: "a", extension: ".ts", diagnostics: [{ messageText: "a\nb\u2028", start: 1, length: 1, code: -7 }, { messageText: "", start: 0, length: 0, code: 0 }] },
];

/// `table` says where the results go. Several files share one process, so many results cost little.
export const table = (name, results, content, more = {}) => ({
    name, kind: "host", table: results.map((r) => (typeof r === "string" ? r : JSON.stringify(r))), mappers: [{ ...mapper({}), plan: { initialize: [{ result: { ...OK, positionEncoding: more.encoding ?? "utf-8" } }], transform: [{ table: "$TABLE" }] } }], projects: [project([0], { compilerOptions: more.compilerOptions })],
    steps: [open(), op("parallel", { steps: results.map((_, i) => transform(i, typeof content === "function" ? content(i) : content, { op: more.op ?? (i % 2 ? "transform" : "parse"), jsx: i % 3 === 0, force: i % 5 === 0 })) }), op("close")],
});

const TRANSFORM_ERRORS = { usual: { code: -32000, message: "syntax error" }, empty: { code: 0, message: "" }, "with data": { code: -32603, message: "x\n\"y\"", data: "z" }, "with a large code": { code: 2147483648, message: "x" }, "of the wrong type": 5, null: null };

function requests() {
    const list = [];
    for (const operation of ["transform", "parse"]) {
        list.push(table(`wrong results, ${operation}`, WRONG_TRANSFORMS, "const a = 1;", { op: operation }));
        list.push(table(`directives, ${operation}`, DIRECTIVES, "directive\nsource", { op: operation }));
        list.push(table(`mappings, ${operation}`, MAPPINGS, "abcde", { op: operation }));
        list.push(table(`supplemental files and diagnostics, ${operation}`, MORE, "abcde", { op: operation }));
    }
    DEEP.forEach((result, i) => list.push(one(`transform gives deep nesting ${i}`, { transform: [{ raw: framed(`{"jsonrpc":"2.0","id":$ID,"result":${result}}`) }, { sleep: 30 }] })));
    for (const [name, error] of Object.entries(TRANSFORM_ERRORS)) for (const method of ["transform", "openProject", "closeProject"]) list.push(one(`${method} fails: ${name}`, { [method]: [{ error }] }));
    for (const [name, raw] of Object.entries(RAW)) list.push(one(`transform prints ${name}`, { transform: [{ raw, latin1: name.startsWith("bytes") }, { sleep: 20 }, { result: { text: "a", extension: ".ts" } }] }, { steps: [transform(0), transform(1)] }));
    for (const method of ["openProject", "transform", "closeProject"]) {
        list.push(one(`exits during ${method}`, { [method]: [{ exit: 7 }] }, { steps: [transform(0), op("sleep", { ms: 50 }), transform(1)] }));
        list.push(one(`exits after ${method}`, { [method]: [{ result: method === "transform" ? { text: "a", extension: ".ts" } : {} }, { exit: 0 }] }, { steps: [transform(0), op("sleep", { ms: 100 }), transform(1)] }));
        list.push(one(`closes stdout during ${method}`, { [method]: [{ close: "stdout" }], endless: true }));
        list.push(one(`closes stdin after ${method}`, { [method]: [{ result: method === "transform" ? { text: "a", extension: ".ts" } : {} }, { sleep: 20 }, { close: "stdin" }, { exit: 0 }] }, { steps: [transform(0), op("sleep", { ms: 150 }), transform(1)] }));
    }
    list.push(one("both a result and an error", { transform: [{ frame: '{"jsonrpc":"2.0","id":$ID,"result":{"text":"a","extension":".ts"},"error":{"code":1,"message":"m"}}' }] }));
    list.push(one("neither a result nor an error", { transform: [{ frame: '{"jsonrpc":"2.0","id":$ID}' }] }));
    list.push(one("result null", { transform: [{ frame: '{"jsonrpc":"2.0","id":$ID,"result":null}' }], openProject: [{ frame: '{"jsonrpc":"2.0","id":$ID,"result":null}' }] }));
    list.push(one("an answer twice", { transform: [{ result: { text: "a", extension: ".ts" } }, { result: { text: "b", extension: ".ts" } }] }));
    const [first, second] = ['{"jsonrpc":"2.0","id":$ID,"result":', '{"text":"abc","extension":".ts"}}  '];
    const header = `Content-Length: ${(first + second).replace("$ID", "3").length}\r\n\r\n`;
    list.push(one("a message in many pieces", { transform: [...header].map((raw) => ({ raw })).concat([{ sleep: 20 }, { raw: first }, { sleep: 20 }, { raw: second }]) }));
    for (const count of [8, 40]) list.push({ name: `${count} answers in reverse order`, kind: "host", mappers: [mapper({ transform: [{ hold: count }] })], projects: [project()], steps: [open(), op("identity"), op("during", { ms: 0, steps: Array.from({ length: count }, (_, i) => transform(i, `const a${i} = ${i};`)) }), op("close")] });
    // Each text is larger than a pipe, so all but the first wait until the mapper reads.
    const large = (count) => Array.from({ length: count }, (_, i) => transform(i, `const a${i} = "${i}";\n`, { repeat: 15000 }));
    const together = (name, actions, more = {}) => list.push({ name: `large texts at once: ${name}`, kind: "host", mappers: [mapper({ transform: actions, endless: more.endless })], projects: [project()], steps: [open(), op("identity"), op("during", { ms: more.ms ?? 0, steps: large(8), then: more.then }), op("close")] });
    together("answers in reverse order", [{ hold: 8 }]);
    together("a mapper that asks, too", [{ raw: RAW["unknown request"], times: 50 }, { sleep: 3 }, { result: '{"text":$CONTENT,"extension":".ts"}' }]);
    together("a mapper that reads slowly", [{ block: 40 }, { result: '{"text":$CONTENT,"extension":".ts"}' }]);
    together("a mapper that ends", [[{ block: 200 }, { exit: 7 }]]);
    // Go waits until the mapper has read all of them.
    together("the host ends", [{ block: 1000 }], { endless: true, ms: 300, then: [op("closeHost"), transform(9)] });
    for (const repeat of [70, 4000, 60000]) list.push(one(`${repeat} lines`, {}, { steps: [transform(0, "const text = \"\u00e9 \ud83d\ude00\"; // a line\n", { repeat }), transform(1, "let x = 1 // a line\n", { repeat, op: "parse" })] }));
    list.push(one("texts that JSON escapes", {}, { steps: ["\u0000\u0001\u001f\u007f\u0080", "\"\\/\b\f\n\r\t", "\u2028\u2029<>&", "\ufffd\ud83d\ude00\ufeff", ""].map((content, i) => transform(i, content, { op: i % 2 ? "parse" : "transform" })) }));
    list.push(one("bytes that are not text", {}, { steps: ["\u00ff\u00fe", "a\u00c3(\u00ed\u00a0\u0080)\u00e9", "let a = '\u00c3\u00a9\u00e2\u0082';\n"].flatMap((content, i) => ["transform", "parse"].map((name) => transform(i, content, { op: name, bytes: true }))) }));
    list.push(one("much on stderr", { start: [{ stderr: "a line of a mapper that says too much\n", times: 20000 }], transform: [{ stderr: "x".repeat(65536), times: 20 }, { result: { text: "a", extension: ".ts" } }] }));
    list.push(one("ignores the end of input", { endless: true }));
    list.push(one("a grandchild keeps the pipes", { start: [{ grandchild: 4000 }] }));
    list.push(one("a grandchild keeps the pipes of a mapper that ends", { start: [{ grandchild: 1500 }], transform: [{ exit: 2 }] }, { steps: [transform(0)] }));
    return list;
}

// ── Projects and hosts ────────────────────────────────────────────────────────

const everything = [transform(0), op("identity"), op("identities"), op("watched"), op("diagnostics"), op("refresh"), op("identity"), op("watched"), transform(1)];
const OPEN_RESULTS = {
    "an identity": { configIdentity: "a" }, "files": { configIdentity: "a", watchedFiles: ["/x/a.json", "/y"] }, "relative files": { configIdentity: "a", watchedFiles: ["/x", "x/a.json"] }, "an empty file": { configIdentity: "a", watchedFiles: [""] },
    "files of other systems": { configIdentity: "a", watchedFiles: ["c:/x/../a.json", "//server/share", "\\x", "/a//b/./c"] }, "only files": { watchedFiles: ["/x"] }, nothing: {}, null: null, "wrong files": { configIdentity: "a", watchedFiles: [1] }, "wrong identity": { configIdentity: 1 }, "a list": [],
    "option diagnostics": { configIdentity: "a", optionDiagnostics: [{ path: ["plugins", 0, "name"], messageText: "Option 'name'\nrequires", code: 123 }, { path: [], messageText: "", code: -1 }, { path: null, messageText: "x", code: 0 }, {}] },
    ...Object.fromEntries([-1, 1.5, 1e2, 99999999999, null, true, {}, [1], "\u00e9\"", ""].map((segment) => [`a path with ${JSON.stringify(segment)}`, { configIdentity: "a", optionDiagnostics: [{ path: ["a", segment], messageText: "m", code: 1 }] }])),
    "a wrong diagnostic": { configIdentity: "a", optionDiagnostics: [{ path: "a", messageText: "m", code: 1 }] },
};

function projects(serve) {
    const list = [];
    for (const dynamic of [true, false]) for (const [name, result] of Object.entries(OPEN_RESULTS)) list.push(one(`openProject gives ${name}${dynamic ? "" : ", static"}`, { openProject: [{ result }] }, { mapper: { dynamic, options: '{"a":1}' }, steps: everything }));
    list.push(one("identities that change", { openProject: [[{ result: { configIdentity: "a", watchedFiles: ["/a"] } }], [{ result: { configIdentity: "b", watchedFiles: ["/b"] } }], [{ error: { code: 1, message: "third" } }], [{ result: { configIdentity: "d" } }]] }, { mapper: { dynamic: true }, steps: [...everything, op("refresh"), op("identity"), transform(2), op("refresh"), op("identity"), transform(3)] }));
    list.push(one("closeProject fails in a refresh", { closeProject: [{ error: { code: 1, message: "no" } }] }, { mapper: { dynamic: true }, steps: [op("refresh"), op("refresh"), transform(0)] }));

    const dynamic = (i, more = {}) => mapper({}, { name: `dynamic ${i}`, package: `p${i}`, dynamic: true, exec: serve("dynamic-verbatim-mapper"), ...more });
    const many = {
        name: "several projects and mappers", kind: "host",
        mappers: [dynamic(0), dynamic(1, { options: '{"plugins":[{"name":1}]}' }), mapper({}, { name: "static", exec: serve("verbatim-mapper") }), dynamic(0, { package: "q", options: '{"b":2}' }), mapper({ initialize: [{ exit: 3 }] }, { name: "broken" }), mapper({}, { name: "static", exec: serve("verbatim-mapper") })],
        projects: [project([0, 1, 2]), project([2, 1, 0]), project([3, 0], { config: "/repo/b/tsconfig.json", compilerOptions: '{"target":"es2020","jsx":"react-jsx"}' }), project([4, 2], { config: "/repo/c/tsconfig.json" }), project([], { config: "/repo/d/tsconfig.json" }), project([0, 1, 2]), project([2, 5], { config: "/repo/e/tsconfig.json" })],
    };
    const both = (slot, mappers, file = 0) => mappers.map((m) => transform(file + m, `let a${m} = ${slot};`, { slot, mapper: m, op: (m + slot) % 2 ? "parse" : "transform" }));
    const questions = (slot) => ["identities", "watched", "diagnostics"].map((name) => op(name, { slot }));
    const all = [0, 1, 2, 3, 4, 5].flatMap((slot) => both(slot, [0, 1, 2, 3]).concat(["identities", "watched"].map((name) => op(name, { slot }))));
    // What `diagnostics` knows depends on which projects are open.
    const asked = [0, 1, 2, 3, 4, 5].flatMap(questions);
    list.push({ ...many, steps: [...[0, 1, 2, 3, 4, 5].map((i) => open(i, i)), op("parallel", { steps: all }), ...asked, op("timings"), op("refresh", { slot: 0 }), op("refresh", { slot: 3 }), op("refresh", { slot: 4 }), op("parallel", { steps: all }), ...asked, ...[5, 0, 1, 3, 4, 2].flatMap((slot) => [op("close", { slot }), op("timings")])] });
    list.push({ ...many, name: "a project twice", steps: [open(0), open(1), op("parallel", { steps: [...both(0, [0, 1, 2]), ...both(1, [0, 1, 2])] }), op("close", { slot: 0 }), ...both(1, [0]), op("close", { slot: 0 }), op("close", { slot: 1 }), ...both(1, [0]), ...questions(1), op("refresh", { slot: 1 }), op("timings")] });
    list.push({ ...many, name: "two equal mappers in a project", steps: [open(0, 6), ...both(0, [0, 1]), op("identities"), op("close"), op("timings")] });
    list.push({ ...many, name: "leases", steps: [op("acquire", { slot: 0, mappers: [2, 0] }), op("direct", { mapper: 2, file: "/x", content: "y" }), op("timings"), op("direct", { mapper: 2, file: "/x", content: "y" }), op("timings"), op("acquire", { slot: 1, mappers: [2] }), op("release", { slot: 0 }), op("direct", { mapper: 2, file: "/x", content: "y" }), op("release", { slot: 1 }), op("direct", { mapper: 2, file: "/x", content: "y" }), op("timings"), op("direct", { mapper: 4, file: "/x", content: "y" }), op("direct", { mapper: 3, file: "/x", content: "y" })] });
    list.push({ ...many, name: "after the end of the host", steps: [open(0), open(2, 2), ...both(0, [0, 1, 2]), op("closeHost"), ...both(0, [0, 1, 2, 3]), ...questions(0), op("identity"), op("identity", { slot: 2 }), op("refresh"), op("close"), op("close", { slot: 2 }), open(3, 1), op("closeHost"), op("timings")] });
    const localized = (more) => ({ ...mapper({}), exec: [process.execPath, CHILD, JSON.stringify({ initialize: [{ stderr: "start\n" }, { result: OK }] })], ...more });
    list.push({ name: "locales", kind: "host", locale: "de", logger: true, mappers: [localized({}), localized({ name: "second", dynamic: false })], projects: [project([0, 1])], steps: [open(), transform(0), op("locale", { locale: "de" }), transform(1), op("locale", { locale: "pt-BR" }), op("parallel", { steps: [transform(2), op("identities")] }), transform(3, "x", { mapper: 1 }), op("locale", { locale: "" }), op("locale", { locale: "zh-CN" }), op("identity"), transform(4), op("close"), op("closeHost"), op("log")] });
    list.push({ name: "options for the mapper", kind: "host", logger: true, mappers: [mapper({}, { options: '{ "a": [1,  2], "b": "\\u00e9" }', declared: ["jsx", "strict", "paths", "bogus", "target"] }), mapper({}, { name: "second", options: "null", declared: [] }), mapper({}, { name: "third", options: '{"a":1,"b":[ ]}', declared: ["bogus"] })], projects: [0, 1, 2].map((m) => project([m], { compilerOptions: '{"jsx":"preserve","strict":true,"paths":{"b":["./x"],"a":["y"]},"target":"es2022"}' })), steps: [open(), open(1, 1), open(2, 2), ...[0, 1, 2].flatMap((slot) => both(slot, [0])), op("close"), op("close", { slot: 2 }), op("close", { slot: 1 }), op("closeHost"), op("log")] });

    for (const options of ["null", " {\n}", "[ ]", '""', '" "', "[null]", "0", "false"]) list.push({ ...one(`options ${options}`, {}, { logger: true, mapper: { options }, steps: [transform(0)], after: [op("closeHost"), op("log")] }) });

    // Something ends while requests run.
    const slow = (ms) => mapper({ transform: [{ sleep: ms }, { result: { text: "a", extension: ".ts" } }], endless: true });
    const running = (count, slot = 0) => Array.from({ length: count }, (_, i) => transform(i, "a", { slot }));
    list.push({ name: "the host ends while requests run", kind: "host", mappers: [mapper({ transform: [], endless: true })], projects: [project()], steps: [open(), op("identity"), op("during", { ms: 200, steps: running(6), then: [op("closeHost"), transform(9), op("identity"), op("close")] })] });
    list.push({ name: "the host ends while a mapper starts", kind: "host", mappers: [mapper({ initialize: [], endless: true })], projects: [project()], steps: [open(), op("during", { ms: 300, steps: running(1), then: [op("closeHost")] }), op("close")] });
    list.push({ name: "the locale changes while requests run", kind: "host", mappers: [slow(400)], projects: [project()], steps: [open(), op("identity"), op("during", { ms: 100, steps: running(4), then: [op("locale", { locale: "fr" }), transform(9)] }), op("timings"), op("close")] });
    list.push({ name: "a project closes while requests run", kind: "host", mappers: [slow(400)], projects: [project()], steps: [open(), open(1), op("identity"), op("during", { ms: 100, steps: running(4), then: [op("close", { slot: 1 }), transform(9)] }), op("close"), op("timings")] });
    list.push({ name: "a mapper ends while requests run", kind: "host", mappers: [mapper({ transform: [[], [], [], [{ sleep: 100 }, { exit: 1 }]] })], projects: [project()], steps: [open(), op("identity"), op("during", { ms: 300, steps: running(4), then: [transform(9)] }), op("close")] });
    return list;
}

// ── The start of a process ────────────────────────────────────────────────────

/// `files` has programs that the driver wrote: without a right to execute, without a first line that says what they are, and so on.
function starts(files) {
    const list = [];
    const about = (name, what, more = {}) => list.push(one(`${name}: ${what}`, { transform: [{ about: what }] }, { ...more, steps: [transform(0)] }));
    const node = process.execPath;
    for (const what of ["cwd", "pwd", "env"]) for (const [name, dir] of Object.entries({ "no directory": "", "a directory": files.dir, "a link": files.link })) about(name, what, { mapper: { dir } });
    for (const args of [["a", "", "b c", "\u00e9\n\"'$x\\"], ["--", "*", "~"]]) list.push({ ...one(`arguments ${JSON.stringify(args)}`, {}, { steps: [transform(0)], mapper: { exec: [node, CHILD, JSON.stringify({ transform: [{ about: "argv" }] }), ...args] } }) });
    const commands = {
        nothing: [], "an empty name": [""], "no such file": ["/no/such/mapper"], "no such name": ["no-such-mapper-in-path"], "no such file in the directory": ["./mapper"], "not executable": [files.plain], "not executable, in the directory": ["./plain"], "a directory": [files.dir], "a directory in the directory": ["./sub"],
        "an empty program": [files.empty], "not a program": [files.garbage], "no first line": [files.script], "no such interpreter": [files.interpreter], "a program in the directory": ["./good"], "a name that is only in the directory": ["good"], "a path without a dot": ["sub/good"], "a name with a zero": ["a\u0000b"], "an argument with a zero": [node, "a\u0000b"], "too many arguments": [node, "a".repeat(3 << 20)], node: ["node", CHILD, "{}"],
    };
    for (const [name, exec] of Object.entries(commands)) list.push(one(`command: ${name}`, {}, { steps: [transform(0), transform(1)], mapper: { exec, dir: files.dir } }));
    for (const [name, dir] of Object.entries({ "does not exist": "/no/such/directory", "is a file": files.plain })) for (const exec of [[node, CHILD, "{}"], ["./good"], ["/no/such/mapper"]]) list.push(one(`the directory ${name}: ${exec[0].split("/").pop()}`, {}, { steps: [transform(0)], mapper: { exec, dir } }));
    // Other mappers run at the same time, and none of them may get the pipes of another.
    list.push({ name: "pipes of other mappers", kind: "host", mappers: Array.from({ length: 5 }, (_, i) => mapper({ transform: [{ about: "pipes" }] }, { name: `m${i}` })), projects: [project([0, 1, 2, 3, 4])], steps: [open(), op("parallel", { steps: [0, 1, 2, 3, 4].map((m) => transform(m, "a", { mapper: m })) }), op("close")] });
    return list;
}

// ── Logs ──────────────────────────────────────────────────────────────────────

function logs() {
    const logged = (name, plan, more = {}) => one(`log: ${name}`, plan, { logger: true, ...more, after: [op("closeHost"), op("log")] });
    return [
        logged("usual", {}), logged("errors", { openProject: [{ error: { code: 5, message: "a\n\"b\"" } }], transform: [{ error: { code: 1, message: "x" } }] }), logged("stderr", { start: [{ stderr: "one\ntwo\r\n\n  three\nno end" }], transform: [{ stderr: " of a line\nx\u0000\n" }, { result: { text: "a", extension: ".ts" } }] }),
        logged("a long line on stderr", { start: [{ stderr: "x".repeat(50000), times: 4 }, { stderr: "\nend" }] }), logged("requests of the mapper", { transform: [{ raw: RAW["unknown request"] }, { sleep: 50 }, { raw: RAW.notification }, { result: { text: "\u00e9", extension: ".ts" } }] }),
        logged("a name", {}, { mapper: { name: "", package: "", version: "" } }), logged("a name with a line feed", {}, { mapper: { name: "a\nb", contribution: "c" } }), logged("exits", { transform: [{ exit: 1 }] }), logged("does not start", {}, { mapper: { exec: ["/no/such/mapper"] } }),
    ];
}

/// Go's mappers for its tests, each with all the texts.
function testMappers(serve) {
    const names = ["compiler-test", "verbatim", "module-verbatim", "format-verbatim", "dynamic-verbatim", "diagnostic-code-collision", "failing", "synthesizing", "component", "duplicate", "lisp", "supplemental", "supplemental-diagnostics", "supplemental-globals", "supplemental-module", "prefixed-supplemental", "unmapped-folding", "hoisting", "duplicate-projection"];
    const invalid = ["invalid-range", "original-range-out-of-bounds", "virtual-range-out-of-bounds", "invalid-policy", "ignore-with-unused-diagnostic", "expect-without-unused-diagnostic", "invalid-unused-diagnostic-index", "overlap"];
    const texts = ["", "value", "foo", "export const foo = 1; // \u00e9\ud83d\ude00\n", '(+ 1 2 "oops")\n', "<script lang=\"ts\">\n import a from \"a\";\nimport b from 'b';\n\nconst x = a + b;</script>\n<p>{{ x + 1 }}</p>\n<component name=\"Thing\">", "<script>let \u00e9 = 1</script>{{ \u00e9.a }} {{", "<script", "module.exports = 1; // cjs\n",
        "const a = #{version};\n// @box-ignore\nlet b: string = 1;\n  // @box-expect-error: Nothing wrong here\nlet c = #{jsx};\nlet d = #{open\n", "// @box-expect-error: one\nlet b = 1;\n// @box-expect-error: two\nlet c = 2;", "// @box-ext: .tsx\nconst a = <div/>;", "function first() {\n  return 1;\n}\nfunction second() {\n return 2 }\nfunction third() {}\n", ...invalid.map((name) => `// @box-invalid-directive: ${name}\nlet a = 1;\n`)];
    const files = ["a", "hover-fallback", "hover-concat", "signature-fallback", "rename-conflict", "folding-disabled", "formatting-split", "formatting-overlap", "folding-duplicate", "codelens-duplicate"];
    return names.map((name) => ({
        name: `Go's mapper ${name}`, kind: "host", mappers: [mapper({}, { name, exec: serve(`${name}-mapper`), dynamic: name.startsWith("dynamic"), options: '{"version":"2","jsx":[1]}' })], projects: [project([0], { compilerOptions: '{"jsx":"react-jsx","module":"nodenext"}' })],
        steps: [open(), op("parallel", { steps: texts.flatMap((content, i) => files.slice(0, i > 0 && i < 6 || i === 12 ? files.length : 1).map((file) => ({ ...transform(0, content, { op: "parse", jsx: i % 2 === 0, force: i % 3 === 0 }), file: `/repo/${file}-${i}.vue` }))) }), op("identity"), op("diagnostics"), op("close")],
    }));
}

export const hostGroups = (serve, files) => ({ initialize: initialize(), requests: requests(), projects: projects(serve), starts: starts(files), logs: logs(), "Go's test mappers": testMappers(serve) });

/// Here Go waits its 5 seconds, so these run at the same time as Go's.
export const slowScenarios = () => [
    one("never answers initialize", { initialize: [], endless: true }),
    one("prints half an answer to initialize", { initialize: [{ raw: 'Content-Length: 100\r\n\r\n{"json' }], endless: true }, { steps: [transform(0)] }),
    one("prints headers without end", { initialize: [{ flood: "stdout" }] }, { steps: [transform(0)] }),
    one("prints to stderr without end", { initialize: [{ flood: "stderr" }] }, { steps: [transform(0)] }),
];

/// Go would hang or panic here, so only the answers of Blood are looked at. `within` is the time in seconds.
export const ownScenarios = () => [
    { ...one("never answers closeProject", { closeProject: [], endless: true }, { steps: [transform(0)] }), within: 13, expect: /^close error\|context deadline exceeded$/m },
    { ...one("a length of 4 TB", { transform: [{ raw: "Content-Length: 4398046511104\r\n\r\n{" }], endless: true }, { steps: [transform(0), transform(1)] }), within: 3, expect: /message too long\n[^]*^transform error[^]*message too long$/m },
    { ...one("a length of 2^63 - 1", { initialize: [{ raw: "Content-Length: 9223372036854775807\r\n\r\n{" }], endless: true }, { steps: [transform(0)] }), within: 3, expect: /message too long$/m },
    { ...one("a header of 3 MB", { transform: [{ raw: "x".repeat(3000), times: 1000 }], endless: true }, { steps: [transform(0)] }), within: 5, expect: /line too long$/m },
];
