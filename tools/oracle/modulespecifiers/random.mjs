// Random projects for main.go, aimed at what the name of a module depends on: `paths`, `imports` and `exports` with patterns and conditions that
// lead to files that exist, `typesVersions`, `rootDirs`, links and workspaces, the same package in several places, referenced projects, names that
// differ only in case, and every preference. They load no library files, so a program takes less than a millisecond.
import path from "node:path";
import { random } from "../../lib/cli.mjs";

const posix = path.posix;
const some = (r, chance) => r() < chance;
const NAMES = ["a", "b", "index", "util", "Main", "types", "x.y", "ü"];
const FOLDERS = ["", "", "sub/", "lib/", "dist/", "sub/deep/", "internal/", "a/", ".hidden/", "node_modules_x/"];
const EXTENSIONS = [".ts", ".ts", ".ts", ".tsx", ".d.ts", ".d.ts", ".js", ".jsx", ".mts", ".cts", ".d.mts", ".d.cts", ".mjs", ".cjs", ".json", ".d.json.ts", ".module.d.css.ts"];
const PACKAGES = ["p*", "dep", "lib-a", "@s/pkg", "@s/other", "@types/dep", "@types/s__pkg", "deep.js", ".store"];
const CONDITIONS = ["types", "import", "require", "default", "node", "custom", "types@>=4", "types@<3", "browser", "module-sync"];

/// Now and then another casing, which is the same file on a host that ignores case.
function cased(r, name, chance = 0.05) {
    if (!some(r, chance)) return name;
    const i = r.int(0, name.length - 1);
    return name.slice(0, i) + (name[i] === name[i].toUpperCase() ? name[i].toLowerCase() : name[i].toUpperCase()) + name.slice(i + 1);
}

const withoutExtension = (file) => file.replace(/\.d\.([mc]?)ts$|\.d\.\w+\.ts$|\.([mc]?)[tj]sx?$|\.json$/, "");

/// A file name as a config or `package.json` can write it: the source, the output, or without an extension.
function written(r, file) {
    const extension = /\.d\.([mc]?)ts$|\.([mc]?)[tj]sx?$/.exec(file);
    const kind = r();
    if (!extension || kind < 0.35) return file;
    const letter = extension[1] ?? extension[2] ?? "";
    if (kind < 0.6) return `${withoutExtension(file)}.${letter}js`;
    if (kind < 0.75) return `${withoutExtension(file)}.d.${letter}ts`;
    if (kind < 0.8) return `${withoutExtension(file)}.jsx`;
    return withoutExtension(file);
}

/// Cuts a piece out of a name, for a `*` to stand there.
function starred(r, name) {
    const from = r.int(0, name.length);
    const to = some(r, 0.5) ? r.int(from, name.length) : name.lastIndexOf(".") > from && some(r, 0.5) ? name.lastIndexOf(".") : name.length;
    return [name.slice(0, from) + "*" + name.slice(to), name.slice(from, to)];
}

/// A target of `exports` or `imports` for some of `files`, which are relative to the package.
function target(r, files, star, depth = 0) {
    const kind = r();
    if (depth < 3 && kind < 0.3) {
        const conditions = {};
        for (let i = r.int(1, 3); i > 0; i--) conditions[r.choice(CONDITIONS)] = target(r, files, star, depth + 1);
        return conditions;
    }
    if (depth < 3 && kind < 0.37) return Array.from({ length: r.int(0, 2) }, () => target(r, files, star, depth + 1));
    if (kind < 0.42) return null;
    if (kind < 0.46) return r.choice(["dep", "dep/sub", "@s/pkg", "../up.js", "./", "", "/abs.js", "./*/*.js", 1]);
    const file = files.length ? written(r, r.choice(files)) : "index.js";
    if (kind > 0.93) return `./${posix.dirname(file)}/`.replace("/./", "/");
    return `./${cased(r, star ? starred(r, file)[0] : file)}`;
}

function exportsOf(r, files) {
    if (some(r, 0.2)) return target(r, files, false);
    const result = {};
    for (let i = r.int(1, 5); i > 0; i--) {
        const file = files.length ? r.choice(files) : "index.js";
        const star = some(r, 0.5);
        const name = some(r, 0.5) ? withoutExtension(file) : written(r, file);
        const key = some(r, 0.15) ? "." : some(r, 0.1) ? `./${posix.dirname(file)}/` : `./${star ? starred(r, name)[0] : name}`;
        // Often the target for the same file, so that the two fit.
        result[some(r, 0.03) ? key.slice(2) : key] = some(r, 0.5) ? (star ? `./${starred(r, written(r, file))[0]}` : `./${written(r, file)}`) : target(r, files, star);
    }
    return result;
}

function importsOf(r, files) {
    const result = {};
    for (let i = r.int(1, 4); i > 0; i--) {
        const star = some(r, 0.5);
        result[r.choice(["#", "#/", "#src/", "#lib-", "#a", "x"]) + (star ? r.choice(["*", "*.js", "x/*"]) : r.choice(["", "one", "a.js", "dir/"]))] = target(r, files, star);
    }
    return result;
}

/// The value of `paths` or of one version in `typesVersions`.
function pathsOf(r, files, up) {
    const result = {};
    for (let i = r.int(1, 5); i > 0; i--) {
        const star = some(r, 0.7);
        const key = r.choice(["@/", "~", "app/", "", "lib-", "@s/", "./"]) + (star ? r.choice(["*", "*", "*.js", "*/x"]) : r.choice(["one", "index", "a/b"]));
        result[key] = Array.from({ length: r.int(1, 3) }, () => {
            const file = files.length ? r.choice(files) : "index.ts";
            const name = some(r, 0.5) ? withoutExtension(file) : written(r, file);
            return r.choice(up) + cased(r, star && some(r, 0.95) ? starred(r, name)[0] : name);
        });
    }
    return result;
}

const body = (r, file) => (file.endsWith(".json") ? "{}" : /\.d\.\w+\.ts$|\.d\.[mc]?ts$/.test(file) ? "export declare const x: number;" : "export const x = 1;");

/// Some files below a folder, as names relative to it.
function filesOf(r, count) {
    const files = new Set();
    for (let i = 0; i < count; i++) files.add(r.choice(FOLDERS) + r.choice(NAMES) + r.choice(EXTENSIONS));
    // A file with the name of a folder decides whether `/index` can go.
    for (const file of [...files]) if (/\/index\.\w+$/.test(file) && some(r, 0.3)) files.add(posix.dirname(file) + r.choice([".ts", ".js", ".json", ".node", ".d.ts", ".mts"]));
    return [...files];
}

/// Writes a package and returns the names of its files.
function addPackage(r, files, directory, name) {
    const own = filesOf(r, r.int(1, 7));
    for (const file of own) files[`${directory}/${file}`] = body(r, file);
    if (some(r, 0.1)) return own.map((file) => `${directory}/${file}`);
    const json = {};
    if (some(r, 0.9)) json.name = some(r, 0.9) ? name : "renamed";
    if (some(r, 0.8)) json.version = "1.0.0";
    if (some(r, 0.3)) json.type = r.choice(["module", "module", "commonjs"]);
    const main = () => r.choice(["./", "", ""]) + written(r, r.choice(own));
    if (some(r, 0.5)) json.main = some(r, 0.9) ? main() : r.choice(["lib/", "./lib", "", ".", 1]);
    if (some(r, 0.3)) json.types = main();
    if (some(r, 0.1)) json.typings = main();
    if (some(r, 0.45)) json.exports = exportsOf(r, own);
    if (some(r, 0.2)) json.imports = importsOf(r, own);
    if (some(r, 0.25)) json.typesVersions = { [r.choice(["*", ">=4", "<4", ">=3.1", "bad"])]: pathsOf(r, own, ["", "./"]) };
    if (some(r, 0.3)) json.dependencies = { [r.choice(PACKAGES)]: "*", [r.choice(PACKAGES)]: "*" };
    files[`${directory}/package.json`] = some(r, 0.98) ? JSON.stringify(json) : r.choice(["", "{", "[]"]);
    return own.map((file) => `${directory}/${file}`);
}

/// A name that leads from `from` to `target`, unless the options say otherwise.
function specifierOf(r, from, target) {
    const name = some(r, 0.3) ? target : written(r, target);
    const at = name.lastIndexOf("/node_modules/");
    if (at >= 0) {
        const inside = name.slice(at + "/node_modules/".length);
        return some(r, 0.6) ? inside.split("/").slice(0, inside.startsWith("@") ? 2 : 1).join("/").replace(/^@types\/(\w+)__/, "@$1/").replace(/^@types\//, "") : inside;
    }
    const relative = posix.relative(posix.dirname(from), name);
    return relative.startsWith(".") ? relative : `./${relative}`;
}

const PATTERNS = ["^\\./", "/^@/", "/DEP/i", "index", "/sub\\/deep/", "^#", "/(^|\\/)lib(\\/|$)/", "[", "\\.js$", "/a/b/", "^.$", "(?i)main"];

function request(r, sources, targets, name) {
    const from = r.choice(sources);
    const to = some(r, 0.95) ? r.choice(targets) : `${name}/missing/${r.choice(NAMES)}${r.choice(EXTENSIONS)}`;
    const result = { from, to: cased(r, to, 0.03), ending: r.choice(["", "", "auto", "minimal", "index", "js"]), mode: r.choice([0, 0, 0, 1, 99]), pref: r.choice(["", "shortest", "relative", "non-relative", "project-relative", "none"]) };
    if (some(r, 0.3)) result.exclude = Array.from({ length: r.int(1, 2) }, () => r.choice(PATTERNS));
    if (some(r, 0.3)) result.auto = true;
    const op = r();
    if (op < 0.6) return result;
    if (op < 0.75) {
        result.op = some(r, 0.7) ? "update" : "get";
        if (some(r, 0.4)) result.old = specifierOf(r, from, r.choice(targets));
        if (some(r, 0.4)) result.as = some(r, 0.5) ? `${withoutExtension(from)}.d.ts` : `${name}/dist/out/a.d.ts`;
        return result;
    }
    if (op < 0.85) return { ...result, op: "package" };
    if (op < 0.9) return { ...result, op: "each" };
    if (op < 0.95) return { ...result, op: "endings", old: some(r, 0.5) ? "" : specifierOf(r, from, r.choice(targets)) };
    if (op < 0.98) return { ...result, op: "entrypoint", to: `dep/${r.choice(FOLDERS)}${r.choice(NAMES)}${r.choice(EXTENSIONS)}`, entry: r.int(0, 2) };
    return { ...result, op: "parts", old: specifierOf(r, from, r.choice(targets)) };
}

function project(r, index) {
    const root = r.choice(["/w/app", "/w/app", "/w/app", "/app", "/w/node_modules/app", "/w/a*"]);
    const files = {};
    const symlinks = {};
    const caseSensitive = some(r, 0.7);
    const source = filesOf(r, r.int(3, 10)).map((file) => r.choice(["src/", "src/", "lib/", ""]) + file);
    for (const file of source) files[`${root}/${file}`] = "";
    let targets = [];

    // Packages: in the project, above it, inside other packages, and in a store that links lead to.
    for (let i = r.int(0, 4); i > 0; i--) {
        const name = r.choice(PACKAGES);
        const place = r.choice([root, root, posix.dirname(root), `${root}/src`, `${root}/node_modules/${r.choice(PACKAGES)}`]).replace(/\/$/, "");
        targets.push(...addPackage(r, files, `${place}/node_modules/${name}`, name));
    }
    const links = [];
    for (let i = r.int(0, 3); i > 0; i--) {
        const name = r.choice(PACKAGES);
        const real = r.choice([`/w/packages/${name.replace(/.*\//, "")}`, `${root}/packages/${name.replace(/.*\//, "")}`, `${root}/node_modules/.pnpm/${name.replace("/", "+")}@1.0.0/node_modules/${name}`, `/other/${name}`]);
        targets.push(...addPackage(r, files, real, name));
        for (let j = r.int(1, 2); j > 0; j--) {
            const link = `${r.choice([root, root, posix.dirname(root), "/w/packages/dep"]).replace(/\/$/, "")}/node_modules/${r.choice([name, name, "linked", "@s/linked"])}`;
            if (Object.keys(files).some((file) => file.startsWith(`${link}/`)) || real.startsWith(`${link}/`) || link.startsWith(`${real}/`) || symlinks[link]) continue;
            symlinks[link] = real;
            links.push([link, real]);
        }
    }
    const throughLinks = targets.flatMap((file) => links.filter(([, real]) => file.startsWith(`${real}/`)).map(([link, real]) => link + file.slice(real.length)));
    const sources = source.map((file) => `${root}/${file}`).filter((file) => !file.endsWith(".json"));
    if (!sources.length) return project(r, index);

    const options = { noLib: true, types: [], module: r.choice(["commonjs", "esnext", "nodenext", "node16", "preserve", "nodenext", "node20"]) };
    if (some(r, 0.3) && /commonjs|esnext/.test(options.module)) options.moduleResolution = "bundler";
    if (some(r, 0.4)) Object.assign(options, { allowImportingTsExtensions: true, noEmit: true });
    else if (some(r, 0.2)) Object.assign(options, { rewriteRelativeImportExtensions: true });
    if (some(r, 0.5)) options.allowJs = true;
    if (some(r, 0.6)) options.resolveJsonModule = true;
    if (some(r, 0.4)) options.jsx = r.choice(["preserve", "react", "react-jsx"]);
    if (some(r, 0.5)) options.paths = pathsOf(r, [...source, ...targets.map((file) => posix.relative(root, file))], ["./", "./", "./src/", "../", `${root}/`, "./packages/"]);
    if (some(r, 0.25)) options.rootDirs = Array.from({ length: r.int(1, 3) }, () => r.choice([".", "./src", "./lib", "./src/sub", "..", "/other", "./generated"]));
    if (some(r, 0.3)) options.outDir = "./dist";
    if (some(r, 0.2)) options.declarationDir = "./types";
    if (some(r, 0.4)) options.rootDir = r.choice([".", "./src"]);
    if (some(r, 0.15)) options.resolvePackageJsonExports = some(r, 0.5);
    if (some(r, 0.15)) options.resolvePackageJsonImports = some(r, 0.5);
    if (some(r, 0.15)) options.preserveSymlinks = true;
    if (some(r, 0.2)) options.customConditions = ["custom"];
    if (some(r, 0.1)) options.allowArbitraryExtensions = true;
    if (some(r, 0.3)) options.declaration = true;
    const config = { compilerOptions: options, include: some(r, 0.9) ? ["**/*"] : ["src/**/*"] };
    if (some(r, 0.6)) {
        const own = { name: r.choice(["app", "dep", "@s/pkg"]), version: "1.0.0" };
        if (some(r, 0.4)) own.type = r.choice(["module", "commonjs"]);
        if (some(r, 0.5)) own.imports = importsOf(r, source);
        if (some(r, 0.2)) own.exports = exportsOf(r, source);
        if (some(r, 0.5)) own.dependencies = Object.fromEntries(PACKAGES.slice(0, r.int(1, 7)).map((name) => [name, "*"]));
        if (some(r, 0.2)) own.peerDependencies = { linked: "*", "@s/linked": "*" };
        files[`${root}/${some(r, 0.15) ? "src/" : ""}package.json`] = JSON.stringify(own);
    }

    // A referenced project beside this one, whose outputs or sources the imports find.
    if (some(r, 0.25)) {
        const other = `${posix.dirname(root).replace(/\/$/, "")}/other`;
        const names = filesOf(r, r.int(1, 4)).filter((file) => /\.[mc]?tsx?$/.test(file));
        for (const file of names) files[`${other}/src/${file}`] = body(r, file);
        const otherOptions = { noLib: true, types: [], composite: true, module: options.module, rootDir: "./src", outDir: "./dist" };
        if (some(r, 0.3)) otherOptions.declarationDir = "./types";
        files[`${other}/tsconfig.json`] = JSON.stringify({ compilerOptions: otherOptions, include: ["src"] });
        if (some(r, 0.6)) files[`${other}/package.json`] = JSON.stringify({ name: "other", version: "1.0.0", main: "dist/index.js", ...(some(r, 0.4) && { exports: { ".": "./dist/index.js", "./*": "./dist/*.js" } }) });
        const link = `${root}/node_modules/other`;
        if (some(r, 0.6)) {
            symlinks[link] = other;
            links.push([link, other]);
        }
        config.references = [{ path: "../other" }];
        targets.push(...names.map((file) => `${other}/src/${file}`), ...names.map((file) => `${other}/dist/${withoutExtension(file)}.d.ts`));
        if (symlinks[link]) throughLinks.push(...names.map((file) => `${link}/src/${file}`), ...names.map((file) => `${link}/dist/${withoutExtension(file)}.d.ts`));
    }

    const all = [...targets, ...throughLinks, ...source.map((file) => `${root}/${file}`)];
    for (const file of source) {
        const lines = file.endsWith(".json") ? ["{}"] : ["export const x = 1;"];
        if (!file.endsWith(".json")) for (let i = r.int(0, 3); i > 0; i--) lines.push(`import {} from "${cased(r, specifierOf(r, `${root}/${file}`, r.choice(all)), 0.03)}";`);
        files[`${root}/${file}`] = lines.join("\n");
    }
    files[`${root}/tsconfig.json`] = JSON.stringify(config);
    const scenario = { name: `random ${index}`, cwd: root, config: `${root}/tsconfig.json`, caseSensitive, files, symlinks, requests: [] };
    if (some(r, 0.3)) scenario.useSource = true;
    if (some(r, 0.1)) scenario.typings = r.choice([`${root}/node_modules`, `${root}/src`, "/w", "/cache/typings"]);
    const from = some(r, 0.1) && targets.length ? [...sources, ...targets] : sources;
    for (let i = 16; i > 0; i--) scenario.requests.push(request(r, from, all, root));
    scenario.requests.push({ ...request(r, sources, all, root), op: "files" });
    return scenario;
}

/// Windows drives and shares, where a file can be out of reach of a relative path.
function volumes(r, index) {
    const [root, far] = r.choice([["c:/w/app", "d:/other"], ["//server/share/app", "//server/else"], ["c:/w/app", "//server/share"]]);
    const files = { [`${root}/src/a.ts`]: 'import {} from "./b";', [`${root}/src/b.ts`]: "export {}", [`${far}/x/index.ts`]: "export {}", [`${far}/y.d.ts`]: "export {}", [`${root}/node_modules/dep/index.d.ts`]: "export {}" };
    const options = { noLib: true, types: [], module: r.choice(["esnext", "nodenext"]), allowImportingTsExtensions: true, noEmit: true };
    if (some(r, 0.6)) options.paths = { "@/*": ["./src/*", `${far}/*`], far: [`${far}/y`] };
    if (some(r, 0.4)) options.rootDirs = ["./src", far];
    files[`${root}/tsconfig.json`] = JSON.stringify({ compilerOptions: options, files: ["src/a.ts", "src/b.ts", `${far}/x/index.ts`, `${far}/y.d.ts`] });
    const names = Object.keys(files).filter((file) => file.endsWith(".ts"));
    return { name: `volumes ${index}`, cwd: root, config: `${root}/tsconfig.json`, caseSensitive: some(r, 0.5), files, symlinks: {}, requests: Array.from({ length: 12 }, () => request(r, names.filter((file) => !file.includes("node_modules")), names, root)) };
}

/// Namespaces that a module gives away with `export =`.
function ambient(r, index) {
    const one = (i) => {
        const name = r.choice(["ns", "other", "Deep.inner", "ns"]);
        const quoted = r.choice(["m", "pkg/sub", "./relative", "../up", "*.css"]) + (i || "");
        const inner = `namespace ${name} { class C {} ${some(r, 0.3) ? "namespace nested { class D {} }" : ""} }`;
        const left = r.choice([`export = ${name.split(".")[0]};`, `import alias = ${name.split(".")[0]}; export = alias;`, "export = missing;", "export default 1;", ""]);
        return `declare module "${quoted}" { ${inner} ${left} }`;
    };
    const files = {
        "/p/globals.d.ts": Array.from({ length: r.int(1, 3) }, (_, i) => one(i)).join("\n"),
        "/p/augments.ts": `export {}; declare module "${r.choice(["./other", "outside", "../x"])}" { interface A {} namespace inside { class E {} } } declare global { namespace G { class F {} } }`,
        "/p/other.ts": `export namespace exported { export const x = 1; } namespace local { const y = 1; }`,
        "/p/global.ts": "namespace top { export namespace middle.bottom { export const z = 1; } }",
        "/p/tsconfig.json": JSON.stringify({ compilerOptions: { noLib: true, types: [], module: r.choice(["esnext", "nodenext"]) } }),
    };
    const requests = [{ ...request(r, ["/p/other.ts", "/p/global.ts", "/p/globals.d.ts"], ["/p/other.ts"], "/p"), op: "ambient" }]; // only one, since it takes the trees
    return { name: `ambient ${index}`, cwd: "/p", config: "/p/tsconfig.json", caseSensitive: true, files, symlinks: {}, requests };
}

/// Packages whose single files are links to several places, which imports, type references and `types` find. The first
/// one decides what the folder is a link to.
function linkedFiles(r, index) {
    const files = {}, symlinks = {}, targets = [];
    for (const name of ["p", "@s/q"].slice(0, r.int(1, 2))) {
        const folder = some(r, 0.7) ? `/app/node_modules/@types/${name.replace("@s/", "s__")}` : `/app/node_modules/${name}`;
        for (const file of ["index.d.ts", "mod.d.ts", "sub/deep.d.ts"]) {
            const real = `/${r.choice(["defs", "impl"])}/${folder.split("/").at(-1)}/${file}`;
            files[some(r, 0.15) ? `${folder}/${file}` : real] = "export {};";
            if (files[real]) symlinks[`${folder}/${file}`] = real;
            targets.push(real, `${folder}/${file}`);
        }
    }
    const names = targets.filter((file) => file.includes("node_modules")).map((file) => file.slice("/app/node_modules/".length).replace(/(\/index)?\.d\.ts$/, ""));
    const sources = ["a.ts", "b.ts", "c.ts"].slice(0, r.int(1, 3));
    for (const file of sources) {
        const references = Array.from({ length: r.int(0, 1) }, () => `/// <reference types="${r.choice(names).replace("@types/", "")}" />`);
        files[`/app/${file}`] = [...references, ...Array.from({ length: r.int(0, 2) }, () => `import "${r.choice(names)}";`), "export {};"].join("\n");
    }
    const options = { noLib: true, module: "esnext", moduleResolution: r.choice(["bundler", "node10"]), types: some(r, 0.3) ? ["*"] : some(r, 0.3) ? [r.choice(names).replace("@types/", "")] : [] };
    files["/app/tsconfig.json"] = JSON.stringify({ compilerOptions: options, files: sources });
    const from = sources.map((file) => `/app/${file}`);
    const requests = targets.filter((file) => files[file]).map((to) => ({ ...request(r, from, [to], "/app"), to }));
    return { name: `linked files ${index}`, cwd: "/app", config: "/app/tsconfig.json", caseSensitive: some(r, 0.8), files, symlinks, requests };
}

export function randomScenarios(seed, count) {
    const r = random(seed * 7919 + 11);
    return Array.from({ length: count }, (_, i) => (i % 40 === 0 ? ambient(r, i) : i % 40 === 1 ? volumes(r, i) : i % 40 < 5 ? foreign(project(r, i)) : i % 40 < 9 ? linkedFiles(r, i) : project(r, i)));
}

/// The same project with folders whose letters have several small forms, which a host that ignores case tells apart or not.
function foreign(scenario) {
    const names = { "/w/app": "/w/σ", "/w/packages": "/w/ς", "/other": "/ß", "sub/": "ſ/", "internal/": "s/", "lib/": "\u212a/", "dist/": "k/" };
    return JSON.parse(Object.entries(names).reduce((text, [from, to]) => text.replaceAll(from, to), JSON.stringify(scenario)));
}

const ATOMS = ["a", "b", "/", "\\/", "@", "\\.", ".", "-", "\\d", "\\w", "\\s", "\\D", "\\W", "\\S", "[a-c]", "[^/]", "[\\w-]", "[[:alpha:]]", "[a\\]b]", "é", "K", "ſ", "\\x61", "\\x{e9}", "\\pL", "\\p{Greek}", "\\P{L}", "\\p{^lu}", "\\p{Uppercase_Letter}", "\\p{Any}", "\\P{assigned}", "\\p{Latn}", "\\p{Alphabetic}", "\\p{IsGreek}", "\\p{ascii}", "\\p{Cs}", "\\p{sc=Greek}", "\\x{d800}", "[^\\x00-\\x{10FFFF}]", "[\\D\\w]", "[^\\W_]", "[[:^digit:]/]", "[:word:]", "[[:foo:]]", "[a-", "[z-a]", "[]a]", "[^]a]", "[é-ü]", "[\\x{d000}-\\x{f000}]", "[a-\\d]", "[&&a]", "[a--b]", "[a~~b]", "[[a]b]", "#", " ", "&", "~", "index", "\\Qa.b\\E", "\\n", "\\t", "\\07", "\\C", "\\1", "\\k<n>", "\\e", "\\u0061", "\\-", "\\_"];
const GROUPS = ["(", "(", "(?:", "(?i:", "(?P<n>", "(?<n>", "(?=", "(?!", "(?<=", "(?i)(", "(?s:", "(?-i:", "(?U:", "(?m:", "(?x:", "(?#"];
const REPEATS = ["*", "+", "?", "*?", "+?", "??", "{2}", "{1,2}", "{1,}", "{,2}", "{2,1}", "**", "{1001}", "{0}", "{", "*+", "{501}", "{0,0}", "*(?i)*", "+(?i)?", "?(?i)+(?s)*", "{0,}(?i){1}(?i){0,1}", "{0}(?i)+", "{1,}(?i){2,}(?i)*(?i){0,0}", "{2}(?i){2}(?i)+"];
const EDGES = ["^", "$", "\\b", "\\B", "\\A", "\\z", "\\Z", "\\<", "\\G"];

function pattern(r, depth = 0) {
    let text = "";
    for (let i = r.int(1, 4); i > 0; i--) {
        const kind = r();
        if (kind < 0.12) text += r.choice(EDGES);
        else if (kind < 0.3 && depth < 3) text += r.choice(GROUPS) + pattern(r, depth + 1) + (some(r, 0.97) ? ")" : "");
        else if (kind < 0.36) text += `${r.choice(ATOMS)}|`;
        else text += r.choice(ATOMS);
        if (some(r, 0.25)) text += r.choice(REPEATS);
    }
    return depth || some(r, 0.6) ? text : `/${text}/${r.choice(["", "i", "i", "g", "ui", "z"])}`;
}

/// Patterns of `autoImportSpecifierExcludeRegexes` on many texts.
export function patternScenario(seed, count) {
    const r = random(seed * 104729 + 3);
    const pieces = ["a", "b", "ab", "/", "./", "../", "@s/pkg", "index", ".js", "é", "É", "K", "k", "ſ", "s", "-", "_", "1", "٣", " ", "\u00a0", "\n", "B", "A", "α", ".", "a.b", "\v", "\f", "\u0085", "\u2028", "\0"];
    const piece = () => r.choice(pieces);
    // Every piece alone too, or a character that only one class has is hardly ever what decides.
    const texts = [...pieces, ...Array.from({ length: 24 }, () => Array.from({ length: r.int(0, 5) }, piece).join(""))];
    const exclude = [...ATOMS, ...Array.from({ length: count }, () => pattern(r))];
    const files = { "/p/tsconfig.json": '{ "compilerOptions": { "noLib": true, "types": [] } }', "/p/a.ts": "" };
    return { name: "patterns", cwd: "/p", config: "/p/tsconfig.json", caseSensitive: true, files, symlinks: {}, requests: texts.map((to) => ({ from: "/p/a.ts", to, op: "excluded", exclude })) };
}
