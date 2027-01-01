// Random projects for tools/oracle/program/main.go, aimed at what loading a program has to get right: projects that refer to each other (also in
// circles, or without a config), links into them, the same package in several places, JavaScript deep in packages, names that differ only in case,
// files that only a reference or a type directive brings in, and options that change how names are resolved.
import fs from "node:fs";
import path from "node:path";
import { random } from "../../lib/cli.mjs";
import { withMarks } from "../blood.mjs";

const ROOT = "/w";
const NAMES = ["a", "b", "index", "util", "Main", "types"];
const PACKAGES = ["dep", "lib-a", "@s/pkg", "js-only", "deep", "react", "tslib"];
const some = (r, chance) => r() < chance;

/// Now and then another casing, which is another file on some disks and the same one on others.
function cased(r, name) {
    if (!some(r, 0.06)) return name;
    const i = r.int(0, name.length - 1);
    return name.slice(0, i) + (name[i] === name[i].toUpperCase() ? name[i].toLowerCase() : name[i].toUpperCase()) + name.slice(i + 1);
}

/// The files that names can lead to, set for each project.
let known = [];

/// A name that leads from the file `from` to a file that exists, unless the options say otherwise.
function specifierOf(r, from, target) {
    let name = target.replace(/\.d\.([mc]?)ts$|\.([mc]?)[tj]sx?$/, (_, a, b) => (some(r, 0.35) || a || b ? `.${a ?? b ?? ""}js` : some(r, 0.1) ? _ : ""));
    const at = name.lastIndexOf("/node_modules/");
    if (at >= 0 && from.lastIndexOf("/node_modules/") !== at) {
        name = name.slice(at + "/node_modules/".length).replace(/^@types\//, "");
        return some(r, 0.7) ? name.split("/").slice(0, name.startsWith("@") ? 2 : 1).join("/") : name;
    }
    name = path.posix.relative(path.posix.dirname(from), name);
    if (some(r, 0.3)) name = name.replace(/\/?index$/, "") || ".";
    return name.startsWith(".") ? name : `./${name}`;
}

function specifier(r, projects, from) {
    if (from && known.length && some(r, 0.75)) {
        // Mostly a file of the same project or a package.
        const near = known.filter((file) => file.startsWith(from.split("/").slice(0, 3).join("/")) || file.includes("/node_modules/"));
        return cased(r, specifierOf(r, from, r.choice(near.length && some(r, 0.7) ? near : known)));
    }
    const kind = r();
    if (kind < 0.55) {
        const up = r.choice(["./", "./", "./", "../", "./sub/", `../../${r.choice(projects)}/src/`, `../${r.choice(projects)}/`]);
        return up + cased(r, r.choice(NAMES)) + r.choice(["", "", "", ".js", ".ts", ".jsx", ".json", ".d.ts", ".mjs"]);
    }
    if (kind < 0.85) return cased(r, r.choice(PACKAGES)) + r.choice(["", "", "", "/sub", "/lib/b", "/package.json"]);
    if (kind < 0.93) return r.choice(projects) + r.choice(["", "/src/a", "/dist/a"]);
    return r.choice(["node:fs", "fs", "#int", "ambient", "missing", "~/a", ""]);
}

const LIBS = ["dom", "es5", "es2015", "es2020.promise", "ES2015", "esnext", "es2o15", "nothing", "decorators"];

function text(r, name, projects, from) {
    if (name.endsWith(".json")) return r.choice(['{ "a": 1 }', "[]", '{ "a": }']);
    const isJs = /\.[mc]?jsx?$/.test(name);
    const isDeclaration = /\.d\.[mc]?ts$/.test(name);
    const lines = [];
    if (some(r, 0.12)) lines.push(`/// <reference path="${specifier(r, projects, from).replace(/^(?![./])/, "./")}${r.choice(["", ".ts", ".d.ts"])}" />`);
    if (some(r, 0.12)) lines.push(`/// <reference types="${r.choice(["node", "x", "dep", "react", "nope", "../a"])}"${some(r, 0.3) ? ` resolution-mode="${r.choice(["import", "require"])}"` : ""} />`);
    if (some(r, 0.08)) lines.push(`/// <reference lib="${r.choice(LIBS)}" />`);
    if (some(r, 0.05)) lines.push(r.choice(["// @ts-nocheck", "// @ts-check", "/** @jsxImportSource preact */", "/* @jsxRuntime classic */"]));
    for (let i = r.int(0, 4); i > 0; i--) {
        const s = JSON.stringify(specifier(r, projects, from));
        lines.push(
            r.choice(
                isJs
                    ? [`import x${i} from ${s};`, `const y${i} = require(${s});`, `/** @import { T${i} } from ${s} */`, `/** @type {import(${s}).T} */ let z${i};`, `import(${s});`, `export * from ${s};`]
                    : [
                          `import x${i} from ${s};`,
                          `import { y${i} } from ${s};`,
                          `import type { T${i} } from ${s};`,
                          `import type { U${i} } from ${s} with { "resolution-mode": "${r.choice(["import", "require", "other"])}" };`,
                          `import z${i} = require(${s});`,
                          `export * from ${s};`,
                          `declare const d${i}: import(${s}).T;`,
                          ...(isDeclaration ? [] : [`import(${s});`, `const e${i} = import(${s});`]),
                          `import ${s};`,
                      ],
            ),
        );
    }
    if (!isJs && some(r, 0.08)) lines.push(`declare module "${r.choice(["ambient", "dep", "lib-a", "./a", "*.css"])}" { export const v: number; import "./b"; }`);
    if (!isJs && some(r, 0.04)) lines.push("declare global { interface G {} }");
    if (isJs && some(r, 0.08)) lines.push("class C { m(@dec x) {} }");
    if (some(r, 0.06)) lines.push("let = ;");
    if (some(r, 0.12)) lines.splice(r.int(0, lines.length), 0, r.choice(["// @ts-ignore", "// @ts-expect-error"]), ...(some(r, 0.3) ? [r.choice(["", "  // more", "0;"])] : []));
    lines.push(some(r, 0.8) ? `export ${isDeclaration ? "declare " : ""}const v = 1;` : "var w = 1;");
    return lines.join("\n") + "\n";
}

function options(r, isRoot) {
    const o = {};
    // Most projects have few options, so that fewer of them cancel each other.
    const scale = r.choice([0.3, 0.3, 0.5, 1]);
    const maybe = (name, chance, values) => {
        if (some(r, chance > 0.6 ? chance : chance * scale)) o[name] = r.choice(values);
    };
    maybe("module", 0.7, ["commonjs", "esnext", "nodenext", "node16", "preserve", "es2015"]);
    maybe("moduleResolution", 0.4, ["bundler", "node16", "nodenext"]);
    maybe("target", 0.4, ["es5", "es2015", "esnext"]);
    maybe("allowJs", 0.5, [true, true, false]);
    maybe("checkJs", 0.2, [true, false]);
    maybe("maxNodeModuleJsDepth", 0.4, [0, 1, 2, 3, 10]);
    maybe("jsx", 0.3, ["react-jsx", "react-jsxdev", "react", "preserve"]);
    maybe("jsxImportSource", 0.1, ["preact", "dep"]);
    maybe("importHelpers", 0.2, [true]);
    maybe("isolatedModules", 0.15, [true]);
    maybe("noResolve", 0.04, [true]);
    maybe("noLib", 0.1, [true]);
    maybe("lib", 0.2, [["es5"], ["esnext", "dom"], ["es2015", "nothing"], []]);
    maybe("types", 0.4, [["node"], ["*"], ["dep", "node"], ["nope"], [], ["../local"]]);
    maybe("typeRoots", 0.1, [["./types"], ["./types", "./node_modules/@types"]]);
    maybe("preserveSymlinks", 0.2, [true]);
    maybe("forceConsistentCasingInFileNames", 0.2, [true, false]);
    maybe("deduplicatePackages", 0.15, [true, false]);
    maybe("resolveJsonModule", 0.4, [true, false]);
    maybe("allowImportingTsExtensions", 0.2, [true]);
    maybe("allowArbitraryExtensions", 0.1, [true]);
    maybe("declaration", 0.2, [true]);
    maybe("noEmit", 0.15, [true]);
    maybe("emitDeclarationOnly", 0.1, [true]);
    maybe("rootDir", 0.2, [".", "./src", ".."]);
    maybe("outDir", 0.5, ["./dist", "./dist", "../out", "."]);
    maybe("declarationDir", 0.15, ["./dts"]);
    maybe("outFile", 0.03, ["./all.js"]);
    maybe("paths", 0.15, [{ "~/*": ["./src/*"] }, { "dep": ["./src/a"], "*": ["./src/*"] }]);
    maybe("skipLibCheck", 0.2, [true]);
    maybe("skipDefaultLibCheck", 0.1, [true]);
    maybe("experimentalDecorators", 0.15, [true]);
    maybe("esModuleInterop", 0.1, [true, false]);
    maybe("composite", isRoot ? 0.15 : 0.8, [true]);
    maybe("incremental", 0.05, [true, false]);
    if (isRoot) maybe("traceResolution", 0.12, [true]);
    if (isRoot) maybe("libReplacement", 0.12, [true]);
    maybe("disableSourceOfProjectReferenceRedirect", 0.08, [true]);
    maybe("customConditions", 0.05, [["custom"]]);
    return o;
}

function packageFiles(r, folder, name, version, files, projects) {
    const manifest = { name: some(r, 0.95) ? name : undefined, version: some(r, 0.95) ? version : undefined };
    if (some(r, 0.3)) manifest.type = r.choice(["module", "commonjs", "odd"]);
    const isJs = name === "js-only" || some(r, 0.2);
    if (some(r, 0.5)) manifest.main = r.choice(["./index.js", "lib/b.js", "./nothing.js"]);
    if (!isJs && some(r, 0.5)) manifest.types = r.choice(["index.d.ts", "./lib/b.d.ts"]);
    if (some(r, 0.25)) manifest.exports = r.choice([{ ".": "./index.js", "./*": "./*.js" }, { ".": { types: "./index.d.ts", default: "./index.js" }, "./package.json": "./package.json" }, "./index.js", null]);
    if (some(r, 0.15)) manifest.peerDependencies = { dep: "*" };
    if (some(r, 0.9)) files[`${folder}/package.json`] = JSON.stringify(manifest);
    for (const file of ["index", "lib/b", "sub", "jsx-runtime", "lib/other"]) {
        if (some(r, 0.25) && file !== "index") continue;
        if (isJs || some(r, 0.4)) files[`${folder}/${file}.js`] = null;
        if (!isJs) files[`${folder}/${file}${r.choice([".d.ts", ".d.ts", ".d.ts", ".ts", ".d.mts"])}`] = null;
    }
}

function project(r, inMemory) {
    const files = {};
    const projects = ["p0", "p1", "p2", "p3"].slice(0, r.int(1, 4));
    // Folders with packages: beside the projects, in them, and in packages.
    const places = [`${ROOT}/node_modules`, ...projects.map((p) => `${ROOT}/${p}/node_modules`)];
    const contents = new Map();
    for (let i = r.int(3, 10); i > 0; i--) {
        const place = r.choice(places);
        const name = r.choice(PACKAGES);
        const folder = `${place}/${cased(r, name)}`;
        const version = r.choice(["1.0.0", "1.0.0", "2.0.0"]);
        const key = `${name}@${version}`;
        const own = {};
        // Mostly the same files for the same version, as an installer makes them.
        if (contents.has(key) && some(r, 0.8)) for (const [file, value] of Object.entries(contents.get(key))) own[file] = value;
        else packageFiles(r, "", name, version, own, projects);
        contents.set(key, own);
        for (const [file, value] of Object.entries(own)) files[folder + file] = value ?? { copyOf: key + file };
        if (some(r, 0.4)) places.push(`${folder}/node_modules`);
    }
    for (const [i, name] of ["node", "x", "dep", "react"].entries())
        if (some(r, 0.35)) {
            const folder = `${r.choice([`${ROOT}/node_modules/@types`, `${ROOT}/p0/node_modules/@types`, `${ROOT}/p0/types`])}/${name}`;
            files[`${folder}/index.d.ts`] = null;
            if (some(r, 0.5)) files[`${folder}/package.json`] = JSON.stringify({ name: `@types/${name}`, version: `${i}.0.0`, types: some(r, 0.3) ? "other.d.ts" : undefined });
            if (some(r, 0.3)) files[`${folder}/other.d.ts`] = null;
        }
    if (some(r, 0.15)) for (const lib of ["dom", "es5"]) files[`${ROOT}/node_modules/@typescript/lib-${lib}/index.d.ts`] = "interface Replaced {}\n";

    for (const [i, p] of projects.entries()) {
        const folder = `${ROOT}/${p}`;
        for (let n = r.int(2, 10); n > 0; n--) {
            const extension = r.choice([".ts", ".ts", ".ts", ".ts", ".tsx", ".js", ".jsx", ".d.ts", ".mts", ".cts", ".json", ".mjs"]);
            files[`${folder}/${r.choice(["src/", "src/", "src/", "", "src/sub/"])}${cased(r, r.choice(NAMES))}${extension}`] = null;
        }
        // Outputs of an earlier build.
        if (some(r, 0.3)) files[`${folder}/dist/${r.choice(["a", "src/a", "index"])}.d.ts`] = null;
        if (some(r, 0.35)) for (const file of Object.keys(files)) if (file.startsWith(`${folder}/src/`) && /[^d]\.tsx?$/.test(file)) files[`${folder}/dist/${file.slice(folder.length + (some(r, 0.5) ? 1 : 5)).replace(/\.tsx?$/, ".d.ts")}`] = null;
        const others = projects.filter((_, j) => j > i || some(r, 0.15));
        const config = { compilerOptions: options(r, i === 0) };
        if (others.length && some(r, 0.75)) config.references = r.sample(others, r.int(1, others.length)).map((other) => ({ path: r.choice([`../${other}`, `../${other}`, `../${other}/tsconfig.json`, `../${cased(r, other)}`]) }));
        if (some(r, 0.05)) (config.references ??= []).push({ path: r.choice(["../missing", ".", ""]) });
        if (some(r, 0.5)) config.include = r.choice([["src"], ["src", "types"], ["**/*"], ["src/*.ts", "*.json"]]);
        else if (some(r, 0.4)) config.files = [...new Set(Array.from({ length: r.int(1, 3) }, () => `${r.choice(["src/", ""])}${cased(r, r.choice(NAMES))}${r.choice([".ts", ".tsx", ".js", ".d.ts", ".json", ""])}`))];
        files[`${folder}/tsconfig.json`] = JSON.stringify(config, null, 1);
        if (some(r, 0.5)) files[`${folder}/package.json`] = JSON.stringify({ name: p, version: "1.0.0", type: r.choice([undefined, "module", "commonjs"]), main: r.choice([undefined, "./dist/index.js", "src/index.ts"]), types: r.choice([undefined, "./dist/a.d.ts", "dist/src/index.d.ts"]), imports: { "#int": "./src/a.ts" } });
        if (some(r, 0.4)) files[`${r.choice([`${ROOT}/node_modules`, `${ROOT}/p0/node_modules`])}/${p}`] = { symlink: folder };
        if (inMemory && i === 0) delete files[`${ROOT}/p0/node_modules/p0`];
    }
    // A link to a folder above it is only possible on a real disk: Go's file system in memory never comes back from one.
    if (some(r, 0.15)) files[`${ROOT}/p0/src/linked`] = { symlink: r.choice([...(inMemory ? [] : [`${ROOT}/p0`]), `${ROOT}/node_modules/dep`, ...projects.slice(inMemory ? 1 : 0).map((p) => `${ROOT}/${p}/src`)]) };
    // Nothing can be below a link or a file.
    const paths = new Set(Object.keys(files).map((f) => f.toLowerCase()));
    for (const file of Object.keys(files)) for (let at = file.indexOf("/", 1); at > 0; at = file.indexOf("/", at + 1)) if (paths.has(file.slice(0, at).toLowerCase())) delete files[file];
    // Now that all files are known, write them.
    known = Object.keys(files).filter((file) => /\.[mc]?[jt]sx?$/.test(file) && (files[file] === null || files[file].copyOf));
    const copies = new Map();
    for (const file of Object.keys(files)) {
        const key = files[file]?.copyOf;
        if (files[file] !== null && !key) continue;
        const value = copies.get(key) ?? text(r, `x${file.match(/(\.d)?\.\w+$/)[0]}`, projects, file);
        if (key) copies.set(key, value);
        files[file] = value;
    }
    return { files, projects };
}

/// On a disk that ignores case, two names of one file are one file.
function once(files) {
    const seen = new Set();
    return Object.fromEntries(Object.entries(files).filter(([file]) => !seen.has(file.toLowerCase()) && seen.add(file.toLowerCase())));
}

/// Edits of files, most of them ones that leave the rest of a program as it was: another text around the same names, one name that differs, a reference
/// or a check directive more, a line less, or a file that has nothing in common with the old one.
function edits(r, files, projects) {
    const sources = Object.keys(files).filter((file) => typeof files[file] === "string" && /\.([mc]?[jt]sx?|json)$/.test(file) && !/(package|tsconfig)\.json$/.test(file));
    const near = sources.filter((file) => file.startsWith(`${ROOT}/p0/`) && !file.includes("/node_modules/"));
    if (!sources.length) return [];
    const texts = { ...files };
    const own = r.choice(near.length ? near : sources);
    return Array.from({ length: r.int(1, 3) }, () => {
        const file = some(r, 0.4) ? own : r.choice(near.length && some(r, 0.7) ? near : sources);
        const old = texts[file];
        const lines = old.split("\n");
        const i = r.int(0, lines.length - 1);
        const to = {
            around: () => r.choice([`// a comment\n${old}`, `${old}var added = 1;\n`, `${old}interface Added { a: string }\n`, old.replaceAll("v = 1", "v = 22"), `${old}let = ;\n`]),
            same: () => old,
            name: () => old.replace(/"(\.[^"]*|dep|lib-a)"/, () => JSON.stringify(specifier(r, projects, file))),
            less: () => [...lines.slice(0, i), ...lines.slice(i + 1)].join("\n"),
            more: () => `${r.choice(['/// <reference types="node" />', '/// <reference lib="es5" />', '/// <reference path="./a.ts" />', "// @ts-check", "// @ts-nocheck", "/** @jsxImportSource dep */"])}\n${old}`,
            module: () => (/^(import|export) /m.test(old) ? old.replace(/^(import|export) .*$/gm, "") : `${old}export {};\n`),
            other: () => text(r, file, projects, file),
        }[r.choice(["around", "around", "around", "same", "name", "less", "more", "module", "other"])]();
        texts[file] = to;
        return { path: file, text: to };
    });
}

/// `inMemory` is false for projects that go on a disk. Their links can lead in circles, and there are no edits.
export function randomScenarios(seed, count, inMemory = true) {
    const r = random(seed);
    // A fifth of them comes on top and has files with a byte order mark.
    return Array.from({ length: Math.ceil(count * 1.25) }, (_, i) => {
        const { files: plain, projects } = project(r, inMemory);
        const files = i < count ? plain : withMarks(plain, r);
        const caseSensitive = inMemory && some(r, 0.5);
        const given = { name: `random ${seed} ${i}`, cwd: `${ROOT}/p0`, caseSensitive, smallLibs: true, files: caseSensitive ? files : once(files), args: [], useSource: some(r, 0.4) };
        const changes = inMemory && some(r, 0.3) ? edits(r, given.files, projects) : [];
        if (changes.length) given.edits = changes;
        if (some(r, 0.85)) return { ...given, config: `${ROOT}/p0/tsconfig.json`, args: some(r, 0.1) ? ["--allowJs", "--traceResolution"] : [] };
        // Without a config: a few files, and options on the command line.
        const roots = r.sample(Object.keys(files).filter((f) => /\.[mc]?[jt]sx?$/.test(f)), r.int(1, 3));
        const args = Object.entries(options(r, true)).filter(([name]) => name !== "paths").flatMap(([name, value]) => [`--${name}`, Array.isArray(value) ? value.join(",") : String(value)]);
        return { ...given, config: "", args: [...args, ...roots.map((f) => cased(r, f))] };
    });
}

/// Random projects whose files are written to `folder`, each in a folder of its own. `libs` is a folder with library files.
export function diskScenarios(folder, libs, seed, count) {
    fs.rmSync(folder, { recursive: true, force: true });
    return randomScenarios(seed, count, false).map((scenario, i) => {
        const root = path.join(folder, `t${i}`);
        const { files, ...rest } = JSON.parse(JSON.stringify(scenario).replaceAll(/"\/w(?=[/"])/g, () => JSON.stringify(root).slice(0, -1)));
        for (const [file, text] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            if (typeof text === "string") fs.writeFileSync(file, text);
            else fs.symlinkSync(text.symlink, file);
        }
        return { ...rest, name: `${scenario.name} on the disk`, files: {}, smallLibs: false, disk: true, libs };
    });
}
