// Projects with content mappers for tools/oracle/program/blood.mjs. The mappers are real processes: the Go program serves them (mapper.go). The first
// line of a mapped file says what its mapper makes of it. Mappers that fail by themselves are the subject of tools/oracle/contentmapper; this is about
// what a program does with the answers.
import fs from "node:fs";
import path from "node:path";
import { random, ROOT as REPOSITORY } from "../../lib/cli.mjs";
import { withMarks } from "../blood.mjs";

/// The files are in memory, but a mapper runs in the folder of its package, so these folders exist on the disk too.
const ROOT = path.join(REPOSITORY, "target/blood-oracle/program/mapped");
const PACKAGES = { mapper: `${ROOT}/node_modules/mapper`, other: `${ROOT}/node_modules/@s/other`, near: `${ROOT}/lib/node_modules/mapper` };

/// A mapped file: what its mapper makes of it, and its TypeScript.
const file = (plan, ...lines) => [`#${JSON.stringify(plan)}`, ...lines, ""].join("\n");
const some = (r, chance) => r() < chance;

/// The package.json of a mapper. `plan` is for the process, `more` for the manifest.
const manifest = (go, plan = {}, more = {}, name = "mapper") => JSON.stringify({ name, version: "1.0.0", typescript: { contentMapper: { exec: [go, "mapper", JSON.stringify(plan)], ...more } } });
const config = (options = {}, more = {}) => JSON.stringify({ compilerOptions: { target: "esnext", module: "esnext", moduleResolution: "bundler", ...options }, contentMappers: [{ package: "mapper", extensions: [".box"] }], ...more }, null, 1);

/// `files` are relative to `ROOT`.
const scenario = (name, files, more = {}) => ({
    name, cwd: ROOT, caseSensitive: true, smallLibs: true, config: `${ROOT}/tsconfig.json`, args: ["--runExternalCode"], ...more,
    files: Object.fromEntries(Object.entries(files).map(([file, text]) => [`${ROOT}/${file}`, text])),
    ...(more.edits ? { edits: more.edits.map(([file, text]) => ({ path: `${ROOT}/${file}`, text })) } : {}),
});

const VALUE = "export const v = 1;";
/// What a mapper can give for one file. Each stands in a program of its own, with a file that imports it and one more mapped file.
const ANSWERS = {
    plain: file({}, VALUE),
    "no first line": `${VALUE}\n`,
    empty: "",
    "text before it": file({ text: "import './b';\nimport './nothing';\n" }, VALUE, 'import x from "./missing";'),
    "nothing of the original": file({ synth: true, text: "export const made = 1; import './b';" }, "<html>"),
    "no mappings but text": file({ mappings: [] }, VALUE),
    "syntax errors": file({ text: "let = ;\n" }, "let = ;", "class {"),
    "errors in what the mapper added only": file({ text: "let = ;\n" }, VALUE),
    "bind errors": file({}, "let a = 1; let a = 2; export { a };"),
    references: file({}, '/// <reference path="./b.ts" />', '/// <reference types="node" />', '/// <reference lib="dom" />', '/// <reference path="./gone.ts" />', VALUE),
    "a check directive": file({ extension: ".js" }, "// @ts-check", VALUE),
    "the usual directives": file({}, "// @ts-ignore", 'import "./gone";', "// @ts-expect-error", VALUE),
    "jsx": file({ extension: ".tsx" }, "export const v = <div/>;"),
    "js": file({ extension: ".js" }, "const b = require('./b'); module.exports = b;"),
    "jsx in js": file({ extension: ".jsx" }, "export const v = <div/>;"),
    "mts": file({ extension: ".mts" }, VALUE), "cts": file({ extension: ".cts" }, 'import b = require("./b"); export = b;'), "mjs": file({ extension: ".mjs" }, VALUE), "cjs": file({ extension: ".cjs" }, "exports.v = 1;"),
    "json": file({ extension: ".json" }, '{ "a": 1 }'), "d.ts": file({ extension: ".d.ts" }, "export declare const v: number;"), "d.mts": file({ extension: ".d.mts" }, "export declare const v: number;"),
    "no extension": file({ extension: "" }, VALUE), "an unknown extension": file({ extension: ".vue" }, VALUE), "its own extension": file({ extension: ".box" }, VALUE), "extension without a dot": file({ extension: "ts" }, VALUE),
    "diagnostics": file({ diagnostics: [{ messageText: "First", start: 0, length: 3, code: 5 }, { messageText: "Second \u00e9", start: 9, length: 1000, code: -2 }] }, VALUE),
    "diagnostics and syntax errors": file({ diagnostics: [{ messageText: "First", start: 20, length: 3, code: 5 }] }, "let = ;", VALUE),
    "directives": file({ directives: { unusedExpectDirectiveDiagnostics: [{ code: 9, messageText: "unused" }], directives: [[0, 3, 0, 5, 1], [0, 0, 6, 8, 0]] } }, VALUE),
    "directives that overlap": file({ directives: { unusedExpectDirectiveDiagnostics: [], directives: [[0, 0, 0, 5, 0], [0, 0, 3, 8, 0]] } }, VALUE),
    "directive with an invalid range": file({ directives: { unusedExpectDirectiveDiagnostics: [], directives: [[0, 0, 9, 5, 0]] } }, VALUE),
    "directive with an invalid policy": file({ directives: { unusedExpectDirectiveDiagnostics: [], directives: [[0, 0, 0, 5, 7]] } }, VALUE),
    "directive without its diagnostic": file({ directives: { unusedExpectDirectiveDiagnostics: [], directives: [[0, 0, 0, 5, 1]] } }, VALUE),
    "directive with an invalid diagnostic": file({ directives: { unusedExpectDirectiveDiagnostics: [{ code: 9, messageText: "unused" }], directives: [[0, 0, 0, 5, 1, 4]] } }, VALUE),
    "directive of a supplemental file": file({ supplemental: [{ synth: true, text: "var s;" }, { synth: true, text: "var s;", directives: { unusedExpectDirectiveDiagnostics: [], directives: [[0, 0, 9, 5, 0]] } }] }, VALUE),
    "mappings that overlap": file({ mappings: [[0, 5, 0, 5, 0], [3, 5, 3, 5, 0]] }, VALUE), "mapping out of bounds": file({ mappings: [[0, 5, 5000, 5, 0]] }, VALUE),
    "mapping beyond the new text": file({ mappings: [[5000, 5, 0, 5, 0]] }, VALUE), "mapping that differs": file({ mappings: [[0, 5, 1, 5, 0]] }, VALUE), "mapping of an unknown kind": file({ mappings: [[0, 5, 0, 5, 77]] }, VALUE),
    "mapping with unknown features": file({ mappings: [[0, 5, 0, 7, 1, 4096]] }, VALUE), "mapping with too few numbers": file({ mappings: [[0, 5]] }, VALUE),
    "an error": file({ error: "it broke" }, VALUE), "the wrong type": file({ result: 5 }, VALUE), "null": file({ result: null }, VALUE), "an empty answer": file({ result: {} }, VALUE), "text of the wrong type": file({ result: { text: 5, extension: ".ts" } }, VALUE),
    "the mapper ends": file({ exit: true }, VALUE),
    "a supplemental file": file({ supplemental: [{ synth: true, text: "declare var more: string; import './b';" }] }, VALUE),
    "three supplemental files": file({ supplemental: [{ extension: ".mts" }, { text: "let = ;\n" }, { synth: true, text: "{}", extension: ".json" }] }, VALUE),
    "supplemental files with an error": file({ supplemental: [{ extension: ".vue" }] }, VALUE), "supplemental file with a wrong mapping": file({ supplemental: [{}, { mappings: [[0, 5, 5000, 5, 0]] }] }, VALUE),
};

const PLANS = {
    "utf-16": [{ encoding: "utf-16" }], "ends at once": [{ exit: true }], "initialize fails": [{ initialize: { positionEncoding: "utf-8", diagnosticSource: "" } }], "an encoding nobody knows": [{ initialize: { positionEncoding: "utf-9", diagnosticSource: "m" } }],
    "initialize gives text": [{ initialize: "x" }], "a reserved source": [{ source: "ts" }], "openProject fails": [{ openError: "no" }], "openProject gives a list": [{ openProject: [] }],
    "an identity that is not allowed": [{ openProject: { configIdentity: "x" } }], "watched files that are not allowed": [{ openProject: { watchedFiles: ["/a"] } }],
    "dynamic": [{ openProject: { configIdentity: "x", watchedFiles: ["/a/b.json"] } }, { dynamicConfig: true }], "dynamic without an identity": [{}, { dynamicConfig: true }], "dynamic with a relative file": [{ openProject: { configIdentity: "x", watchedFiles: ["b.json"] } }, { dynamicConfig: true }],
    "options that it does not like": [{ openProject: { optionDiagnostics: [{ path: ["a", "b", 1], messageText: "Bad option", code: 3 }, { path: ["none"], messageText: "No option", code: 4 }, { path: [], messageText: "All options", code: 5 }] } }],
    "options of the compiler": [{}, { compilerOptions: ["target", "jsx", "nothing"] }], "own extensions": [{}, { extensions: [".box", ".crate"], outputExtensions: { ".box": ".js" } }],
};

function basics(go) {
    const list = [];
    const main = 'import { v } from "./a.box";\nimport c from "./c.box";\nimport d from "./gone.box";\n';
    const base = { "node_modules/mapper/package.json": manifest(go), "tsconfig.json": config(), "src/main.ts": main, "src/b.ts": "export default 1;\n", "src/c.box": file({}, 'import "./b";', VALUE), "node_modules/@types/node/index.d.ts": "declare var node: 1;\n" };
    for (const [name, text] of Object.entries(ANSWERS)) {
        const files = { ...base, "src/a.box": text };
        // A process that has ended takes other requests with it, so nothing else is asked at the same time.
        if (name === "the mapper ends") files["src/c.box"] = "";
        if (name !== "the mapper ends") list.push(scenario(`answer: ${name}`, files, { edits: [["src/a.box", `${text} `], ["src/b.ts", "export default 2;\n"], ["src/a.box", file({ text: "import './b';" }, VALUE)]] }));
        else list.push(scenario(`answer: ${name}`, { ...files, "src/main.ts": 'import "./a.box";\n', "tsconfig.json": config({}, { files: ["src/main.ts"] }) }));
        list.push(scenario(`answer with allowJs: ${name}`, { ...files, "tsconfig.json": config({ allowJs: true, checkJs: true, jsx: "react-jsx", resolveJsonModule: true, declaration: true, outDir: "dist" }, name === "the mapper ends" ? { files: ["src/a.box"] } : {}), "src/type.json": "{}" }));
    }
    for (const [name, [plan, more]] of Object.entries(PLANS)) {
        const files = { ...base, "node_modules/mapper/package.json": manifest(go, plan, more), "src/a.box": file({ text: "/* \u00e9\ud83d\ude00 */" }, "// \u00e9\ud83d\ude00", VALUE), "src/d.crate": file({}, VALUE) };
        list.push(scenario(`mapper: ${name}`, files, { edits: [["src/a.box", file({}, "export const v = 2;")]] }));
        list.push(scenario(`mapper with options: ${name}`, { ...files, "tsconfig.json": config({ jsx: "preserve" }, { contentMappers: [{ package: "mapper", options: { a: { b: [1, 2] }, c: null }, include: ["src/a.*", "src/*.crate"] }] }) }));
    }
    list.push(scenario("edits that only change the extension", { ...base, "src/a.box": file({}, VALUE) }, { edits: [".tsx", ".mts", ".cts", ".js", ".ts"].map((extension) => ["src/a.box", file({ extension }, VALUE)]) }));
    const failing = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`src/f${i}.box`, file({ error: "no" }, VALUE)]));
    const imports = (count) => Array.from({ length: count }, (_, i) => `import "./f${i}.box";`).join("\n");
    list.push(scenario("too many failures", { ...base, ...failing, "src/main.ts": `${imports(8)}\n${main}`, "src/a.box": VALUE }));
    list.push(scenario("four failures", { ...base, ...failing, "src/main.ts": `${imports(4)}\n${main}`, "src/a.box": VALUE, "tsconfig.json": config({}, { files: ["src/main.ts"] }) }));
    list.push(scenario("failures below other files", { ...base, ...failing, "src/main.ts": 'import "./x"; import "./f7.box"; import "./f6.box";', "src/x.ts": imports(6), "src/a.box": VALUE, "tsconfig.json": config({}, { files: ["src/main.ts", "src/a.box", "src/c.box"] }) }, { edits: [["src/f0.box", file({}, VALUE)]] }));
    const slow = Object.fromEntries(Object.entries(failing).map(([name, text], i) => [name, i % 2 ? text : file({ sleep: 30 - i * 4, error: "no" }, VALUE)]));
    list.push(scenario("failures that take their time", { ...base, ...slow, "src/main.ts": `import "./c.box"; ${imports(8)}`, "src/a.box": VALUE, "tsconfig.json": config({}, { files: ["src/main.ts"] }) }));
    const extra = file({ supplemental: [{ extension: ".mts" }, { extension: ".ts" }] }, VALUE);
    for (const taken of ["src/a.box.0.ts", "src/a.box.ts", "src/a.box.1.ts", "src/a.box.d.ts", "src/a.box.0.mts", "src/a.box.__supplemental0.ts"]) list.push(scenario(`a file with the name of an output: ${taken}`, { ...base, "src/a.box": extra, [taken]: "export const own = 1;\n" }));
    for (const [name, options] of Object.entries({ declaration: { declaration: true }, composite: { composite: true, outDir: "dist" }, outDir: { outDir: "dist", rootDir: "src" }, noEmit: { noEmit: true }, nodenext: { module: "nodenext", moduleResolution: "nodenext", declaration: true }, isolatedModules: { isolatedModules: true }, noResolve: { noResolve: true }, traceResolution: { traceResolution: true }, skipLibCheck: { skipLibCheck: true }, "output extension": { declaration: true, emitDeclarationOnly: true, declarationDir: "types" } }))
        for (const [kind, text] of Object.entries({ ts: file({}, VALUE), mts: file({ extension: ".mts", supplemental: [{}] }, VALUE), cts: file({ extension: ".cts" }, "export const v = 1;"), "d.ts": file({ extension: ".d.ts" }, "export declare const v: 1;"), tsx: file({ extension: ".tsx" }, VALUE) }))
            for (const type of ["module", undefined]) list.push(scenario(`${name}, ${kind}, ${type ?? "no type"}`, { ...base, "src/a.box": text, "package.json": JSON.stringify({ name: "p", type }), "tsconfig.json": config(options), "src/deep/e.box": text }));
    // Which mapper takes a file, and mappers that can't be used.
    const two = { "node_modules/@s/other/package.json": manifest(go, { extension: ".mts", source: "second" }, {}, "@s/other"), "src/a.box": VALUE, "src/a.crate": VALUE };
    list.push(scenario("two mappers", { ...base, ...two, "tsconfig.json": config({}, { contentMappers: [{ package: "mapper", extensions: [".box"], include: ["src/a.box"] }, { package: "@s/other", extensions: [".box", ".crate"] }] }) }));
    list.push(scenario("the same mapper twice", { ...base, ...two, "tsconfig.json": config({}, { contentMappers: [{ package: "mapper", extensions: [".box"], options: { a: 1 } }, { package: "mapper", extensions: [".crate"], options: { a: 2 } }] }) }));
    list.push(scenario("a mapper that is not there", { ...base, "src/a.box": VALUE, "tsconfig.json": config({}, { contentMappers: [{ package: "gone", extensions: [".box"] }] }) }));
    list.push(scenario("a command that is not there", { ...base, "src/a.box": VALUE, "node_modules/mapper/package.json": manifest("tsrs-no-such-command") }));
    list.push(scenario("a folder that is not there", { ...base, "src/a.box": VALUE, "m/package.json": manifest(go), "tsconfig.json": config({}, { contentMappers: [{ package: "./m", extensions: [".box"] }] }) }));
    list.push(scenario("external code may not run", { ...base, "src/a.box": VALUE }, { args: [] }));
    return list;
}

/// Projects that refer to each other, each with its own mappers.
function references(go) {
    const list = [];
    const lib = (more = {}, options = {}) => JSON.stringify({ compilerOptions: { composite: true, outDir: "dist", target: "esnext", module: "esnext", moduleResolution: "bundler", ...options }, ...more });
    const mappers = [{ package: "mapper", extensions: [".foo"] }];
    const files = {
        "node_modules/mapper/package.json": manifest(go), "node_modules/@s/other/package.json": manifest(go, { extension: ".mts" }, {}, "@s/other"),
        "src/main.ts": 'import { v } from "../lib/a.foo";\nimport { w } from "../lib/w";\nimport "./b.box";\n', "src/b.box": file({}, 'import "../lib/c.foo";', VALUE),
        "lib/a.foo": file({ supplemental: [{ synth: true, text: "declare var extra: 1;" }] }, 'import "./c.foo";', VALUE), "lib/c.foo": file({ error: "no" }, VALUE), "lib/w.ts": 'export * from "./a.foo"; export const w = 1;\n',
        "node_modules/@types/node/index.d.ts": "declare var node: 1;\n",
    };
    const refers = { references: [{ path: "./lib" }], files: ["src/main.ts"] };
    const variants = {
        "both have a mapper": [refers, { contentMappers: mappers }], "only the reference has one": [{ ...refers, contentMappers: undefined }, { contentMappers: mappers }], "only the root has one": [{ ...refers, contentMappers: [{ package: "mapper", extensions: [".box", ".foo"] }] }, {}],
        "another one for the same files": [{ ...refers, contentMappers: [{ package: "mapper", extensions: [".box", ".foo"] }] }, { contentMappers: [{ package: "@s/other", extensions: [".foo"] }] }],
        "no redirect": [refers, { contentMappers: mappers }, { disableSourceOfProjectReferenceRedirect: true }],
    };
    for (const [name, [root, reference, options]] of Object.entries(variants))
        for (const useSource of [false, true])
            for (const built of [false, true]) {
                const outputs = built ? { "lib/dist/a.foo.d.ts": "export declare const v = 1;\n", "lib/dist/a.d.foo.ts": "export declare const v = 1;\n", "lib/dist/w.d.ts": 'export * from "./a.foo"; export declare const w = 1;\n', "lib/dist/c.foo.d.ts": "export {};\n", "lib/dist/c.d.foo.ts": "export {};\n" } : {};
                const all = { ...files, ...outputs, "tsconfig.json": config({ outDir: "out", ...options }, root), "lib/tsconfig.json": lib(reference) };
                list.push(scenario(`reference: ${name}, ${useSource ? "sources" : "outputs"}${built ? ", built" : ""}`, all, { useSource, edits: [["src/b.box", file({}, 'import "../lib/c.foo";', "let x = 1;")], ["lib/a.foo", file({}, "export const v = 2;")]] }));
            }
    const plan = { openProject: { optionDiagnostics: [{ path: ["a"], messageText: "Bad", code: 3 }] } };
    const withOptions = [{ package: "mapper", extensions: [".foo"], options: { a: 1 } }];
    for (const useSource of [false, true]) list.push(scenario(`reference: options that it does not like, ${useSource}`, { ...files, "node_modules/mapper/package.json": manifest(go, plan), "tsconfig.json": config({}, { ...refers, contentMappers: [{ package: "mapper", extensions: [".box"], options: { b: { a: 1 } } }] }), "lib/tsconfig.json": lib({ contentMappers: withOptions }) }, { useSource }));
    return list;
}

function randomProject(r, go, name, marks) {
    const names = ["a", "b", "c", "d", "e"];
    const extensions = [".box", ".box", ".crate", ".ts", ".tsx", ".js"];
    const known = [];
    for (const folder of ["src", "src/sub", "lib"]) for (const base of names) if (some(r, 0.5)) known.push(`${folder}/${base}${r.choice(extensions)}`);
    if (!known.length) known.push("src/a.box");
    const specifier = (from) => {
        const to = some(r, 0.9) ? r.choice(known) : "src/gone.box";
        const relative = path.posix.relative(path.posix.dirname(from), to).replace(/\.tsx?$/, "");
        return JSON.stringify(relative.startsWith(".") ? relative : `./${relative}`);
    };
    const text = (from) => Array.from({ length: r.int(0, 4) }, (_, i) => r.choice([`import x${i} from ${specifier(from)};`, `export * from ${specifier(from)};`, `import(${specifier(from)});`, `/// <reference path=${specifier(from)} />`, "let = ;", "var w = 1;", VALUE, "// @ts-ignore"])).join("\n") + "\n";
    const failures = r.choice([0, 0.05, 0.3]);
    const mapped = (from) => {
        if (some(r, 0.1)) return text(from);
        const plan = {};
        if (some(r, 0.3)) plan.text = r.choice([text(from), "/* before */", "let = ;"]);
        if (some(r, 0.3)) plan.extension = r.choice([".ts", ".tsx", ".mts", ".cts", ".js", ".d.ts", ".json", ...(some(r, failures) ? [".vue"] : [])]);
        if (some(r, 0.25)) plan.supplemental = Array.from({ length: r.int(1, 3) }, () => ({ ...(some(r, 0.5) ? { synth: true, text: text(from) } : {}), ...(some(r, 0.3) ? { extension: r.choice([".tsx", ".mts", ".js", ".json"]) } : {}) }));
        if (some(r, 0.2)) plan.diagnostics = Array.from({ length: r.int(1, 2) }, (_, i) => ({ messageText: `Message ${i}`, start: r.int(0, 20), length: r.int(0, 9), code: i }));
        if (some(r, failures)) plan.error = "no";
        if (some(r, failures / 2)) plan.mappings = r.choice([[[0, 5, 4000, 5, 0]], [[0, 1, 0, 1, 0]], []]);
        if (some(r, 0.1)) plan.sleep = r.int(1, 5);
        return file(plan, text(from));
    };
    const content = (from) => (/\.(box|crate)$/.test(from) ? mapped(from) : text(from));
    const files = Object.fromEntries(known.map((name) => [name, content(name)]));
    if (some(r, 0.15)) files[`${r.choice(known)}.${r.choice(["ts", "d.ts", "0.ts"])}`] = VALUE;
    const options = {};
    const maybe = (name, chance, values) => some(r, chance) && (options[name] = r.choice(values));
    maybe("allowJs", 0.5, [true]); maybe("checkJs", 0.2, [true]); maybe("declaration", 0.3, [true]); maybe("outDir", 0.5, ["dist", "."]); maybe("jsx", 0.4, ["react-jsx", "preserve"]); maybe("module", 0.4, ["nodenext", "commonjs", "preserve"]);
    maybe("resolveJsonModule", 0.4, [true, false]); maybe("isolatedModules", 0.2, [true]); maybe("noResolve", 0.04, [true]); maybe("rootDir", 0.2, ["src", "."]); maybe("noEmit", 0.2, [true]); maybe("traceResolution", 0.05, [true]); maybe("allowImportingTsExtensions", 0.2, [true]); maybe("importHelpers", 0.2, [true]);
    if (options.module) options.moduleResolution = options.module === "nodenext" ? "nodenext" : "bundler";
    const one = (extensions) => ({ package: r.choice(["mapper", "mapper", "@s/other"]), extensions, ...(some(r, 0.3) ? { options: { a: 1 } } : {}), ...(some(r, 0.15) ? { include: [r.choice(["src", "src/a.*", "**/*.crate"])] } : {}) });
    const mappers = () => r.choice([[one([".box", ".crate"])], [one([".box"]), one([".crate"])], [one([".box"])]]);
    const plans = () => ({ ...(some(r, 0.2) ? { encoding: "utf-16" } : {}), ...(some(r, 0.15) ? { extension: r.choice([".tsx", ".mts"]) } : {}), ...(some(r, 0.15) ? { openProject: { optionDiagnostics: [{ path: ["a"], messageText: "Bad", code: 1 }] } } : {}), ...(some(r, 0.06) ? { source: "ts" } : {}), ...(some(r, 0.04) ? { openError: "no" } : {}) });
    const hasReference = some(r, 0.4);
    files["tsconfig.json"] = config(options, { contentMappers: some(r, 0.9) ? mappers() : undefined, ...(hasReference ? { references: [{ path: "./lib" }], include: ["src"] } : {}) });
    if (hasReference) files["lib/tsconfig.json"] = config({ composite: true, ...(some(r, 0.5) ? { outDir: "dist" } : {}) }, { contentMappers: some(r, 0.7) ? mappers() : undefined });
    files["node_modules/mapper/package.json"] = manifest(go, plans(), some(r, 0.3) ? { compilerOptions: ["jsx", "module"] } : {});
    files["node_modules/@s/other/package.json"] = manifest(go, plans(), {}, "@s/other");
    if (some(r, 0.15)) files["lib/node_modules/mapper/package.json"] = manifest(go, plans(), {}, "near");
    if (some(r, 0.4)) files["package.json"] = JSON.stringify({ name: "p", type: r.choice(["module", "commonjs", undefined]) });
    const edits = some(r, 0.5) ? Array.from({ length: r.int(1, 3) }, () => { const name = r.choice(known); return [name, some(r, 0.5) ? `${files[name]}var added = 1;\n` : content(name)]; }) : undefined;
    return scenario(name, marks ? withMarks(files, r) : files, { useSource: some(r, 0.4), edits });
}

/// Projects whose mappers the program `go` serves.
export function mapperScenarios(go, seed, count) {
    for (const folder of Object.values(PACKAGES)) fs.mkdirSync(folder, { recursive: true });
    const r = random(seed);
    return { mappers: [...basics(go), ...references(go)], randomMappers: Array.from({ length: Math.ceil(count * 1.25) }, (_, i) => randomProject(r, go, `random mappers ${seed} ${i}`, i >= count)) };
}
