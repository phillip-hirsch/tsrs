#!/usr/bin/env node
// Makes random scenarios for tools/oracle/module/main.go: small trees of packages with few names, so that files, links, package.json fields and
// requests often meet. The scenarios of the test suite are tidy; these have files in each other's way, links to links and fields of a wrong type.
//
//   node tools/oracle/module/trees.mjs [--count 100] [--seed 1] > scenarios.jsonl
import path from "node:path";
import { args, isMain, main, random } from "../../lib/cli.mjs";

const EXTENSIONS = [".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mts", ".d.mts", ".mjs", ".cts", ".d.cts", ".cjs", ".json", ".d.json.ts", ".vue", ".d.vue.ts", ".x.vue", ".css", ".d.css.ts", ""];
const COMMON = [".ts", ".d.ts", ".js", ".ts", ".d.ts", ".js", ".tsx", ".d.mts", ".mjs", ".vue", ".json"];
const STEMS = ["index", "index", "a", "b", "lib", "main", "a.b", "types", "A"];
const FOLDERS = ["", "", "", "lib/", "dist/", "src/", "lib/a/", "lib/index/", "node_modules/b/", "a/", "index/", "types/"];
const PACKAGES = ["a", "b", "c", "@s/a", "@s/b", "@types/a", "@types/b", "@types/s__a", "@types/node", "@types/a", "a", "b", "lib", "A", "a.js", "x.vue"];
const CONDITIONS = ["import", "require", "types", "node", "default", "browser", "custom", "types@>=5", "types@<5", "types@>=99", "types@x"];
const DIRECTORIES = ["", "/p", "/p", "/p", "/p/src", "/p/src/deep", "/q"];

/// With `changes`, the requests also write and remove files, and ask again afterwards.
export function randomScenario(seed, changes = false) {
    const next = random(seed);
    const below = (n) => Math.floor(next() * n);
    const chance = (p) => next() < p;
    const pick = (list) => list[below(list.length)];
    const many = (most, make) => Array.from({ length: below(most + 1) }, make);
    const pickSome = (list, most) => many(most, () => pick(list));
    const some = (p, make) => (chance(p) ? make() : undefined);

    const caseSensitive = chance(0.7);
    const canonical = (path) => (caseSensitive ? path : path.toLowerCase());
    const files = new Map(); // canonical path to [path, text or link]
    const folders = new Map([["", ""]]);
    /// Puts a file where nothing is in its way, since a file system can't have what the generator may think of.
    function add(path, content) {
        const parts = path.split("/").slice(1);
        if (parts.includes("") || files.has(canonical(path)) || folders.has(canonical(path))) return;
        const above = parts.slice(0, -1).map((_, i) => `/${parts.slice(0, i + 1).join("/")}`);
        if (above.some((folder) => files.has(canonical(folder)))) return;
        for (const folder of above) if (!folders.has(canonical(folder))) folders.set(canonical(folder), folder);
        files.set(canonical(path), [path, content]);
    }

    const fileName = () => pick(FOLDERS) + pick(STEMS) + pick(chance(0.8) ? COMMON : EXTENSIONS);
    const withoutExtension = (name) => name.replace(/(\.d)?\.[a-z]+$/, "");
    let names = []; // of the files of the package that is being made
    const emitted = (name) => name.replace(/\.(d\.)?([cm]?)tsx?$/, ".$2js");
    const target = () => {
        if (names.length && chance(0.6)) {
            const name = pick(names);
            return "./" + (chance(0.4) ? name : chance(0.5) ? emitted(name) : chance(0.5) ? withoutExtension(name) : name.replace(/[^/]*?(\.[a-z.]+)?$/, "*$1"));
        }
        const name = pick([fileName, fileName, () => withoutExtension(fileName()), () => pick(FOLDERS), () => `${pick(FOLDERS)}*`, () => `${pick(FOLDERS)}*${pick(COMMON)}`])();
        const start = pick(["./", "./", "./", "./", "", "../", "./../", "/", "./node_modules/", "././", "./lib/../", "./x://a/../"]);
        return start + (chance(0.05) ? pick(["..\\", "a\\..\\", "lib\\", ".\\", "node_modules\\b\\", "\\"]) : "") + name;
    };
    /// A value for a member that has to be text, which it is most of the time.
    const textOr = (make) => (chance(0.93) ? make() : pick([null, 1, true, [], {}, "", ["x"]]));
    const specifierIn = (name) => (chance(0.6) ? withoutExtension(name) : chance(0.5) ? name : emitted(name));

    function exportTarget(depth = 0) {
        const kind = below(depth > 2 ? 6 : 12);
        if (kind < 6) return kind === 0 ? pick([null, "", "a", "b/lib/a", 0, false, "./"]) : target();
        if (kind < 8) return many(3, () => exportTarget(depth + 1));
        return Object.fromEntries(Array.from({ length: 1 + below(3) }, () => [pick(chance(0.95) ? CONDITIONS : ["./a", "1", ""]), exportTarget(depth + 1)]));
    }
    const pattern = (start) => start + pick(["", "", pick(FOLDERS)]) + pick(["*", "*", "a*", "*.js", "*.ts", "a/*", "lib/*", "*/", "a*b", "index", "a", "a.js", "lib/a", "lib/", ""]);
    const exportMap = () => (chance(0.35) ? exportTarget() : Object.fromEntries(Array.from({ length: 1 + below(4) }, () => [chance(0.3) ? "." : pattern(chance(0.96) ? "./" : ""), exportTarget()])));
    // Keys start with `#` and targets do not: Go never ends when an import leads to itself.
    const importMap = () => (chance(0.05) ? exportTarget() : Object.fromEntries(Array.from({ length: 1 + below(4) }, () => [pattern(pick(["#", "#", "#a/", "#/"])), chance(0.3) ? pick(["a", "b/lib/a", "@s/a", "a/*", "node:fs", "fs"]) : exportTarget()])));
    const pathMap = () => Object.fromEntries(Array.from({ length: 1 + below(3) }, () => [pattern(pick(["", "", "a/", "lib/"])), chance(0.95) ? Array.from({ length: 1 + below(2) }, () => (chance(0.95) ? target() : 1)) : target()]));
    const versions = () => (chance(0.05) ? target() : Object.fromEntries(Array.from({ length: 1 + below(2) }, () => [pick([">=5", "*", ">=4", "<5", "7", ">=99", "x.y", "", "<=7.0"]), chance(0.95) ? pathMap() : pick([[], "x", null])])));

    function packageJson(name) {
        const json = {
            name: some(0.9, () => textOr(() => (chance(0.9) ? name : pick(PACKAGES)))),
            version: some(0.8, () => textOr(() => pick(["1.0.0", "2.1.0", "0.0.0-x", "x"]))),
            type: some(0.4, () => textOr(() => pick(["module", "commonjs", "x"]))),
            main: some(0.5, () => textOr(target)),
            types: some(0.3, () => textOr(target)),
            typings: some(0.15, () => textOr(target)),
            tsconfig: some(0.1, () => textOr(target)),
            typesVersions: some(0.2, versions),
            exports: some(0.35, exportMap),
            imports: some(0.3, importMap),
            peerDependencies: some(0.2, () => (chance(0.9) ? Object.fromEntries(pickSome(PACKAGES, 3).map((dependency) => [dependency, chance(0.95) ? "*" : 1])) : pick([1, [], "a"]))),
        };
        const text = JSON.stringify(json);
        return chance(0.03) ? pick(["", "{", "[]", "null", text + "x", text.slice(1), "\uFEFF" + text]) : text;
    }

    const homes = []; // of packages
    function addPackage(home, name, from) {
        names = many(7, fileName).concat(chance(0.6) ? `index${pick(COMMON)}` : []);
        homes.push({ home, name, names, from });
        if (chance(0.9)) add(`${home}/package.json`, packageJson(name));
        if (chance(0.15)) add(`${home}/${pick(FOLDERS)}package.json`, packageJson(name));
        for (const file of names) add(`${home}/${file}`, chance(0.9) ? "" : "export {};");
    }
    for (let i = 1 + below(6); i > 0; i--) {
        const name = pick(PACKAGES);
        const directory = pick(DIRECTORIES);
        if (chance(0.3)) {
            // As pnpm does it.
            const store = pick([`/store/${name}`, `/??/${name}`, `${directory}/node_modules/.pnpm/${name.replace("/", "+")}@1/node_modules/${name}`, `/p/packages/${name}`]);
            addPackage(store, name, directory);
            add(`${directory}/node_modules/${name}`, { symlink: chance(0.95) ? store : "/nowhere" });
        } else addPackage(`${directory}/node_modules/${name}`, name, directory);
    }
    names = [];
    // A package that imports itself, whose package.json names files that are not built yet.
    const isProject = chance(0.3);
    if (isProject) {
        const name = pick(PACKAGES);
        const sources = Array.from({ length: 2 + below(5) }, () => pick(["src/", "src/", "", "lib/", "../"]) + pick(FOLDERS.slice(0, 7)) + pick(STEMS) + pick(COMMON));
        for (const source of sources) add(path.posix.join("/p", source), "");
        names = sources.map((source) => (chance(0.8) ? emitted(source.replace(/^src\//, "")).replace(/^/, pick(["dist/", "dist/", "lib/", "types/", ""])) : source));
        const json = JSON.parse(JSON.stringify({ name, version: "1.0.0", type: some(0.3, () => "module"), exports: some(0.8, exportMap), imports: some(0.6, importMap), main: some(0.3, target) }));
        add("/p/package.json", JSON.stringify(json));
        for (let i = 0; i < 2; i++) homes.push({ home: "/p", name, names: sources.map((source) => source.replace(/^src\//, "")), from: "/p/src" });
        names = [];
    }
    for (const directory of new Set(pickSome(DIRECTORIES, 2))) if (chance(0.7)) add(`${directory}/package.json`, packageJson(pick(PACKAGES)));
    for (let i = 4 + below(8); i > 0; i--) add(`${pick(DIRECTORIES)}/${fileName()}`, "");
    for (let i = below(4); i > 0; i--) {
        const known = [...files.values()].map(([path]) => path).concat([...folders.values()].filter(Boolean));
        add(`${pick([...folders.values()])}/${pick(["link", "a", "lib", "index.ts", "index.d.ts", "a.ts", "b.js", "node_modules"])}`, { symlink: chance(0.9) ? pick(known) : "/nowhere" });
        // Windows would ask the network for such a path, so the real disk refuses it. A file system in memory doesn't.
        if (chance(0.1)) add(`/??/${pick(["link", "a.ts", "node_modules"])}`, { symlink: pick(known) });
    }

    const relative = () => pick(["./", "./", "../", "../../", "./lib/", "../src/", ".", "..", "./..", "./link/", "/p/", "/", "/p/node_modules/a/"]);
    function moduleName({ name, names } = pick(homes)) {
        const real = name.startsWith("@types/") ? name.slice(7).replace(/(.+)__/, "@$1/") : name;
        const file = names.length ? pick(names) : fileName();
        return pick([
            () => real,
            () => real,
            () => real,
            () => `${real}/${specifierIn(file)}`,
            () => `${real}/${specifierIn(file)}`,
            () => `${real}/${specifierIn(file)}`,
            () => `${real}/${specifierIn(fileName())}`,
            () => `${real}/${pick(FOLDERS)}`,
            () => `${real}/${chance(0.7) ? specifierIn(file) : pick(["lib\\a", "a\\..\\b", "..\\a", ".\\a", "lib\\", "node_modules\\b\\a", "\\a"])}`,
            () => relative() + specifierIn(fileName()),
            () => relative() + specifierIn(fileName()),
            () => relative() + pick(["", "/", ...FOLDERS]),
            () => `#${isProject && chance(0.6) ? specifierIn(file) : pick(["", "a", "a/", "a/b", "/a", "lib/a", "index", "a.js"])}`,
            () => pick(["", "@s", "@", "fs", "node:fs", "a//b", "a/./b", "a/../b", "*", "a/*", "http://x/a", "link/a", ".a", "@s/", "\\a", ".\\a"]),
            () => pick(PACKAGES),
        ])();
    }
    const containing = ({ home, from } = pick(homes)) => {
        const chosen = chance(0.55) ? `${from}/${pick(FOLDERS.slice(0, 6))}x.ts` : chance(0.5) ? `${pick(DIRECTORIES)}/x.ts` : `${home}/${pick(FOLDERS)}x.ts`;
        return chosen.replace(/^\/+/, "/");
    };
    /// A name and a file that may well know it.
    const nameAndFile = () => {
        const home = pick(homes);
        const file = containing(home);
        if (chance(0.7)) return { name: moduleName(home), file };
        const name = path.posix.relative(path.posix.dirname(file), pick([...files.values()])[0]);
        return { name: (name.startsWith("../") ? "" : "./") + specifierIn(name), file };
    };

    const mapping = () => ({ list: Array.from({ length: 1 + below(2) }, () => ({ extensions: pick([[".vue"], [".x.vue"], [".vue", ".css"], [".css"], [".VUE"]]), include: some(0.4, () => pickSome(["**/*", "src/**/*", "p/**/*.vue", "*.vue", "p/src", ""], 2)) })) });
    const mode = () => pick([0, 1, 1, 99, 99]);
    const compilerOptions = () => ({
        module: pick([0, 1, 1, 5, 99, 99, 100, 101, 102, 199, 199, 200]),
        moduleResolution: pick([0, 0, 0, 0, 1, 2, 3, 99, 100, 100]),
        jsx: pick([0, 0, 0, 1, 2, 4]),
        resolveJsonModule: some(0.3, () => chance(0.7)),
        allowJs: some(0.3, () => chance(0.7)),
        noDtsResolution: some(0.08, () => true),
        preserveSymlinks: some(0.12, () => true),
        resolvePackageJsonExports: some(0.12, () => chance(0.5)),
        resolvePackageJsonImports: some(0.12, () => chance(0.5)),
        allowArbitraryExtensions: some(0.1, () => true),
        customConditions: some(0.2, () => pickSome(["custom", "browser", "default"], 2)),
        moduleSuffixes: some(0.12, () => pick([[".b", ""], [""], [".b"], ["", ".b"], [".native", ".b", ""]])),
        rootDirs: some(0.15, () => pickSome(["/p/src", "/p", "/q", "/", "/p/lib", "src", "/P"], 3)),
        typeRoots: some(0.2, () => pickSome(["/p/node_modules/@types", "/p/types", "/node_modules", "types", "/p/node_modules"], 2)),
        types: some(0.4, () => pickSome(["*", "a", "b", "node", "@s/a"], 3)),
        ...some(0.35, () => ({ paths: Object.entries(pathMap()).map(([key, values]) => [key, [].concat(values).map(String)]), pathsBasePath: pick(["/p", "/", "/p/src", "/p/node_modules"]) })),
        outDir: some(isProject ? 0.7 : 0.12, () => pick(["/p/dist", "/p/lib", "dist"])),
        declarationDir: some(isProject ? 0.4 : 0.08, () => pick(["/p/types", "/p/lib"])),
        rootDir: some(isProject ? 0.6 : 0.12, () => pick(["/p/src", "/p"])),
        configFilePath: some(isProject ? 0.8 : 0.5, () => pick(["/p/tsconfig.json", "/tsconfig.json"])),
    });

    const requests = Array.from({ length: 12 + below(16) }, () => ({ kind: "module", ...nameAndFile(), mode: mode() }));
    requests.push(...many(5, () => ({ kind: "type", name: pick([() => moduleName(), () => pick(["a", "b", "node", "@s/a"])])(), file: chance(0.7) ? containing() : pick(["/p", "/p/src", ""]) + "/__inferred type names__.ts", mode: mode() })));
    requests.push(...many(1, () => ({ kind: "package", ...nameAndFile(), mode: mode() })));
    requests.push(...many(1, () => ({ kind: "config", ...nameAndFile(), mode: 1 })));
    requests.push(...many(2, () => {
        const { name, from } = pick(homes);
        return { kind: "entrypoints", name, file: chance(0.9) ? from || "/" : pick(DIRECTORIES) || "/", mode: 0, search: chance(0.5) };
    }));
    const include = () => pick(["**/*", "src", "*", "**/*.ts", "node_modules/**/*", "p/**/a*", "**/node_modules/*", "lib/../src/*", "./src/**/*", "**/lib/*.d.ts", "../p/*", "?.ts", "/p/lib/**/*", "**/.*/*", "link/**/*", "**", ""]);
    requests.push(...many(2, () => ({ kind: "glob", name: "", file: pick(DIRECTORIES) || "/", mode: 0, extensions: pick([undefined, [".ts", ".tsx", ".d.ts"], [".js", ".vue"], []]), includes: some(0.9, () => [include(), ...many(2, include)]), excludes: some(0.5, () => many(2, include)), depth: chance(0.8) ? 0 : 1 + below(4) })));
    requests.push(...many(1, () => ({ kind: "walk", name: "", file: pick([...DIRECTORIES, "/link", "/p/link", "/p/a"]) || "/", mode: 0 })));
    const place = () => pick([...files.values()].map(([path]) => path).concat([...folders.values()].filter(Boolean), "/nowhere", "/p/link/a", "/p/node_modules/a/lib"));
    requests.push(...many(3, () => ({ kind: pick(["list", "stat", "read"]), name: "", file: chance(0.9) ? place() : place().toUpperCase(), mode: 0 })));

    const cached = some(0.3, () => true);
    next.shuffle(requests);
    if (changes) {
        // Go reads directories ahead when it looks for entry points, also ones that it then has no use for. So the cache knows more in Go.
        if (cached) requests.splice(0, requests.length, ...requests.filter(({ kind }) => kind !== "entrypoints"));
        const lookups = requests.filter(({ kind }) => kind !== "glob");
        const known = [...files.values()].map(([file]) => file).concat([...folders.values()].filter(Boolean));
        const otherCase = (file) => (chance(0.2) ? file.replace(/[^/]*$/, (name) => (chance(0.5) ? name.toUpperCase() : name.toLowerCase())) : file);
        for (let i = 0; i < 12; i++) {
            requests.push(...many(3, () => pick(lookups)));
            if (cached && chance(0.2)) requests.push({ kind: "cache", name: pick(["clear", "clear", "disable", "enable"]), file: "/", mode: 0 });
            const file = otherCase(chance(0.7) ? pick(known) : `${pick([...folders.values()]) ?? ""}/${pick(["new", "a", "lib"])}/${pick(["a.ts", "index.d.ts", "package.json"])}`);
            const again = { file, name: "", mode: 0 };
            // Go's file system in memory differs from a disk in three ways: it can't write to a file at the root, a file that is written through a link gets
            // the name of the link, and a file info in the cache gets the new time of its file.
            const isLink = typeof files.get(canonical(file))?.[1] === "object";
            const kind = pick(["write", "write", "append", "remove", "remove", "times"]);
            const isOdd = kind === "times" ? cached : kind !== "remove" && (isLink || file.lastIndexOf("/") === 0);
            requests.push({ ...again, kind: isOdd ? "remove" : kind, mode: below(9), text: pick(["", "text", '{"main":"./lib"}', '{"types":"a"}']) });
            requests.push({ ...again, kind: pick(["stat", "read"]) }, { ...again, kind: pick(["list", "walk"]), file: chance(0.5) ? file : path.posix.dirname(file) });
        }
    }

    const references = chance(0.15) ? Array.from({ length: 1 + below(2) }, (_, i) => ({ config: `/q/tsconfig${i}.json`, options: compilerOptions(), mappers: some(0.5, mapping) })) : [];
    for (const request of requests) if (references.length && ["module", "type", "package"].includes(request.kind) && chance(0.5)) request.redirect = 1 + below(references.length);
    return {
        name: `random/${seed}`,
        cwd: pick(["/", "/p", "/p", "/p/src"]),
        caseSensitive,
        cached,
        files: Object.fromEntries(files.values()),
        options: compilerOptions(),
        requests,
        mappers: some(0.2, () => ({ ...mapping(), sources: some(0.5, () => [...files.values()].map(([path]) => path).filter((path) => /\.(vue|css)$/.test(path) && chance(0.6))), sourceExtensions: some(0.5, () => pickSome([".vue", ".css", ".x.vue"], 2)) })),
        references: references.length ? references : undefined,
        typings: some(0.1, () => pick(["/q", "/typings", "/p/node_modules"])),
        static: some(0.05, () => [...new Map(many(4, () => ({ name: moduleName() || "a", directory: some(0.5, () => pick(DIRECTORIES) || "/"), mode: some(0.5, mode), file: some(0.8, () => "/p/static.ts") })).map((entry) => [JSON.stringify([entry.name, canonical(entry.directory ?? ""), entry.mode]), entry])).values()]),
    };
}

export const randomScenarios = (seed, count, changes) => Array.from({ length: count }, (_, i) => JSON.stringify(randomScenario(seed * 1_000_000 + i, changes))).join("\n") + "\n";

if (isMain(import.meta.url))
    main(() => {
        const options = args("Make random scenarios", { count: 100, seed: 1 });
        process.stdout.write(randomScenarios(Number(options.seed), Number(options.count)));
    });
