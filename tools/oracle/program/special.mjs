// Scenarios for states that the test suite and random projects never or hardly ever reach.
const cwd = "/w/p0";
const json = (value) => JSON.stringify(value);
const pkg = (name, version = "1.0.0", rest = {}) => json({ name, version, types: "index.d.ts", ...rest });

/// Each with one difference in a file: an editor changes it and nothing else.
const edited = (name, files, file, texts, compilerOptions = {}) => ({
    name, files: { ...files, [file]: texts[0], [`${cwd}/tsconfig.json`]: json({ compilerOptions }) }, edits: texts.slice(1).map((text) => ({ path: file, text })),
});

const dep = { [`${cwd}/node_modules/dep/index.d.ts`]: "export const x: number;\n", [`${cwd}/node_modules/dep/package.json`]: pkg("dep") };
const twice = Object.fromEntries(
    ["a", "b"].flatMap((user) => [
        [`${cwd}/node_modules/${user}/index.d.ts`, 'export * from "dep";\n'],
        [`${cwd}/node_modules/${user}/package.json`, pkg(user)],
        [`${cwd}/node_modules/${user}/node_modules/dep/index.d.ts`, "export const x: number;\n"],
        [`${cwd}/node_modules/${user}/node_modules/dep/package.json`, pkg("dep")],
    ]),
);
const runtime = (name) => ({ [`${cwd}/node_modules/${name}/jsx-runtime.d.ts`]: "export const jsx: number;\n", [`${cwd}/node_modules/${name}/package.json`]: pkg(name) });

/// The package `p1` is a link to a project, or its folder has links to the project's outputs.
const linked = (link, compilerOptions, rest = {}) => ({
    files: {
        [`${cwd}/tsconfig.json`]: json({ compilerOptions: { module: "esnext", moduleResolution: "bundler", preserveSymlinks: true, ...compilerOptions }, files: ["a.ts"], references: [{ path: "../p1" }] }),
        [`${cwd}/a.ts`]: 'import "p1";\nimport "p1/dist/b";\n',
        "/w/p1/tsconfig.json": json({ compilerOptions: { composite: true, outDir: "dist", rootDir: "src", module: "commonjs" }, include: ["src"] }),
        "/w/p1/package.json": pkg("p1", "1.0.0", { types: "dist/index.d.ts" }),
        "/w/p1/src/index.ts": 'export * from "./b";\n',
        "/w/p1/src/b.ts": "export const b = 1;\n",
        "/w/p1/dist/index.d.ts": 'export * from "./b";\n',
        "/w/p1/dist/b.d.ts": "export declare const b = 1;\n",
        ...link,
    },
    ...rest,
});
const folderLink = { [`${cwd}/node_modules/p1`]: { symlink: "/w/p1" } };

/// A package whose files are links into two folders. One file is found by an import and by a type reference.
const scattered = (source, types) => ({
    name: `links of one package into two folders, ${json([source, types])}`,
    files: {
        [`${cwd}/tsconfig.json`]: json({ compilerOptions: { module: "esnext", moduleResolution: "bundler", types }, files: ["a.ts"] }),
        [`${cwd}/a.ts`]: source,
        [`${cwd}/node_modules/p/index.d.ts`]: { symlink: "/defs/p/index.d.ts" },
        [`${cwd}/node_modules/p/mod.d.ts`]: { symlink: "/impl/p/mod.d.ts" },
        "/defs/p/index.d.ts": "export {};\n",
        "/impl/p/mod.d.ts": "export {};\n",
    },
});

/// Two such packages, imported by these names in each file. The last name decides where a package leads. Go goes through a small map in the order of
/// its entries from a random start, so it never gives some of the pairs.
const scatteredNames = (...files) => ({
    name: `links of two packages into four folders, ${json(files)}`,
    files: {
        [`${cwd}/tsconfig.json`]: json({ compilerOptions: { module: "esnext", moduleResolution: "bundler", types: [] }, files: files.map((_, i) => `${i}.ts`) }),
        ...Object.fromEntries(files.map((names, i) => [`${cwd}/${i}.ts`, names.map((name) => `import "${name}";\n`).join("")])),
        ...Object.fromEntries(["x/a", "x/b", "y/c", "y/d"].flatMap((file) => {
            const real = `/store${file.slice(1)}${file.slice(1)}.d.ts`;
            return [[real, "export {};\n"], [`${cwd}/node_modules/${file}.d.ts`, { symlink: real }]];
        })),
    },
});

/// A library file that is a file of the project, too.
const library = (name, files, config) => ({ name, files: { ...files, [`${cwd}/tsconfig.json`]: json(config) } });
const replaced = { [`${cwd}/node_modules/@typescript/lib-es5/index.d.ts`]: "interface Replaced { a: string }\nexport {};\n", [`${cwd}/node_modules/@typescript/lib-es5/package.json`]: json({ name: "@typescript/lib-es5", version: "1.0.0", type: "module" }) };
const nodenext = { module: "nodenext", libReplacement: true, lib: ["es5"] };

/// Projects that write the same config with two casings, each in the files of `order`.
const casing = (order, useSource) => {
    const project = (references, more = {}) => json({ compilerOptions: { composite: true, noLib: true, outDir: "dist" }, files: ["index.ts"], references: references.map((p) => ({ path: `../${p}` })), ...more });
    const files = { [`${cwd}/tsconfig.json`]: json({ compilerOptions: { noLib: true }, files: ["a.ts"], references: Object.keys(order).filter((p) => p.length === 1).map((p) => ({ path: `../${p}` })) }), [`${cwd}/a.ts`]: 'import "../shared";\nimport "../Below/index";\n' };
    for (const [name, references] of Object.entries(order)) Object.assign(files, { [`/w/${name}/tsconfig.json`]: project(references), [`/w/${name}/index.ts`]: "export {};\n" });
    return { name: `one config with two casings, ${json(order)}, ${useSource}`, files, useSource, onlyAnyCase: true };
};
const casings = [
    { a: ["SHARED"], b: ["shared"], shared: ["missing"] }, { a: ["shared"], b: ["SHARED"], shared: ["missing", "BELOW"], below: ["gone"] },
    { a: ["Shared", "b"], b: ["SHARED", "Below"], shared: ["BELOW", "missing"], below: ["shared", "GONE"] }, { a: ["b", "Shared"], b: ["A", "sHared"], shared: ["B", "missing"] },
];

/// A config or a package.json with many levels.
const deep = (levels) => {
    const list = "[".repeat(levels) + "]".repeat(levels);
    const config = (more) => json({ compilerOptions: { composite: true }, files: ["index.ts"], extra: "LIST", ...more }).replace('"LIST"', () => list);
    return { name: `${levels} levels`, files: {
        [`${cwd}/tsconfig.json`]: json({ references: [{ path: "../a" }, { path: "../b" }], files: ["a.ts"], extends: "../base.json" }), [`${cwd}/a.ts`]: 'import "dep";\nimport "../a";\nimport "../b";\n', "/w/base.json": `{ "extra": ${list} }`,
        "/w/a/tsconfig.json": config(), "/w/b/tsconfig.json": config(), "/w/a/index.ts": "export {};\n", "/w/b/index.ts": "export {};\n",
        ...dep, [`${cwd}/node_modules/dep/package.json`]: pkg("dep", "1.0.0", { extra: "LIST" }).replace('"LIST"', () => list),
    } };
};

/// Many files that are library files and files of the project: threads load both at once, and one must not get the result of the other.
const LIBRARIES = ["es5", "es2015/core", "es2015/promise", "es2015/iterable", "es2015/proxy", "es2016/intl", "es2017/date", "es2017/object", "es2018/promise", "es2019/array", "es2020/string", "es2021/weakref"];
const allReplaced = Object.fromEntries(LIBRARIES.flatMap((name) => {
    const folder = `${cwd}/node_modules/@typescript/lib-${name}`;
    return [[`${folder}/index.d.ts`, "interface Replaced { a: string }\nexport {};\n"], [`${folder}/package.json`, json({ type: "module", types: "index.d.ts" })]];
}));
const importsOfLibraries = LIBRARIES.map((name) => `import "@typescript/lib-${name}";\n`).join("");

/// The name that stands for the automatic types of the project, as a real file.
const INFERRED = "__inferred type names__";
const inferred = (config, extra = {}) => ({ name: `a file with the name of the automatic types, ${json(config)}`, files: {
    ...dep, "/w/node_modules/@types/node/index.d.ts": "declare var node: 1;\n", [`${cwd}/tsconfig.json`]: json(config), [`${cwd}/${INFERRED}.ts`]: 'import "dep";\n', [`${cwd}/a.ts`]: `import "./${INFERRED}";\n`, ...extra,
} });

export function specialScenarios() {
    const react = { module: "esnext", moduleResolution: "bundler", jsx: "react-jsx" };
    const scenarios = [
        library("many library files that a file imports", { ...allReplaced, [`${cwd}/a.ts`]: importsOfLibraries }, { compilerOptions: { ...nodenext, lib: LIBRARIES.map((name) => name.replace("/", ".")) }, files: ["a.ts"] }),
        library("a library file that a file imports", { ...replaced, [`${cwd}/a.ts`]: 'import "@typescript/lib-es5";\n' }, { compilerOptions: nodenext, files: ["a.ts"] }),
        library("a library file behind a link", { "/w/lib/index.d.ts": "interface Replaced { a: string }\n", "/w/lib/package.json": pkg("@typescript/lib-es5", "1.0.0", { types: "index.d.ts" }), [`${cwd}/node_modules/@typescript/lib-es5`]: { symlink: "/w/lib" }, [`${cwd}/a.ts`]: "export {};\n" }, { compilerOptions: nodenext, files: ["a.ts"] }),
        library("a library file that is a root file", { ...replaced, [`${cwd}/a.ts`]: "export {};\n" }, { compilerOptions: nodenext, files: ["a.ts", "node_modules/@typescript/lib-es5/index.d.ts"] }),
        library("a library file that a path names", { ...replaced, [`${cwd}/a.ts`]: '/// <reference path="./node_modules/@typescript/lib-es5/index.d.ts" />\n/// <reference lib="es5" />\nexport {};\n' }, { compilerOptions: { ...nodenext, lib: ["es2015"] }, files: ["a.ts"] }),
        edited("the way to import it", { ...dep, [`${cwd}/package.json`]: json({ type: "module" }) }, `${cwd}/a.ts`, ['import type { x } from "dep" with { "resolution-mode": "import" };\n', 'import type { x } from "dep" with { "resolution-mode": "require" };\n', 'import x = require("dep");\n', 'import x from "dep";\n', 'import x from "dep";\nx;\n'], { module: "nodenext" }),
        edited("the package of the JSX runtime", { ...runtime("react"), ...runtime("preact") }, `${cwd}/a.tsx`, ["/** @jsxImportSource react */\nexport const a = <b />;\n", "/** @jsxImportSource preact */\nexport const a = <b />;\n", "/** @jsxImportSource preact */\nexport const a = <c />;\n", "export const a = <c />;\n"], react),
        ...["a", "b"].map((user) => edited(`a package that is there twice, copy in ${user}`, { ...twice, [`${cwd}/a.ts`]: 'import "a";\nimport "b";\n' }, `${cwd}/node_modules/${user}/node_modules/dep/index.d.ts`, ["export const x: number;\n", "export const x: string;\n"], react)),
    ];
    for (const useSource of [false, true]) for (const [kind, link] of Object.entries({
        "a folder": folderLink,
        "files": { [`${cwd}/node_modules/p1/package.json`]: pkg("p1", "1.0.0", { types: "dist/index.d.ts" }), [`${cwd}/node_modules/p1/dist/index.d.ts`]: { symlink: "/w/p1/dist/index.d.ts" }, [`${cwd}/node_modules/p1/dist/b.d.ts`]: { symlink: "/w/p1/dist/b.d.ts" } },
    })) for (const options of [{}, { preserveSymlinks: false }, { module: "nodenext", moduleResolution: "nodenext" }]) scenarios.push({ name: `links to outputs through ${kind}, ${useSource ? "in an editor, " : ""}${json(options)}`, ...linked(link, options, { useSource }) });
    const imports = ['import "p";\nimport "p/mod";\n', 'import "p/mod";\nimport "p";\n'], references = ["p", "p/mod"];
    for (const source of imports) for (const types of [[], ["p"], ["p/mod"]]) for (const name of ["", ...references]) scenarios.push(scattered(`${name && `/// <reference types="${name}" />\n`}${source}`, types));
    const twoNames = ["x/a", "x/b", "x/a.js", "y/c", "y/d", "y/c.js"];
    scenarios.push(scatteredNames(["x/a", "x/b", "y/c"], ["x/a", "y/d"]), scatteredNames(twoNames), scatteredNames(["x/b", "y/c"], twoNames), scatteredNames(["x/a", "x/b", "x/a", "y/c", "y/d", "y/c"]));
    for (const order of casings) for (const useSource of [false, true]) scenarios.push(casing(order, useSource));
    const commonjs = { module: "commonjs" };
    for (const compilerOptions of [commonjs, { ...commonjs, types: ["*"] }, { ...commonjs, types: ["node", "gone"] }]) for (const files of [[`${INFERRED}.ts`, "a.ts"], ["a.ts", `${INFERRED}.ts`], ["a.ts"], undefined]) scenarios.push(inferred({ compilerOptions, files }));
    const loud = INFERRED.replace("inferred", "INFERRED"), importsLoud = `import "./${loud}";\n`;
    for (const compilerOptions of [commonjs, { ...commonjs, types: ["*"] }, { ...commonjs, types: ["*"], forceConsistentCasingInFileNames: false }]) {
        scenarios.push(inferred({ compilerOptions, files: ["a.ts"] }, { [`${cwd}/a.ts`]: importsLoud }));
        scenarios.push(inferred({ compilerOptions, files: [`${loud}.ts`, "a.ts"] }));
        scenarios.push(inferred({ compilerOptions, files: ["b.ts"] }, { [`${cwd}/b.ts`]: "export {};\n", "/w/node_modules/@types/node/index.d.ts": `import "../../../p0/${loud}";\n` }));
    }
    for (const levels of [500, 5_000]) scenarios.push(deep(levels));
    return [true, false].flatMap((caseSensitive) => scenarios.filter((s) => !(s.onlyAnyCase && caseSensitive)).map((s) => ({ ...s, name: `${s.name}${caseSensitive ? "" : ", any case"}`, cwd, config: `${cwd}/tsconfig.json`, caseSensitive, smallLibs: true, args: [] })));
}
