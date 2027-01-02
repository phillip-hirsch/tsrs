#!/usr/bin/env node
// Checks that the small functions under module resolution in the Blood version (blood/) answer as those of the pinned Go compiler do: paths, case
// folding, the case of strings, spelling suggestions, semver, globs, the patterns of `paths`, and package.json. It asks both about the same made-up inputs. Needs `blood`, `go` and `ts-ref`;
// writes only to target/blood-oracle.
//
//   node tools/oracle/leaf/blood.mjs [--count 40000] [--seed 1] [--outcomes]
import fs from "node:fs";
import path from "node:path";
import { args, main, random as numbers, requireValue, ROOT, run, write } from "../../lib/cli.mjs";
import { buildBlood, buildGo } from "../blood.mjs";

/// Random choices. A seed gives the same ones everywhere.
function random(seed) {
    const next = numbers(seed);
    const below = (n) => Math.floor(next() * n);
    return { below, chance: (p) => next() < p, pick: (list) => list[below(list.length)] };
}

const bytes = (...parts) => Buffer.concat(parts.map((part) => (Buffer.isBuffer(part) ? part : Buffer.from(part))));
const many = (r, most, make) => Array.from({ length: r.below(most + 1) }, make);

const NAMES = ["a", "B", "b", "A", "node_modules", "NODE_MODULES", ".", "..", "...", "", "@types", "@s", "@s__x", "types@>=5", "types@<3", "x.ts", "x.tsx"]
    .concat(["x.d.ts", "x.d.css.ts", "x.mts", "x.d.cts", "x.json", "y.vue", "q.x.vue", "z.JS", "z.js", "z.jsx", ".ts", ".git", ".#x", "a b", "*", "a*", "*b", "a.b.c"])
    .concat(["\u0130", "\u0131", "\u017f", "\u212a", "K", "k", "\u00c9", "\u00e9", "\u{10400}", "\u{10428}", Buffer.from([0xff]), Buffer.from([0xe2, 0x82]), ".pnpm", "c:", ":"]);
const ROOTS = ["", "", "", "/", "/", "/", "//", "c:/", "C:\\", "d:", "//srv/", "//SRV", "file:///", "file:///c:/", "file://server/", "http://h/", "http://h", "^/", "./", "../", "\\"];

function anyPath(r) {
    const parts = [r.pick(ROOTS)];
    for (let i = r.below(6); i > 0; i--) parts.push(r.pick(NAMES), r.chance(0.9) ? "/" : r.pick(["//", "\\", ""]));
    if (r.chance(0.6)) parts.push(r.pick(NAMES));
    return bytes(...parts);
}

/// A path that is often close to `other`.
function near(r, other) {
    if (r.chance(0.4)) return anyPath(r);
    if (r.chance(0.3)) return Buffer.from(other.toString("latin1").replace(/[a-z]/i, (c) => (c < "a" ? c.toLowerCase() : c.toUpperCase())), "latin1");
    const cut = r.below(other.length + 1);
    return bytes(other.subarray(0, cut), r.chance(0.5) ? "/" : "", r.chance(0.7) ? r.pick(NAMES) : "");
}

const relative = (r) => bytes(...many(r, 4, () => bytes(r.pick(NAMES.filter((n) => n !== "c:" && n !== "")), "/")), r.chance(0.8) ? r.pick(NAMES) : "");
const ROOTED = ["/", "/", "/", "c:/", "//s/", "file:///", "file:///c:/", "http://h/", "^/", "^/~ts-uri~/s/a/", "^/~ts-uri~/node_modules/a/", "^/~ts-uri~/node_modules/@s/", "^/~ts-uri~/untitled/ts-nul-authority/"];
const rooted = (r, root) => bytes(root, r.chance(0.2) ? "node_modules/" : "", relative(r));

const NUMBERS = ["0", "1", "2", "3", "5", "7", "10", "01", "4294967295", "4294967296", "99999999999999999999"];
const LABELS = ["alpha", "beta", "0", "1", "2", "10", "a1", "-", "A"];
/// Versions that are close to each other. Of two random ones, the first number nearly always decides.
const closeVersion = (r) => `${r.pick(["1.0.0", "1.0.0", "1.0.1", "1.1.0", "2.0.0", "0.0.1", "0.1.0", "0.0.0"])}${r.chance(0.6) ? `-${[r.pick(LABELS), ...many(r, 2, () => r.pick(LABELS))].join(".")}` : ""}${r.chance(0.1) ? "+b" : ""}`;
const version = (r) => {
    if (r.chance(0.6)) return closeVersion(r);
    const parts = [r.pick(["", "", "", "v", "=", " ", "V"])];
    parts.push(Array.from({ length: 1 + r.below(4) }, () => r.pick(r.chance(0.8) ? NUMBERS : ["x", "*", "X", "", "a"])).join("."));
    if (r.chance(0.3)) parts.push("-", many(r, 3, () => r.pick(["alpha", "0", "1", "01", "beta-2", "", "\u017f", "\u212a", "é"])).join("."));
    if (r.chance(0.15)) parts.push("+", many(r, 2, () => r.pick(["build", "7", "", "a-b"])).join("."));
    return parts.join("");
};
const bound = (r) => (r.chance(0.1) ? version(r) : r.chance(0.5) ? closeVersion(r) : r.pick(["1", "0", "1.0", "0.0", "0.1", "2", "1.x", "1.0.x", "*", "x", "1.1.*"]));
const OPERATORS = ["", "^", "~", ">", ">=", "<", "<=", "="];
const range = (r) =>
    Array.from({ length: 1 + r.below(2) }, () =>
        r.chance(0.15)
            ? `${bound(r)}${r.pick([" - ", " - ", "-", "  -  "])}${bound(r)}`
            : Array.from({ length: r.below(3) + (r.chance(0.9) ? 1 : 0) }, () => (r.chance(0.05) ? r.pick(["~>", "!"]) : r.pick(OPERATORS)) + r.pick(["", "", " "]) + bound(r)).join(r.pick([" ", "  ", "\t"])),
    ).join(r.chance(0.05) ? "|" : r.pick(["||", " || "]));

/// Often `text` with its wildcards filled in, so that it matches or nearly does.
const filled = (r, text, make) => (r.chance(0.7) ? text.replace(/\*+/g, () => r.pick(["", "a", "b", "a/b", "ab.ts"])).replace(/\{([^{},]*),[^{}]*\}/g, "$1").replace(/\[[^\]]*\]/g, () => r.pick(["a", "b", "d"])).replaceAll("?", "a") : make(r));

const GLOBS = ["a", "b", "/", "/", "*", "**", "**/", "/**", "?", "{a,b}", "{a,{b,c}}", "{", "}", ",", "[a-c]", "[!a]", "[", "]", "[c-a]", "ab.ts", ".", "é", "\\"];
const glob = (r) => many(r, 6, () => r.pick(GLOBS)).join("");
const globInput = (r) => many(r, 6, () => r.pick(["a", "b", "c", "/", "/", "ab.ts", ".", "é", "**", ""])).join("");

const PATTERNS = ["*", "a", "a*", "a/*", "a/*/b", "*/b", "a/b*", "a/b/*", "ab*", "a**", "a*b*", "", "a/*b", "b*", "*b"];
const candidate = (r) => many(r, 4, () => r.pick(["a", "b", "/", "*", "ab"])).join("");

const MEMBERS = ["name", "version", "type", "tsconfig", "main", "types", "typings", "typesVersions", "typesVersions", "imports", "exports", "exports", "dependencies"]
    .concat(["devDependencies", "peerDependencies", "optionalDependencies", "typescript", "typescript", "other", "Name", "na\\u006de", ""]);
const STRINGS = ["", "a", "./a.js", "module", "\\n", "\\u00e9", "\\ud83d\\ude00", "é", "a/*", "#a", "./*", ".", "1.2.3"];
const KEYS = ["", "a", "a", "b", ".", "./a", "./*", "#a", "*", "types", "import", "default", ">=5", "<=3", "7.1", "x.y", ">=7 <8", "*"];
const NUMERALS = ["0", "-0", "0.0", "1", "-1.5e3", "0e5", "1e-999", "1e999", "01", "1.", "-", "+1", ".5"];
const space = (r) => (r.chance(0.8) ? "" : r.pick([" ", "\n", "\t", "\r", "  \n", "\f", "\ufeff"]));

function json(r, depth) {
    const kind = r.below(depth > 3 ? 4 : 7);
    if (kind === 0) return `"${r.pick(STRINGS)}"`;
    if (kind === 1) return r.chance(0.9) ? r.pick(["null", "true", "false"]) : r.pick(["nul", "True", "undefined"]);
    if (kind === 2) return r.pick(r.chance(0.8) ? NUMERALS.slice(0, 7) : NUMERALS);
    if (kind === 3) return `"${r.pick(STRINGS)}"`;
    if (kind === 4) return `[${space(r)}${many(r, 3, () => json(r, depth + 1)).join(",")}]`;
    return object(r, KEYS, () => json(r, depth + 1), r.chance(0.02) ? 40 : 4);
}
const object = (r, keys, value, most) => `{${space(r)}${many(r, most, () => `"${most > 20 ? r.pick(keys) + r.below(30) : r.pick(keys)}"${space(r)}:${space(r)}${value()}`).join(`,${space(r)}`)}}`;
const text = (r) => (r.chance(0.8) ? `"${r.pick(STRINGS)}"` : json(r, 2));

function member(r) {
    const name = r.pick(MEMBERS);
    let value;
    if (r.chance(0.15)) value = json(r, 1);
    else if (name === "typesVersions") value = object(r, KEYS, () => (r.chance(0.8) ? object(r, KEYS, () => `[${many(r, 3, () => text(r)).join(",")}]`, 3) : json(r, 2)), 3);
    else if (name.endsWith("ependencies")) value = object(r, ["a", "b", "c", "", "d"], () => text(r), 3);
    else if (name === "typescript") {
        const list = () => `[${many(r, 3, () => text(r)).join(",")}]`;
        const mapper = () => object(r, ["extensions", "exec", "compilerOptions", "dynamicConfig", "outputExtensions", "other"], () => (r.chance(0.6) ? list() : r.chance(0.5) ? object(r, KEYS, () => text(r), 3) : json(r, 2)), 5);
        value = object(r, ["contentMapper", "contentMapper", "other", "more"], () => (r.chance(0.8) ? mapper() : json(r, 2)), 2);
    } else if (name === "exports" || name === "imports") value = json(r, 0);
    else value = text(r);
    return `"${name}"${space(r)}:${space(r)}${value}`;
}

function packageJson(r) {
    let made = bytes(space(r), r.chance(0.97) ? `{${space(r)}${many(r, 8, () => member(r)).join(`${space(r)},${space(r)}`)}}` : json(r, 0), space(r));
    if (r.chance(0.2) && made.length > 0) {
        const at = r.below(made.length);
        made = bytes(made.subarray(0, at), r.pick(["", ",", '"', "}", "]", "\\", "\\ud800", "\\udc00\\u0041", "\n", "\0", Buffer.from([0xff]), Buffer.from([0xed, 0xa0, 0x80])]), made.subarray(at + r.below(3)));
    }
    return made;
}

const ESCAPES = ["~ts-uri-escape~", "~ts-uri-spec~", "~ts-uri-no-path~", "~ts-uri-escape~612f62~.ts", "~ts-uri-escape~2e2e~", "~ts-uri-spec~612f62~", "~ts-uri-spec~61~.d.ts", "~ts-uri-escape~6~", "~ts-uri-escape~ff~", "~ts-uri-escape~6100ff~", "~ts-uri-escape~C3A9~"]
    .concat(["~ts-uri-no-path~61~", "~ts-uri-no-path~", "~ts-uri-escape~~", "~ts-uri-escape~610062~.ts", "~ts-uri-escape~zz~", "~"]);
const DYNAMIC_ROOTS = ["", "", "", "/", "^/", "^/~ts-uri~/", "^/~ts-uri~/", "^/~ts-uri~", "^/~ts-uri~/untitled/", "./", "../", "c:/", "\\"];
const dynamicPath = (r) => bytes(r.pick(DYNAMIC_ROOTS), ...many(r, 4, () => bytes(r.pick(r.chance(0.5) ? ESCAPES : NAMES), r.pick(["/", "/", "/", "", "\\", "//"]))), r.chance(0.5) ? r.pick(ESCAPES) : "");

// Letters whose other case has another length or that fold to ASCII are among them.
const LETTERS = [..."aAbBkKsSiI\u00e9\u00c9\u017f\u212a\u0130\u0131\u00df\u1e9e\u{10400}\u{10428}\u03c3\u03c2\u03a3_1"];
// The lower case of a capital sigma depends on the letters around it. The last ones are surrogates and broken bytes, which a string of Go can have.
const CASED = [...LETTERS, ..."\u03a3\u03a3\u03a3\u03b1.'\u0301\u00ad \ufb01\u0149\u01c5\u0390\u1f88\u02b0", ...["eda080", "edb080", "eda081", "edb0bf", "ff", "eda0", "e282"].map((hex) => Buffer.from(hex, "hex"))];
const casedText = (r) => bytes(...many(r, 6, () => r.pick(CASED)));
const word = (r) => Array.from({ length: 1 + r.below(r.chance(0.6) ? 3 : 12) }, () => r.pick(LETTERS)).join("");
const otherCase = (r, c) => r.pick([c.toLowerCase(), c.toUpperCase(), c]);
const changed = (r, name) => [...name].map((c) => (r.chance(0.5) ? otherCase(r, c) : r.chance(0.1) ? r.pick(LETTERS) : c)).join("");

const SPECS = ["**", "**/*", "*", "*.*", "a", "b", "a*", "?", "??.ts", "*.ts", "*.min.js", "*.js", "node_modules", ".", "..", "", ".hidden", ".*", "a.min.js", "é", "A", "**a", "a?b", "*a*b*"];
const spec = (r) => `${r.chance(0.15) ? r.pick(["/", "/w/", "./", "../", "c:/"]) : ""}${[r.pick(SPECS), ...many(r, 3, () => r.pick(SPECS))].join("/")}${r.chance(0.1) ? "/" : ""}`;
const PLACES = ["a", "b", "ab.ts", "a.ts", "a.min.js", "x.js", ".hidden", "node_modules", "bower_components", "é", "A", "B.TS", "axb", "abab", "\u{1F600}", "x.vue", "a.x.vue", "K.vue"];
const MAPPED = [".vue", ".x.vue", ".VUE", ".css", ".ts", "vue", ""];

const CHECKS = {
    dynamic: (r) => [dynamicPath(r), r.pick(["", "a", ".ts", "?q", "#é", "\0"])],
    spec: (r) => {
        const specs = [spec(r), ...many(r, 2, () => spec(r))];
        const inputs = many(r, 6, () => (r.chance(0.4) ? "/w/" + filled(r, r.pick(specs).replaceAll("**", r.pick(["", "a", "a/b", ".hidden", "node_modules"])), () => "a") : `/w/${many(r, 3, () => r.pick(PLACES) + "/").join("")}${r.pick(PLACES)}`));
        return [String(r.below(4)), String(specs.length), ...specs, ...inputs];
    },
    // The file, a specifier, an extension, and for each mapper its extensions and "include" ("-" if it has none), each separated by "|".
    mapper: (r) => [`/w/${many(r, 2, () => r.pick(PLACES) + "/").join("")}${r.pick(PLACES)}`, r.pick(["./x.vue", "../a.x.vue", "./b/K.VUE", "a/x.vue", "./a.d.ts", "./a.ts", "./a.css", "./a", "."]), r.pick(MAPPED)]
        .concat(many(r, 3, () => [many(r, 2, () => r.pick(MAPPED)).join("|"), r.chance(0.5) ? "-" : many(r, 2, () => spec(r)).join("|")]).flat()),

    path: (r) => {
        const a = anyPath(r);
        return [a, near(r, a)];
    },
    // Go panics for "#" in a URL.
    rooted: (r) => {
        const root = r.pick(ROOTED);
        const a = rooted(r, root);
        const paths = [a, r.chance(0.5) ? rooted(r, root) : bytes(a, "/", relative(r)), r.chance(0.2) ? rooted(r, root) : relative(r)];
        return /:\/|~ts-uri~/.test(root) ? paths.map((p) => Buffer.from(p.toString("latin1").replaceAll("#", "_"), "latin1")) : paths;
    },
    spelling: (r) => {
        const name = word(r);
        return [name, ...many(r, 5, () => (r.chance(0.7) ? changed(r, name) : word(r)))];
    },
    case: (r) => [casedText(r), casedText(r)],
    version: (r) => [version(r), version(r)],
    range: (r) => [range(r), ...many(r, 5, () => version(r)), "7.1.2"],
    glob: (r) => {
        const pattern = glob(r);
        return [pattern, ...many(r, 5, () => filled(r, pattern, globInput))];
    },
    pattern: (r) => {
        const patterns = many(r, 8, () => r.pick(PATTERNS));
        return [patterns.length ? filled(r, r.pick(patterns), candidate) : candidate(r), ...patterns];
    },
    json: (r) => [packageJson(r)],
};

const decode = (line) => line.replace(/=(\S*)/g, (_, list) => `=${JSON.stringify(list.split(",").map((word) => Buffer.from(word, "hex").toString()))}`);

/// How often Go gave each short answer: shows whether the inputs reach both sides of a question.
function outcomesOf(lines) {
    const counts = new Map();
    for (const line of lines)
        for (const [, key, word] of line.matchAll(/(\w+)=(\S*)/g)) {
            const value = Buffer.from(word.split(",")[0], "hex").toString();
            if (/^(-?\d|true|false|<none>)$/.test(value)) counts.set(`${key}=${value}`, (counts.get(`${key}=${value}`) ?? 0) + 1);
        }
    return [...counts].sort().map(([key, n]) => `  ${key}: ${n}`).join("\n");
}

main(() => {
    const { count, seed, outcomes } = args("Compares the functions under module resolution in the Blood version with Go.", { count: 40000, seed: 1, outcomes: false });
    const r = random(seed);
    const go = buildGo("leaf", ["main.go"]);
    const blood = buildBlood("tsrs-blood-module", "oracle.module");
    let different = 0;
    for (const [name, make] of Object.entries({ ...CHECKS, fold: () => [], runes: () => [] })) {
        const lines = Array.from({ length: name === "fold" || name === "runes" ? 1 : count }, () => [name, ...make(r).map((arg) => Buffer.from(arg).toString("hex"))].join(" "));
        const file = path.join(ROOT, `target/blood-oracle/leaf-${name}.txt`);
        write(file, `${lines.join("\n")}\n`);
        // From the file and not from this process: a large input through a pipe can stall on macOS.
        const answers = (argv) => {
            const input = fs.openSync(file);
            const { stdout } = run(argv, { stdio: [input, "pipe", "pipe"] });
            fs.closeSync(input);
            return stdout.split("\n");
        };
        const [expected, found] = [answers([go]), answers([blood, "leaf"])];
        requireValue(expected.length === lines.length + 1, `${name}: Go answered ${expected.length - 1} of ${lines.length} questions`);
        const wrong = lines.map((_, i) => i).filter((i) => expected[i] !== found[i]);
        console.log(`${name}: ${lines.length - wrong.length}/${lines.length} identical`);
        if (outcomes) console.log(outcomesOf(expected));
        for (const i of wrong.slice(0, 5)) {
            const [a, b] = [expected[i], found[i] ?? ""].map((line) => line.split(" "));
            const at = a.findIndex((word, j) => word !== b[j]);
            const input = lines[i].split(" ").slice(1).map((arg) => JSON.stringify(Buffer.from(arg, "hex").toString()));
            console.log(`=== ${input.join(" ")}\n  Go:    ${decode(a[at])}\n  Blood: ${decode(b[at] ?? "(nothing)")}`);
        }
        different += wrong.length;
    }
    requireValue(different === 0, `${different} answers differ from Go`);
});
