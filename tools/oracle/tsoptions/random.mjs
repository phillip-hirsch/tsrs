// Random scenarios for tools/oracle/tsoptions/main.go: command lines and configs that are often wrong. The names and values come from small lists,
// so that configs extend each other in circles, globs meet, and options appear twice. Every scenario is small: the largest has about 60 files.
import { optionKind } from "../../../ts-ref/tools/scripts/tsc/options-model.ts";
import { options as model } from "../../../ts-ref/tools/scripts/tsc/options.ts";
import { random } from "../../lib/cli.mjs";
import { withMarks } from "../blood.mjs";

const kindOf = (option) => option.kind ?? optionKind(option);
const compilerOptions = model.compilerOptions.filter((o) => o.declaration).map((o) => ({ name: o.name, kind: kindOf(o), short: o.declaration.shortName }));
/// Go also reads these names, but its errors and its merging of configs don't know them.
const otherNames = model.compilerOptions.flatMap((o) => (o.parseAliases ?? []).map((name) => ({ name, of: o.name })));
const buildOptions = model.buildOptions.map((o) => ({ name: o.name, kind: kindOf(o), short: o.shortName }));
const acquisitionOptions = model.typeAcquisition.map((o) => ({ name: o.name, kind: kindOf(o) }));
const elementKind = (name) => model.elements[name]?.kind ?? "String";
const enumNames = (name) => model.enumMaps[name].values.map((entry) => entry.name);
const TEXTS = ["true", "false", "null", "True", "1", "0", "-1", "3.5", "1e3", " 5", "5x", "", " ", "a", "a,b", ",a,,b,", "-x,y", "es6", "ES2020", "es6,dom", "es6, dom ,bogus", "undefined", "[]", "{}", "en", "en-US", "xx-!", "0x10", "+4", "\u00a05\u00a0", "\ufeffes6", "é"]
    .concat(["${configDir}/x", "${CONFIGDIR}/y", "x/${configDir}/z", "${configDir}", "a\\b", "./a/../b", "/abs/x", "//", "../../../..", "a//b/", ".", "..", "c:/d", "9007199254740993", "007", "--strict", "\u0130", "K"]);
const PATHS = ["./out", "out", "../out", "/abs", "dist/types", "${configDir}/dist", "${configDir}", ".", "", "src", "./src/", "a\\b", "OUT", "${conf\u0130gDir}/x"];

/// What every generator needs, from one seed.
function tools(seed) {
    const next = random(seed);
    const below = (n) => Math.floor(next() * n);
    const chance = (p) => next() < p;
    const pick = (list) => list[below(list.length)];
    const many = (most, make) => Array.from({ length: below(most + 1) }, make);
    const typo = (name) => {
        const at = below(name.length + 1);
        const letter = pick([..."abstx-"]);
        return pick([() => name.slice(0, at) + name.slice(at + 1), () => name.slice(0, at) + letter + name.slice(at), () => name.slice(0, at) + letter + name.slice(at + 1), () => name + pick(["s", "x"]), () => name.toUpperCase(), () => name.toLowerCase()])();
    };
    return { next, below, chance, pick, many, typo };
}

// ── Command lines ─────────────────────────────────────────────────────────────

function argumentFor(t, option) {
    if (t.chance(0.2)) return t.pick(TEXTS);
    switch (option.kind) {
        case "Boolean":
            return t.pick(["true", "false", "null", "true"]);
        case "Number":
            return t.pick(["0", "1", "2", "4", "10", "-3", "1.5", "1e2", "abc", "2147483648"]);
        case "Enum":
            return t.chance(0.2) ? t.typo(t.pick(enumNames(option.name))) : t.pick(enumNames(option.name));
        case "List":
        case "ListOrElement": {
            const element = () => (elementKind(option.name) === "Enum" ? t.pick(enumNames(option.name)) : t.pick(["a", "node", "./x", "..", ".ios", "${configDir}/t"]));
            return Array.from({ length: 1 + t.below(3) }, element).join(t.pick([",", ",", ", ", " , ", ",,"]));
        }
        default:
            return option.name === "locale" ? t.pick(["en", "de-DE", "zh_Hant", "x", "en-", "english-language", "sl-rozaj-biske", "de-1996"]) : t.pick(PATHS);
    }
}

const FILES = ["a.ts", "./b.tsx", "/abs/c.ts", "..", "", "a b.ts", "@", "-", "--", "c:/x.ts", "sub/d.js", "A.TS", "tsconfig.json", "a\\b.ts", " ", "é.ts", "'q'.ts", "--a.ts"];

function argumentsOf(t, options, most) {
    return t.many(most, () => {
        if (t.chance(0.12)) return [t.pick(FILES)];
        if (t.chance(0.08)) return [`@${t.pick(["r0.txt", "r1.txt", "/r/r2.txt", "./r0.txt", "missing.txt", "R0.TXT", "", "r"])}`];
        const option = t.pick(options);
        const word = option.short && t.chance(0.5) ? option.short : option.name;
        const name = t.pick(["--", "--", "--", "-"]) + (t.chance(0.12) ? t.typo(word) : word);
        return t.chance(0.75) ? [name, argumentFor(t, option)] : [name];
    }).flat();
}

const quoted = (t, arg) => (t.chance(0.6) && !/\s/.test(arg) ? arg : `"${t.chance(0.1) ? arg.replaceAll("\\", "\\\\") : arg}${t.chance(0.05) ? "" : '"'}`);
const responseFile = (t, options) => argumentsOf(t, options, 4).map((arg) => quoted(t, arg)).join(t.pick([" ", "\n", "\r\n", "\t", "  ", "\u0001"])) + t.pick(["", "", "\n", ' "', "\\"]);

function commandLine(seed) {
    const t = tools(seed);
    const isBuild = t.chance(0.35);
    const options = t.chance(0.85) ? (isBuild ? buildOptions : compilerOptions) : [...compilerOptions, ...buildOptions];
    const files = { "/w/r0.txt": responseFile(t, options), "/w/r1.txt": responseFile(t, options), "/r/r2.txt": responseFile(t, options), "/w/r/x": "" };
    return { name: `command ${seed}`, kind: isBuild ? "build" : "command", cwd: "/w", caseSensitive: t.chance(0.5), files, args: argumentsOf(t, options, 7) };
}

function affects(seed) {
    const t = tools(seed);
    const good = (options) => options.flatMap((o) => (t.chance(0.12) ? [`--${o.name}`, argumentFor(t, o)] : []));
    const args = good(compilerOptions);
    const others = t.chance(0.1) ? [...args] : [...(t.chance(0.6) ? args : []), ...argumentsOf(t, compilerOptions, t.chance(0.6) ? 1 : 6)];
    return { name: `affects ${seed}`, kind: "affects", cwd: "/w", caseSensitive: true, files: {}, args, others };
}

// ── Locales ───────────────────────────────────────────────────────────────────

const TAGS = ["en", "de", "zh", "sr", "sl", "und", "root", "xx", "qaa", "eng", "zho", "aaa", "i", "x", "a", "u", "t", "english", "cmn", "yue", "art", "no", "abcd", "Latn", "Hant", "Cyrl", "Zzzz", "US", "DE", "001", "419", "999", "ZZ", "XK", "EU", "UK", "1994", "1996", "1901", "rozaj", "biske", "nedis", "valencia", "polyton", "fonipa", "abcde", "abcdefgh", "abcdefghi", "co", "phonebk", "ca", "nu", "latn", "m0", "h0", "a1", "12345", "", "é", "lojban", "klingon", "hak", "GB", "oed", "min", "nan", "min", "extlang", "heploc", "hepburn", "arevela", "pinyin", "wadegile", "simple", "scouse"];

const VARIANTS = ["rozaj", "biske", "1994", "1901", "1996", "nedis", "fonipa", "hepburn", "heploc", "scouse", "pinyin", "arevela"];

function locales(seed) {
    const t = tools(seed);
    const one = () => {
        const parts = Array.from({ length: 1 + t.below(t.chance(0.2) ? 9 : 4) }, (_, i) => (i === 0 && t.chance(0.7) ? t.pick(TAGS.slice(0, 12)) : t.pick(TAGS)));
        const text = parts.map((part) => (t.chance(0.2) ? part.toUpperCase() : part)).join(t.pick(["-", "-", "-", "_"]));
        return t.chance(0.05) ? t.typo(text) : text;
    };
    // Tags that are almost right, with parts that come twice or in the wrong order. Go sorts those in the text that it is reading, and then reads other parts.
    const some = (least, most, from) => Array.from({ length: least + t.below(most - least + 1) }, () => t.pick(from));
    const tag = () => [t.pick(["en", "de", "sl", "eng", "zh"]), ...some(0, 1, ["Latn", "cyrl"]), ...some(0, 1, ["US", "usa", "001"]), ...(t.chance(0.3) ? some(1, t.chance(0.2) ? 10 : 3, VARIANTS.slice(0, t.chance(0.5) ? 3 : 12)) : [])];
    const extensions = [
        () => ["u", ...some(0, t.chance(0.3) ? 3 : 0, ["attr", "abc", "zzz"]), ...some(0, 4, ["ca", "co", "nu", "ca-buddhist", "co-phonebk", "nu-latn", "aa", "ca-x"])],
        () => ["t", ...(t.chance(0.7) ? tag() : []), ...some(0, 2, ["m0-foo", "h0-hybrid", "m0", "m0-ab"])],
        () => [t.pick(["a", "b", "1"]), ...some(0, 2, ["bc", "foo", "x1"])],
        () => ["x", ...some(0, 2, ["a", "foo", "u"])],
    ];
    const extended = () => [...tag(), ...Array.from({ length: t.below(4) }, () => t.pick(extensions)()).flat(), ...some(0, t.chance(0.3) ? 2 : 0, ["ab", "attr", "u", "ca", "US"])].join("-");
    return { name: `locale ${seed}`, kind: "locale", cwd: "/", caseSensitive: true, files: {}, args: Array.from({ length: 80 }, (_, i) => (i % 2 ? extended() : one())) };
}

// ── Configs ───────────────────────────────────────────────────────────────────

const GLOBS = ["**/*", "*", "src", "./src", "src/**", "**/*.ts", "src/*.ts", "**/a.*", "../x", "a?.ts", "**/../*", "**/..", "src/**/..", "/w/**", "src/", "*.vue", "**/node_modules/**", "", "  ", ".", "..", "**", "**/", "src/**/lib/**", "${configDir}/src", "${CONFIGDIR}/*", "${CONF\u0130GD\u0130R}/lib", "\\src\\*", "src/.hidden", "**/.*", "**/*.min.js", "src//a.ts", "*/*", "[a].ts", "(x)", "a{b}", "SRC/*", "a.ts", "src/a", "src/a.ts", "**/*.json", "*.json", "lib/**/*", "/other/*.ts", "../**/*", "node_modules", "src/lib/", "**/lib", "é*", "*.d.ts", "c:/x", "*.x.vue"];
const SPECS = ["a.ts", "./a.ts", "src/a.ts", "SRC/A.ts", "b.js", "d.json", "missing.ts", "../a.ts", "/w/b.ts", "x.vue", "", "src", "a", "${configDir}/a.ts", "a.d.ts", "src\\b.ts", "a.ts", "d.x.vue", "D.JSON", "src/e.Tsx", "f.MJS", "g.D.TS", "h.Js"];
const STEMS = ["a", "b", "index", "A", ".hidden", "a.min", "ab", "é", "[a]", "tsconfig"];
const EXTENSIONS = [".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mts", ".d.mts", ".mjs", ".cts", ".cjs", ".json", ".vue", ".x.vue", ".TS", ".JSON", ".D.ts", ".Js", ".d.vue.ts", ""];
const FOLDERS = ["/w", "/w", "/w/src", "/w/src", "/w/src/lib", "/w/lib", "/w/node_modules/p", "/w/.git", "/other", "/w/src/.deep/x", "/w/SRC2", "/w/out", "/w/sub"];
const CONFIGS = ["/w/tsconfig.json", "/w/base.json", "/w/sub/tsconfig.json", "/w/sub/deep.json", "/other/tsconfig.json", "/w/node_modules/p/tsconfig.json", "/w/node_modules/@s/c/strict.json", "/w/jsconfig.json"];
const EXTENDS = ["./base", "./base.json", "./tsconfig.json", "../tsconfig.json", "../tsconfig", "./sub/tsconfig.json", "./sub/deep", "./deep.json", "/other/tsconfig.json", "p", "p/tsconfig.json", "@s/c", "@s/c/strict.json", "@s/c/strict", "@s/exports/base", "missing", "./missing", "./missing.json", "", ".", "..", "../base.json", "./BASE.json", "../other/tsconfig.json", "../../other/tsconfig.json", "p/missing", "./jsconfig.json", "\\\\server\\x", "./sub"];
const MAPPERS = ["mapper", "mapper2", "any", "./mappers/local", "@s/mapper", "bad-json", "no-name", "no-mapper", "no-exec", "missing", "empty-exec", "outputs", "wrong-outputs", "wrong-extensions", "paths-outputs", ""];
const MAPPED = [".vue", ".x.vue", ".svelte", ".Vue", "vue", ".ts", ".", ".a/b", "", ".d.ts", ".json", ".TSX", ".y", ".vue.ts", "..", ".min.js", ".v\ufffd"];
const OUTPUTS = [".js", ".mjs", ".vue.js", ".json", ".css", "js", "", ".a/b", ".ts", ".jsx", ".x", ".JS"];

const mapperPackage = (contentMapper, more = {}) => JSON.stringify({ name: "m", version: "1.2.3", typescript: { contentMapper }, ...more });
const PACKAGES = {
    "/w/node_modules/p/package.json": '{"name":"p","version":"1.0.0"}',
    "/w/node_modules/@s/c/package.json": '{"name":"@s/c","tsconfig":"./strict.json"}',
    "/w/node_modules/@s/exports/package.json": '{"name":"@s/exports","exports":{"./base":"./configs/base.json"}}',
    "/w/node_modules/@s/exports/configs/base.json": '{"compilerOptions":{"strict":true,"outDir":"./o"},"include":["./x"]}',
    "/w/node_modules/mapper/package.json": mapperPackage({ exec: ["node", "m.js"], extensions: [".vue", ".x.vue"], compilerOptions: ["jsx", "target"], dynamicConfig: true }, { name: "mapper" }),
    "/w/node_modules/mapper2/package.json": mapperPackage({ exec: ["m"], extensions: [".svelte"], outputExtensions: { ".svelte": ".svelte.js" } }, { name: "mapper2", version: undefined }),
    "/w/node_modules/@s/mapper/package.json": mapperPackage({ exec: ["m"] }, { name: "@s/mapper" }),
    "/w/mappers/local/package.json": mapperPackage({ exec: ["m"], extensions: [".y"], dynamicConfig: "yes" }, { name: "local" }),
    "/w/node_modules/bad-json/package.json": "{",
    "/w/node_modules/no-name/package.json": mapperPackage({ exec: ["m"] }, { name: undefined }),
    "/w/node_modules/no-mapper/package.json": '{"name":"no-mapper","typescript":{}}',
    "/w/node_modules/no-exec/package.json": mapperPackage({ exec: "node" }),
    "/w/node_modules/empty-exec/package.json": mapperPackage({ exec: [] }),
    "/w/node_modules/outputs/package.json": mapperPackage({ exec: ["m"], extensions: [".vue"], outputExtensions: { ".vue": ".vue.js", ".y": ".js" } }),
    "/w/node_modules/wrong-outputs/package.json": mapperPackage({ exec: ["m"], outputExtensions: { ".vue": 1 } }),
    "/w/node_modules/wrong-extensions/package.json": mapperPackage({ exec: ["m"], extensions: ".vue" }),
    "/w/node_modules/paths-outputs/package.json": mapperPackage({ exec: ["m"], outputExtensions: { ".b": ".a/b", ".a": "js" } }),
};

const raw = (text) => ({ raw: text });
/// Texts that aren't JSON, or that are but have an odd form.
const ODD = ["undefined", "-1", "- 1", "+1", "1e400", "-1e400", "0x1F", "1_000", ".5", "01", "'single'", "`template`", "`a${1}b`", "/re/", "NaN", "foo", "foo.bar", "function() {}", "() => 1", "new Date()", "(1)", "[1, 2,]", "[,]", "[1,,2]", "{a: 1}", "{a, b: 1}", "{...a}", "{get a() { return 1 }}", '{"a"}', '{"a" 1}', '"\\u0041\\n\\x41"', '"\\ud83d\\ude00"', '"\\ud83d"', '"open', "/* c */ 1", "1n", "-0", "1.50", "123456789012345678", "1e21", "1e-7", "0.1", '{"a?": 1}', '{a?: 1}', '{["a"]: 1}', "{1: 2}", "{'a': 'b'}", "tru", "TRUE", "null", "[[]]", "[null]", "[null, null]", '["a", null]', "{}", "[]", "@", "#a", "a b", "1 2", "\\", "!true", "void 0", "typeof x", "<a/>", "async", "await x", "yield"].map(raw);

/// Writes a value with the freedom that a config has, and sometimes more.
function written(t, value, depth = 0) {
    if (value?.raw !== undefined) return value.raw;
    const comment = () => (t.chance(0.03) ? t.pick(["/* c */", "// line\n", "/**/", " \n\t", "/* open", "\u00a0", "\ufeff"].slice(0, t.chance(0.05) ? 7 : 4)) : t.chance(0.3) ? " " : "");
    const comma = (last) => (last ? (t.chance(0.05) ? "," : "") : t.chance(0.008) ? t.pick(["", ";", ",,", " "]) : ",");
    if (Array.isArray(value)) return `[${value.map((item, i) => comment() + written(t, item, depth + 1) + comment() + comma(i === value.length - 1)).join("")}]`;
    if (value && typeof value === "object") {
        const members = Object.entries(value).flatMap(([key, item]) => (Array.isArray(item?.twice) ? item.twice.map((v) => [key, v]) : [[key, item]]));
        const name = (key) => (t.chance(0.01) ? t.pick([key, `'${key}'`, `["${key}"]`, `\`${key}\``]) : JSON.stringify(key));
        const colon = () => (t.chance(0.005) ? t.pick(["", "=", "?:", "::"]) : ":");
        return `{${members.map(([key, item], i) => comment() + name(key) + comment() + colon() + comment() + written(t, item, depth + 1) + comma(i === members.length - 1)).join(depth ? "" : "\n")}}`;
    }
    return JSON.stringify(value);
}

function optionValue(t, option) {
    if (t.chance(0.03)) return null;
    if (t.chance(0.12)) return t.pick(ODD);
    if (t.chance(0.05)) return t.pick(TEXTS);
    switch (option.kind) {
        case "Boolean":
            return t.chance(0.5);
        case "Number":
            return t.pick([0, 1, 2, 100, -1, 1.5, 1e10, 1e21]);
        case "Enum":
            return t.chance(0.1) ? t.pick(TEXTS) : t.pick(enumNames(option.name));
        case "List":
        case "ListOrElement": {
            if (option.name === "plugins") return t.many(2, () => t.pick([{ name: "x" }, { name: "y", transform: "z" }, {}, { name: 1 }, "x", null]));
            const isEnum = elementKind(option.name) === "Enum";
            return t.many(3, () => (t.chance(0.08) ? t.pick([null, 1, "", " ", {}, "bogus"]) : isEnum ? t.pick(enumNames(option.name)) : t.pick([...PATHS, "node", ".ios", "a"])));
        }
        case "Object":
            return Object.fromEntries(t.many(3, () => [t.pick(["*", "@/*", "a", "a/*/b", "**", "", "./x"]), t.chance(0.9) ? t.many(2, () => t.pick(["./src/*", "*", "../x", "${configDir}/y/*", "/abs/*", "**"])) : t.pick(["x", null, 1, {}])]));
        default:
            return t.pick(PATHS);
    }
}

const optionObject = (t, options, most) =>
    Object.fromEntries(
        t.many(most, () => {
            const option = t.pick(options);
            const value = optionValue(t, option);
            if (options.length > 20 && t.chance(0.02)) return [t.pick(otherNames).name, t.pick([null, "force", 3])];
            return [t.chance(0.06) ? t.typo(option.name) : option.name, t.chance(0.02) ? { twice: [value, optionValue(t, option)] } : value];
        }),
    );

const listOf = (t, from, most) => (t.chance(0.05) ? t.pick(ODD) : t.chance(0.03) ? t.pick(from) : t.many(most, () => (t.chance(0.03) ? t.pick([null, 1, {}, ["a"], true]) : t.pick(from))));

/// The `package.json` of a mapper whose members often have the wrong type.
function anyMapper(t) {
    const strings = (from) => (t.chance(0.15) ? t.pick([null, 1, "x", {}, true]) : t.many(3, () => (t.chance(0.15) ? t.pick([null, 1, {}, ["x"], ""]) : t.pick(from))));
    const contentMapper = {};
    const add = (p, key, make) => { if (t.chance(p)) contentMapper[key] = make(); };
    add(0.97, "exec", () => (t.chance(0.8) ? ["m"] : strings(["node", "m.js"])));
    add(0.6, "extensions", () => (t.chance(0.6) ? [".vue"] : strings(MAPPED)));
    add(0.7, "compilerOptions", () => strings(["strict", "jsx", "target", "bogus"]));
    add(0.4, "dynamicConfig", () => t.pick([true, false, null, 1, "yes"]));
    add(0.3, "outputExtensions", () => (t.chance(0.15) ? t.pick([null, 1, [], "x"]) : Object.fromEntries(t.many(2, () => [t.pick(MAPPED), t.chance(0.9) ? t.pick(OUTPUTS) : t.pick([null, 1])]))));
    return JSON.stringify({ name: t.chance(0.95) ? "any" : t.pick([null, 1, ""]), version: t.chance(0.8) ? "1.0.0" : t.pick([null, 1]), typescript: { contentMapper } });
}

function mapperValue(t) {
    if (t.chance(0.05)) return t.pick(["mapper", null, 1, [], {}]);
    const result = { package: t.chance(0.95) ? t.pick(t.chance(0.6) ? MAPPERS.slice(0, 5) : MAPPERS) : t.pick([1, null, {}]) };
    if (t.chance(0.5)) result.extensions = listOf(t, t.chance(0.7) ? MAPPED.slice(0, 4) : MAPPED, 3);
    if (t.chance(0.3)) result.include = listOf(t, GLOBS, 2);
    if (t.chance(0.3)) result.outputExtensions = t.chance(0.9) ? Object.fromEntries(t.many(3, () => [t.pick(MAPPED.slice(0, t.chance(0.7) ? 4 : 16)), t.chance(0.95) ? t.pick(OUTPUTS) : null])) : t.pick([null, 1, [], "x", {}]);
    if (t.chance(0.3)) result.options = t.chance(0.9) ? { a: 1.5, b: [1, { c: "é\u2028<" }], z: null } : t.pick([null, 1, []]);
    if (t.chance(0.05)) result.unknown = 1;
    return result;
}

function configValue(t, mappers) {
    const root = {};
    const add = (p, key, make) => {
        if (!t.chance(p)) return;
        const name = t.chance(0.03) ? t.typo(key) : key;
        root[name] = t.chance(0.02) ? { twice: [make(), make()] } : make();
    };
    add(0.75, "compilerOptions", () => (t.chance(0.04) ? t.pick(ODD) : optionObject(t, t.chance(0.5) ? compilerOptions : compilerOptions.filter((o) => ["allowJs", "checkJs", "resolveJsonModule", "outDir", "declarationDir", "rootDir", "composite", "declaration", "paths", "lib", "target", "module", "moduleResolution", "noEmit", "sourceMap", "jsx", "emitDeclarationOnly", "tsBuildInfoFile", "incremental", "declarationMap", "types", "typeRoots", "rewriteRelativeImportExtensions"].includes(o.name)), 6)));
    add(0.45, "extends", () => (t.chance(0.05) ? t.pick(ODD) : t.chance(0.4) ? t.many(3, () => (t.chance(0.05) ? t.pick([null, 1, {}, ""]) : t.pick(EXTENDS))) : t.pick(EXTENDS)));
    add(0.25, "files", () => listOf(t, SPECS, 4));
    add(0.5, "include", () => listOf(t, GLOBS, 3));
    add(0.35, "exclude", () => listOf(t, GLOBS, 3));
    add(0.2, "references", () => (t.chance(0.1) ? t.pick(ODD) : t.many(3, () => t.pick([{ path: "./sub" }, { path: "../other", circular: true }, { path: "" }, { path: 1 }, {}, { path: "./x.json", circular: "yes" }, "x", null, { path: "${configDir}/a" }, { path: "/abs/tsconfig.json", prepend: true }]))));
    add(0.1, "typeAcquisition", () => (t.chance(0.1) ? t.pick(ODD) : optionObject(t, acquisitionOptions, 4)));
    add(0.1, "compileOnSave", () => t.pick([true, false, null, "true", 1]));
    if (mappers) add(0.7, "contentMappers", () => (t.chance(0.05) ? t.pick(ODD) : t.many(3, () => mapperValue(t))));
    add(0.03, "watchOptions", () => ({ watchFile: "useFsEvents" }));
    add(0.03, "excludes", () => ["a"]);
    add(0.03, t.pick(compilerOptions).name, () => true);
    add(0.05, "other", () => ({ a: [1, "x", null, { b: 1e21, c: -0.5 }] }));
    // The order of the members matters for some errors.
    return Object.fromEntries(Object.entries(root).toSorted(() => t.next() - 0.5));
}

function configText(t, mappers) {
    if (t.chance(0.02)) return t.pick(["", " ", "null", "[]", "[{}]", '[{"files":["a.ts"]}]', "1", '"x"', "{", "}", "{} {}", "// c", "\ufeff{}", "a: 1", "[{}, {}]", "{}\n}", '{"files": ["a.ts"]}}', "#!/bin/x\n{}"]);
    let text = written(t, configValue(t, mappers));
    if (t.chance(0.03)) {
        const at = t.below(text.length);
        text = t.pick([() => text.slice(0, at), () => text.slice(0, at) + text.slice(at + 1), () => text.slice(0, at) + t.pick([..."{}[],:\"'/\\ \n\0"]) + text.slice(at)])();
    }
    return text;
}

/// In a scenario whose characters stand for bytes, some are no UTF-8 and some are two characters for one.
const asBytes = (t, text) => {
    const bytes = Buffer.from(text, "utf8").toString("latin1");
    const at = t.below(bytes.length + 1);
    return t.chance(0.7) ? bytes.slice(0, at) + t.pick(["\xff", "\xc3\xa9", "\xe2\x80", "\xc0\x80", "\xed\xa0\x80", "\x80\x80", "\xf0\x9f\x98\x80"]) + bytes.slice(at) : bytes;
};

function config(seed, mappers = false, marks = false) {
    const t = tools(seed);
    const files = { ...PACKAGES };
    if (mappers) files["/w/node_modules/any/package.json"] = anyMapper(t);
    const lower = new Map(Object.keys(files).map((f) => [f.toLowerCase(), f]));
    const latin1 = t.chance(0.05);
    const caseSensitive = t.chance(0.5);
    const add = (into, file, text) => {
        // A tree in memory has no two names that differ only in case, and no folder with the name of a file.
        const key = file.toLowerCase();
        if (lower.has(key) || [...lower.keys()].some((f) => f.startsWith(key + "/") || key.startsWith(f + "/"))) return;
        lower.set(key, file);
        into[file] = text;
    };
    const configs = CONFIGS.filter((_, i) => i === 0 || t.chance(0.6));
    for (const file of configs) {
        const text = configText(t, mappers && t.chance(0.6));
        add(files, file, latin1 ? asBytes(t, text) : text);
    }
    const some = () => `${t.pick(FOLDERS)}/${t.pick(STEMS)}${t.pick(EXTENSIONS)}`;
    for (let i = 5 + t.below(20); i > 0; i--) add(files, some(), "");
    const later = {};
    if (t.chance(0.3)) for (let i = 0; i < 3; i++) add(later, some(), "");
    const names = [...Object.keys(files).filter((f) => !f.includes("node_modules") || t.chance(0.1)), ...Object.keys(later)];
    const probes = [...names.slice(0, 25), ...FOLDERS.slice(0, 8), some(), "/w/src/new.ts", "/w/x.vue", "/w/src/n.x.vue", "/w/SRC/a.TS", "/"];
    const marked = marks ? withMarks(files, t.next, latin1 ? "\xef\xbb\xbf" : undefined) : files;
    const scenario = { name: `config ${seed}`, kind: "config", cwd: "/w", caseSensitive, latin1, files: marked, configs: configs.filter((f) => f in files), probes };
    if (Object.keys(later).length) scenario.later = later;
    if (t.chance(0.25)) scenario.args = argumentsOf(t, compilerOptions, 4).map((arg) => (latin1 ? Buffer.from(arg, "utf8").toString("latin1") : arg));
    if (mappers && t.chance(0.15)) scenario.workspace = t.pick([["/w"], ["/W"], ["/other"], ["/w/node_modules/mapper"], [], ["/w/src", "/w/mappers"], ["/"]]);
    if (t.chance(0.25)) {
        const [first] = scenario.configs;
        scenario.kind = t.pick(["source", "json", "json"]);
        scenario.text = marked[first];
        scenario.configs = [first];
        if (t.chance(0.5)) scenario.base = t.pick(["/w/sub", "/w", "/other"]);
    }
    return scenario;
}

/// Configs with the same file name that differ a little or not at all, to compare them with each other. A list that isn't there is not an empty one.
function edits(seed) {
    const t = tools(seed);
    const mappers = t.chance(0.5);
    const start = configValue(t, mappers);
    delete start.extends;
    if (mappers) start.contentMappers = t.many(2, () => (t.chance(0.3) ? { package: "missing", extensions: [".vue"] } : mapperValue(t)));
    const change = (value, depth) => {
        if (value === null || typeof value !== "object" || value.raw !== undefined || value.twice || depth === 0 || t.chance(0.2)) return t.pick([null, [], {}, 1, value, value]);
        const copy = Array.isArray(value) ? [...value] : { ...value };
        const keys = Object.keys(copy);
        if (!keys.length) return copy;
        const key = t.pick(keys);
        if (!t.chance(0.3)) copy[key] = change(copy[key], depth - 1);
        else if (Array.isArray(copy)) copy.splice(Number(key), 1);
        else delete copy[key];
        return copy;
    };
    const added = () => ({ ...start, ...t.pick([{ contentMappers: [] }, { contentMappers: [{ package: "missing" }] }, { contentMappers: [null] }, { references: [] }, { references: [{}] }, { files: ["a.ts"] }, { typeAcquisition: { include: [] } }, { compilerOptions: { paths: { a: null } } }, { compilerOptions: { paths: { a: [] } } }, { compilerOptions: { lib: [], types: [] } }]) });
    const texts = [start, start, change(start, 3), change(start, 3), change(start, 2), added(), added()].map((value) => written(t, value));
    return { name: `edits ${seed}`, kind: "edits", cwd: "/w", caseSensitive: t.chance(0.5), files: { ...PACKAGES, "/w/node_modules/any/package.json": anyMapper(t), "/w/a.ts": "", "/w/src/b.ts": "" }, configs: ["/w/tsconfig.json"], texts };
}

/// Trees with many folders, which are listed ahead by several threads, and with links, also to a folder above.
function wide(seed) {
    const t = tools(seed);
    const folders = ["/w"];
    for (let i = 20 + t.below(30); i > 0; i--) folders.push(`${t.pick(t.chance(0.6) ? folders.slice(0, 3) : folders)}/${t.pick(["src", "lib", "a", ".b", "node_modules", "p", "K", "é"])}${t.below(20)}`);
    const files = {};
    for (const folder of new Set(folders)) for (const name of t.many(3, () => t.pick(["a.ts", "a.js", "b.d.ts", "b.ts", "c.json", "d.tsx", "a.min.js", "e.vue"]))) files[`${folder}/${name}`] = "";
    const targets = [...Object.keys(files), ...folders, "/w/missing"];
    for (let i = t.below(6); i > 0; i--) files[`${t.pick(folders)}/${t.pick(["link", "a-link", "z.ts"])}${i}`] = { symlink: t.pick(targets) };
    const globs = ["**/*", "**/*.ts", "*", "src1*/**/*", "**/a*/*", "**/lib?/*.ts", "**/src*/**/a.*", "**/.b*/*", "**/link*/**/*", "*/*/*", "src1", "**/a.*", "**/node_modules*/*", ...GLOBS.slice(0, 6)];
    const root = { compilerOptions: { allowJs: t.chance(0.5), resolveJsonModule: t.chance(0.5) } };
    if (t.chance(0.8)) root.include = t.many(3, () => t.pick(globs));
    if (t.chance(0.5)) root.exclude = t.many(3, () => t.pick(globs.slice(2)));
    files["/w/tsconfig.json"] = JSON.stringify(root);
    return { name: `wide ${seed}`, kind: "config", cwd: "/w", caseSensitive: t.chance(0.5), files, configs: ["/w/tsconfig.json"], probes: [] };
}

/// Small configs that extend each other in all ways: chains, circles inside of circles, the same config on several ways, missing and broken ones. This is what
/// the cache of extended configs has to answer as if it weren't there.
function chains(seed) {
    const t = tools(seed);
    const caseSensitive = t.chance(0.6);
    // The options of a `jsconfig.json` start with some that are on.
    const names = ["a", "b", "c", "d", "e", "f"].slice(0, 2 + t.below(5)).map((n, i) => (i === 1 && t.chance(0.5) ? "jsconfig.json" : `${n}.json`));
    const files = {};
    names.forEach((name, i) => {
        const extended = t.many(3, () => (t.chance(0.05) ? "./missing" : `./${!caseSensitive && t.chance(0.2) ? t.pick(names).toUpperCase() : t.pick(names)}`));
        const config = { extends: extended.length === 1 && t.chance(0.5) ? extended[0] : extended, compilerOptions: { [t.pick(["strict", "noEmit", "allowJs", "bogus"])]: t.chance(0.2) ? null : t.chance(0.5), outDir: `./${i}` } };
        const other = t.pick(otherNames);
        if (t.chance(0.3)) config.compilerOptions[t.chance(0.5) ? other.name : other.of] = t.pick([null, "force", "legacy"]);
        if (t.chance(0.3)) config.include = [`${i}/*`];
        if (t.chance(0.1)) config.contentMappers = [{ package: "./missing" }];
        const text = JSON.stringify(config).slice(t.chance(0.04) ? 1 : 0);
        files[`/w/${name}`] = t.chance(0.1) ? text.replace('"outDir"', '"strict":true,"strict":null,"outDir":"twice","outDir":null,"checkJs":true,"rootDir"') : text;
    });
    const configs = names.map((n) => `/w/${n}`).toSorted(() => t.next() - 0.5);
    return { name: `chains ${seed}`, kind: "config", cwd: "/w", caseSensitive, files: { ...files, "/w/0/x.ts": "", "/w/1/y.js": "" }, configs, probes: [] };
}

/// The numbers of the enums that are enums in Blood too, which have no place for others.
const NUMBERS = { jsx: [0, 1, 2, 3, 4, 5], moduleDetection: [0, 1, 2, 3], moduleResolution: [0, 3, 99, 100], newLine: [0, 1, 2] };

function rawOptions(seed) {
    const t = tools(seed);
    const object = Object.fromEntries(
        t.many(8, () => {
            const option = t.pick([...compilerOptions, { name: "configFilePath", kind: "String" }, { name: "pathsBasePath", kind: "String" }, { name: "allowNonTsExtensions", kind: "Boolean" }, { name: "suppressOutputPathCheck", kind: "Boolean" }]);
            const value = optionValue(t, option);
            return [t.chance(0.05) ? t.typo(option.name) : option.name, value?.raw !== undefined ? t.pick([null, 1, "x", [], {}, [null], true]) : option.kind === "Enum" && t.chance(0.7) ? (NUMBERS[option.name] ? t.pick(NUMBERS[option.name]) : t.chance(0.1) ? t.pick([1e10, 4294967301, -4294967299, 1.5]) : t.below(12)) : value];
        }),
    );
    return { name: `raw ${seed}`, kind: "raw", cwd: "/w", caseSensitive: true, files: {}, text: JSON.stringify(object) };
}

/// The groups of random scenarios, each with its share of `count`.
export function randomGroups(seed, count) {
    const make = (one, share, offset) => Array.from({ length: Math.ceil(count * share) }, (_, i) => one(seed * 1_000_000 + offset + i));
    return {
        "command lines": make(commandLine, 1, 0),
        configs: make((s) => config(s), 1, 100_000),
        "configs with content mappers": make((s) => config(s, true), 0.5, 200_000),
        "configs with byte order marks": make((s) => config(s, s % 2 === 0, true), 0.5, 900_000),
        "chains of configs": make(chains, 1, 600_000),
        "wide trees": make(wide, 0.3, 800_000),
        "edited configs": make(edits, 0.5, 700_000),
        locales: make(locales, 0.1, 300_000),
        "raw options": make(rawOptions, 0.3, 400_000),
        "changed options": make(affects, 0.3, 500_000),
    };
}
