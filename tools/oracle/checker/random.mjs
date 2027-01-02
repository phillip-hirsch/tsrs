// Random programs for the comparison of the checker. `randomScenarios` writes declarations that are full of generics, mapped and indexed types, tuples,
// unions, merged declarations and imports. `moduleScenarios` writes modules that export everything of each other. `circleScenarios` writes small programs whose types
// need each other before they are finished. `mixedScenarios` puts the files of several tests into one program, where names clash and declarations
// merge. The same seed gives the same programs.
import { random } from "../../lib/cli.mjs";

const some = (r, chance) => r() < chance;
const list = (r, min, max, make) => Array.from({ length: r.int(min, max) }, make);
const KEYS = ["a", "b", "c", "length", "'d-e'", "0", "1", "[key]", "[Symbol.iterator]", "constructor", "toString"];
const PRIMITIVES = ["string", "number", "boolean", "bigint", "symbol", "undefined", "null", "void", "never", "unknown", "any", "object", "{}", "Function"];
const LITERALS = ["'a'", "'b'", "'c'", "\"length\"", "0", "1", "-1", "1n", "true", "false", "`t`"];
const WITH_ONE = ["Array", "ReadonlyArray", "Promise", "Partial", "Required", "Readonly", "Uppercase", "Capitalize", "Set", "NoInfer", "ThisType", "Iterable"];
const WITH_TWO = ["Record", "Pick", "Map", "Omit", "Extract", "Exclude"];
const GLOBAL = ["Box", "Node", "Base", "Shape", "Kind", "Pair", "Fn"];

/// What a place in a program can name: type parameters, and the declarations of this file and of those that it imports.
function named(r, scope) {
    if (scope.parameters.length && some(r, 0.5)) return r.choice(scope.parameters);
    const name = r.choice(scope.types);
    if (some(r, 0.45)) return name;
    return `${name}<${list(r, 1, 2, () => type(r, scope, 1)).join(", ")}>`;
}

function tuple(r, scope, depth) {
    const hasLabels = some(r, 0.3);
    const element = (i) => {
        const t = () => type(r, scope, depth - 1);
        const label = hasLabels ? `e${i}` : "";
        const kind = r();
        if (kind < 0.2) return `...${label && `${label}: `}${some(r, 0.5) ? `${r.choice(PRIMITIVES)}[]` : t()}`;
        if (kind < 0.4) return label ? `${label}?: ${t()}` : `(${t()})?`;
        return label ? `${label}: ${t()}` : t();
    };
    return `${some(r, 0.2) ? "readonly " : ""}[${Array.from({ length: r.int(0, 4) }, (_, i) => element(i)).join(", ")}]`;
}

function mapped(r, scope, depth) {
    const inner = { ...scope, parameters: [...scope.parameters, "P"] };
    const constraint = some(r, 0.5) ? `keyof ${type(r, scope, 0)}` : type(r, scope, depth - 1);
    const as = some(r, 0.15) ? ` as ${r.choice(["`x${P & string}`", "P", "never", "Exclude<P, 'a'>"])}` : "";
    const template = some(r, 0.4) && constraint.startsWith("keyof ") ? `${constraint.slice(6)}[P]` : type(r, inner, depth - 1);
    return `{ ${r.choice(["", "", "readonly ", "-readonly "])}[P in ${constraint}${as}]${r.choice(["", "", "?", "-?"])}: ${template} }`;
}

function parameters(r, scope, depth) {
    const result = list(r, 0, 3, () => `${r.choice(["x", "y", "z"])}${some(r, 0.2) ? "?" : ""}: ${type(r, scope, depth)}`);
    if (some(r, 0.15)) result.push(`...rest: ${some(r, 0.5) ? `${type(r, scope, 0)}[]` : tuple(r, scope, depth)}`);
    if (some(r, 0.1)) result.unshift(`this: ${type(r, scope, 0)}`);
    return `(${result.join(", ")})`;
}

const returns = (r, scope, depth) => (some(r, 0.08) ? r.choice(["x is string", "asserts x", "this is string", "asserts x is number"]) : type(r, scope, depth));

function declared(r, scope, names, defaults) {
    const inner = { ...scope, parameters: [...scope.parameters, ...names] };
    const text = names.map((name) => {
        const constraint = some(r, 0.4) ? ` extends ${type(r, inner, 1)}` : "";
        return `${name}${constraint}${defaults && some(r, 0.3) ? ` = ${type(r, scope, 1)}` : ""}`;
    });
    return { text: names.length ? `<${text.join(", ")}>` : "", inner };
}

const typeParameters = (r, scope, defaults) => declared(r, scope, ["T", "U", "V"].slice(0, r.int(0, 3)), defaults);

function member(r, scope, depth) {
    const kind = r();
    const key = r.choice(KEYS);
    const t = () => type(r, scope, depth - 1);
    if (kind < 0.5) return `${some(r, 0.2) ? "readonly " : ""}${key}${some(r, 0.25) ? "?" : ""}: ${t()};`;
    if (kind < 0.7) {
        const { text, inner } = some(r, 0.4) ? declared(r, scope, ["M"], false) : { text: "", inner: scope };
        return `${key}${text}${parameters(r, inner, depth - 1)}: ${returns(r, inner, depth - 1)};`;
    }
    if (kind < 0.78) return `[k: ${r.choice(["string", "number", "symbol", "`x${string}`"])}]: ${t()};`;
    if (kind < 0.86) return `${parameters(r, scope, depth - 1)}: ${returns(r, scope, depth - 1)};`;
    if (kind < 0.92) return `new ${parameters(r, scope, depth - 1)}: ${t()};`;
    return `get ${key}(): ${t()}; set ${key}(value: ${t()});`;
}

const members = (r, scope, depth, max = 4) => list(r, 0, max, () => member(r, scope, depth)).join(" ");

function type(r, scope, depth) {
    if (depth <= 0) return some(r, 0.35) ? r.choice(PRIMITIVES) : some(r, 0.5) ? r.choice(LITERALS) : some(r, 0.5) && scope.parameters.length ? r.choice(scope.parameters) : r.choice(scope.types);
    const t = () => type(r, scope, depth - 1);
    switch (r.int(0, 19)) {
        case 0: case 1: return list(r, 2, 4, () => `(${t()})`).join(" | ");
        case 2: case 3: return list(r, 2, 3, () => `(${t()})`).join(" & ");
        case 4: case 5: return tuple(r, scope, depth);
        case 6: return `(${t()})[]`;
        case 7: case 8: return mapped(r, scope, depth);
        case 9: return `keyof (${t()})`;
        case 10: case 11: return `(${t()})[${some(r, 0.5) ? `keyof ${type(r, scope, 0)}` : type(r, scope, 0)}]`;
        case 12: return `{ ${members(r, scope, depth)} }`;
        case 13: return `(${some(r, 0.2) ? "new " : ""}${parameters(r, scope, depth - 1)} => ${returns(r, scope, depth - 1).replace("this is string", "string")})`;
        case 14: return `\`${r.choice(["", "x"])}\${${some(r, 0.6) ? type(r, scope, 0) : t()}}${r.choice(["", "-", "y"])}\``;
        case 15: return `${r.choice(WITH_ONE)}<${t()}>`;
        case 16: return `${r.choice(WITH_TWO)}<${t()}, ${t()}>`;
        case 17: return some(r, 0.3) ? `((${t()}) extends ${t()} ? ${t()} : ${t()})` : named(r, scope);
        case 18: return `typeof ${r.choice(scope.values)}`;
        default: return named(r, scope);
    }
}

/// The names that a destructuring declaration takes out of something.
function pattern(r, scope, depth) {
    const element = (i) => {
        const name = depth > 0 && some(r, 0.25) ? pattern(r, scope, depth - 1) : `p${depth}${i}`;
        const value = some(r, 0.3) ? ` = ${r.choice(["1", "'s'", "missing", "null", "p00", "v", "-1", "true", "undefined", "1n"])}` : "";
        return { name, value };
    };
    const count = r.int(0, 3);
    if (some(r, 0.5)) {
        const parts = Array.from({ length: count }, (_, i) => {
            const { name, value } = element(i);
            return `${some(r, 0.5) && name.startsWith("p") ? "" : `${r.choice(KEYS)}: `}${name}${value}`;
        });
        if (some(r, 0.4)) parts.push(`...e${depth}${some(r, 0.2) ? " = missing" : ""}`);
        return `{ ${parts.join(", ")} }`;
    }
    const parts = Array.from({ length: count }, (_, i) => (some(r, 0.15) ? "" : Object.values(element(i)).join("")));
    if (some(r, 0.4)) parts.push(`...${some(r, 0.8) ? `e${depth}` : pattern(r, scope, 0)}`);
    return `[${parts.join(", ")}]`;
}

/// A JavaScript file, where assignments and comments declare things.
function javascript(r, scope) {
    const value = () => r.choice(["1", "'s'", "null", "undefined", "true", "1n", "-1", "`t`"]);
    const comment = () => (some(r, 0.5) ? `/** @type {${type(r, { ...scope, types: [...scope.types, "Void", "Null", "Object", "String", "Number", "Function", "Object<string, number>", "Array"] }, 2)}} */ ` : "");
    const key = () => r.choice(["a", "b", "length", "c"]);
    const access = (name) => (some(r, 0.8) ? `${name}.${key()}` : `${name}["${key()}"]`);
    const line = () =>
        r.choice([
            () => `${comment()}exports.${key()} = ${value()};`,
            () => `${comment()}module.exports.${key()} = ${value()};`,
            () => `class ${r.choice(scope.own)} { constructor() { ${list(r, 0, 3, () => `${comment()}${access("this")} = ${value()};`).join(" ")} } m() { ${comment()}${access("this")} = ${value()}; } }`,
            () => `function ${r.choice(scope.values)}(x) { ${comment()}${access("this")} = ${value()}; }`,
            () => `${comment()}${r.choice(scope.values)}.${key()} = ${value()};`,
            () => `${comment()}var ${r.choice(scope.values)} = ${r.choice([value(), "{}", "function () {}"])};`,
            () => `/** @typedef {${type(r, scope, 2)}} ${r.choice(scope.own)} */`,
            () => `/** @template T\n * @typedef {${type(r, { ...scope, parameters: ["T"] }, 2)}} ${r.choice(scope.own)} */`,
            () => `/** @param {${type(r, scope, 1)}} x @param {${type(r, scope, 1)}} [y] @returns {${type(r, scope, 1)}} */ function ${r.choice(scope.values)}(x, y) { return null; }`,
        ])();
    return `${list(r, 3, 8, line).join("\n")}\n`;
}

function classMember(r, scope) {
    const kind = r();
    const key = r.choice(KEYS);
    const modifiers = some(r, 0.4) ? `${r.choice(["readonly", "static", "protected", "private", "declare", "abstract", "accessor", "override"])} ` : "";
    const t = () => type(r, scope, 2);
    if (kind < 0.5) return `${modifiers}${key}${r.choice(["", "", "?", "!"])}: ${t()};`;
    if (kind < 0.6) return `constructor(${some(r, 0.5) ? "private " : ""}p: ${t()}) { }`;
    if (kind < 0.8) return `get ${key}(): ${t()} { return null! } ${some(r, 0.5) ? `set ${key}(v${some(r, 0.5) ? `: ${t()}` : ""}) { }` : ""}`;
    if (kind < 0.9) return `#p: ${t()};`;
    return `${modifiers.replace(/declare|accessor|readonly/, "")}${key}${parameters(r, scope, 1)}: ${t()} { return null! }`;
}

function heritage(r, scope, chance) {
    return some(r, chance) ? ` extends ${named(r, { ...scope, parameters: some(r, 0.1) ? scope.parameters : [] })}` : "";
}

function declaration(r, scope, isModule) {
    const { text, inner } = typeParameters(r, scope, true);
    const name = r.choice(scope.own);
    const exported = isModule && some(r, 0.7) ? "export " : "";
    switch (r.int(0, 15)) {
        case 14: return `${exported}function ${r.choice(scope.values)}${text}(${list(r, 1, 2, () => `${pattern(r, inner, 1)}: ${type(r, inner, 2)}`).join(", ")}) { }`;
        case 15: return `${exported}declare const ${pattern(r, scope, 1)}: ${type(r, scope, 2)};`;
        case 0: case 1: case 2: return `${exported}interface ${name}${text}${heritage(r, inner, 0.5)} { ${members(r, inner, 2)} }`;
        case 3: case 4: case 5: case 6: return `${exported}type ${name}${text} = ${type(r, inner, 3)};`;
        case 7: case 8: return `${exported}${some(r, 0.2) ? "abstract " : ""}class ${name}${text}${heritage(r, inner, 0.4)}${some(r, 0.2) ? ` implements ${named(r, inner)}` : ""} { ${list(r, 0, 4, () => classMember(r, inner)).join(" ")} }`;
        case 9: return `${exported}${some(r, 0.4) ? "const " : ""}enum ${name} { ${list(r, 0, 4, () => `${r.choice(["A", "B", "C", "'d'"])}${some(r, 0.5) ? ` = ${r.choice(["1", "'s'", "A << 2", "-1", "B | 4", "`x`", "A + B", "1 / 0"])}` : ""}`).join(", ")} }`;
        case 10: return `${exported}namespace ${name} { ${list(r, 0, 3, () => declaration(r, { ...scope, types: [...scope.types, ...scope.own] }, true)).join(" ")} }`;
        case 11: return `${exported}function ${r.choice(scope.values)}${text}${parameters(r, inner, 2)}: ${returns(r, inner, 2)}${some(r, 0.5) ? ";" : " { return null! }"}`;
        default: return `${exported}${some(r, 0.5) ? "declare " : ""}${r.choice(["const", "let", "var"])} ${r.choice(scope.values)}: ${type(r, scope, 3)};`;
    }
}

const OPTIONS = [["--strict", "true"], ["--strict", "false"], ["--exactOptionalPropertyTypes", "true"], ["--noUncheckedIndexedAccess", "true"], ["--target", "es5"], ["--target", "esnext"], ["--useDefineForClassFields", "false"], ["--isolatedModules", "true"]];

function scenario(r, name) {
    const count = r.int(1, 3);
    const files = {};
    const args = ["--noEmit", ...list(r, 1, 3, () => r.choice(OPTIONS)).flat()];
    for (let i = 0; i < count; i++) {
        const isModule = count > 1 || some(r, 0.3);
        const own = r.shuffle([...GLOBAL]).slice(0, r.int(2, 5));
        const types = [...own];
        const lines = [];
        if (isModule) {
            for (let j = 0; j < count; j++) {
                if (j === i && !some(r, 0.1)) continue;
                const names = r.shuffle([...GLOBAL]).slice(0, r.int(1, 3));
                const renamed = names.map((n) => (some(r, 0.3) ? `${n} as I${n}` : n));
                lines.push(r.choice([`import { ${renamed.join(", ")} } from "./f${j}";`, `import type { ${renamed.join(", ")} } from "./f${j}";`, `import * as ns${j} from "./f${j}";`, `export * from "./f${j}";`, `export { ${renamed.join(", ")} } from "./f${j}";`]));
                if (lines.at(-1).startsWith("import * as")) types.push(...names.map((n) => `ns${j}.${n}`));
                else if (lines.at(-1).startsWith("import")) types.push(...renamed.map((n) => n.split(" ").at(-1)));
            }
            if (some(r, 0.15)) lines.push(`declare global { interface ${r.choice(GLOBAL)} { g: ${type(r, { types, values: ["v"], own, parameters: [] }, 1)} } }`);
        }
        const scope = { types, own, values: ["v", "w", "fn", "key"], parameters: [] };
        lines.push("declare const key: unique symbol;");
        for (let j = r.int(3, 9); j > 0; j--) lines.push(declaration(r, scope, isModule));
        files[`/.src/f${i}.ts`] = `${lines.join("\n")}\n`;
        if (i === 0 && some(r, 0.15)) {
            files["/.src/j.js"] = javascript(r, { ...scope, types: own });
            args.push("--allowJs", "true", "--checkJs", some(r, 0.8) ? "true" : "false");
        }
    }
    return { name, cwd: "/.src", caseSensitive: true, smallLibs: false, files, args: [...args, ...Object.keys(files)] };
}

export function randomScenarios(seed, count) {
    const r = random(seed * 6007 + 17);
    return Array.from({ length: count }, (_, i) => scenario(r, `random ${seed} ${i}`));
}

const EXPORTS = ["A", "B", "C", "x", "y", "f", "N", "E"];

/// What a module has from another one.
function reexport(r, module, i) {
    const [name, other] = [r.choice(EXPORTS), r.choice(EXPORTS)];
    return r.choice([
        ...Array(3).fill(`export * from "${module}";`),
        `export type * from "${module}";`,
        `export * as S from "${module}";`,
        `export { ${name} } from "${module}";`,
        `export { ${name} as ${other} } from "${module}";`,
        `import * as q${i} from "${module}"; export type K${i} = keyof typeof q${i}; export const v${i} = q${i}.${name};`,
        `import { ${name} as r${i} } from "${module}"; export type U${i} = r${i}; export { r${i} as ${other} };`,
    ]);
}

/// Long chains, circles and names that several modules export.
function modules(r, name) {
    const count = some(r, 0.8) ? r.int(2, 9) : r.int(18, 42);
    const near = r.choice([0, 0.7, 0.7]); // how likely a module takes the exports of the one before it
    const files = {};
    for (let i = 0; i < count; i++) {
        const own = [`export interface A { a${i}: number }`, `export type B = { b: ${i} } | Own;`, `export class C { c${i} = ${i} }`, `export const x: ${i} = ${i};`, "export let y: typeof x;", `export function f(p: ${i}): "${i}" { return "${i}" }`, `export namespace N { export const n${i} = ${i}; export interface M { m: N.M } }`, `export enum E { e${i}, z }`];
        const exported = list(r, 1, 4, (_, j) => reexport(r, `./m${some(r, near) ? Math.max(0, i - r.int(1, 2)) : r.int(0, count - 1)}`, j));
        files[`/.src/m${i}.ts`] = `${r.shuffle([...exported, ...r.shuffle(own).slice(0, r.int(0, 3)), `interface Own { q: ${i} }`]).join("\n")}\n`;
    }
    const uses = Array.from({ length: Math.min(count, 4) }, (_, i) => `import * as n${i} from "./m${count - 1 - i}"; export type K${i} = keyof typeof n${i}; export let w${i}: (typeof n${i})["${r.choice(EXPORTS)}"]; import { ${r.choice(EXPORTS)} as p${i} } from "./m${count - 1 - i}"; export let o${i}: p${i};`);
    files["/.src/main.ts"] = `${uses.join("\n")}\nexport * from "./m0"; export * from "./m${count - 1}";\n`;
    return { name, cwd: "/.src", caseSensitive: true, smallLibs: true, files, args: ["--noEmit", "--strict", "true", "/.src/main.ts"] };
}

export function moduleScenarios(seed, count) {
    const r = random(seed * 5003 + 41);
    return Array.from({ length: count }, (_, i) => modules(r, `modules ${seed} ${i}`));
}

const CIRCLE_TYPES = ["A", "B", "C", "D"];
const CIRCLE_KEYS = ["k", "a", "b", "late"];
const CIRCLE_LITERALS = ["\"late\"", "\"late\"", "\"k\"", "\"a\"", "number", "string", "boolean"];

/// What a type of such a program takes from another one. It has no kind of type that Blood can't answer yet: each of those costs a whole new round.
function circleType(r, chance) {
    if (!some(r, chance)) return r.choice(CIRCLE_LITERALS);
    const key = r.choice(CIRCLE_KEYS);
    const name = r.choice(CIRCLE_TYPES);
    const t = () => circleType(r, chance / 2);
    return r.choice([
        ...Array(5).fill(`typeof ${r.choice(["v", "w"])}.${key}`),
        `typeof s${name}.${key}`,
        `typeof s${name}`,
        ...Array(3).fill(`${name}["${key}"]`),
        `(${name} & ${r.choice(CIRCLE_TYPES)})["${key}"]`,
        `(${t()}) & ${t()}`,
        `(${t()}) | ${t()}`,
        `keyof ${name}`,
        name,
        `(p: ${t()}) => ${t()}`,
    ]);
}

function circleMembers(r, prefix = "") {
    return list(r, 1, 3, () => {
        const name = some(r, 0.3) ? `[${r.choice(["v", "w"])}.${r.choice(CIRCLE_KEYS)}]` : r.choice(CIRCLE_KEYS);
        if (!prefix && some(r, 0.15)) return `[x: string]: ${circleType(r, 0.5)};`;
        if (!prefix && some(r, 0.1)) return `(p: ${circleType(r, 0.5)}): ${circleType(r, 0.5)};`;
        return `${prefix && some(r, 0.5) ? prefix : ""}${some(r, 0.15) ? "readonly " : ""}${name}${some(r, 0.15) ? "?" : ""}: ${circleType(r, 0.35)};`;
    }).join(" ");
}

function circle(r, name) {
    const other = (i) => r.choice(CIRCLE_TYPES.filter((_, j) => j < i || some(r, 0.1)).concat("Object"));
    const part = (i) => (some(r, 0.5) ? other(i) : `{ ${circleMembers(r)} }`);
    const lines = CIRCLE_TYPES.flatMap((type, i) => {
        const kind = r();
        const value = (text) => `declare const s${type}: ${text};`;
        if (kind < 0.45) return [`interface ${type}${some(r, 0.7) ? ` extends ${other(i)}` : ""} { ${circleMembers(r)} }`, value(`{ new (): ${type}; ${circleMembers(r)} }`)];
        if (kind < 0.75) return [`type ${type} = ${list(r, 1, 3, () => part(i)).join(some(r, 0.85) ? " & " : " | ")};`, value(type)];
        return [`declare class ${type} { ${circleMembers(r, "static ")} ${some(r, 0.4) ? `constructor(p: ${circleType(r, 0.6)});` : ""} }`, value(`typeof ${type}${some(r, 0.5) ? ` & ${part(4)}` : ""}`)];
    });
    for (const value of ["v", "w"]) lines.push(`declare const ${value}: ${list(r, 1, 3, () => part(4)).join(" & ")};`);
    lines.push(...list(r, 1, 3, (_, i) => `declare const u${i}: ${circleType(r, 1)};`));
    return { name, cwd: "/.src", caseSensitive: true, smallLibs: true, files: { "/.src/a.ts": `${r.shuffle(lines).join("\n")}\n` }, args: ["--noEmit", "--strict", some(r, 0.8) ? "true" : "false", "/.src/a.ts"] };
}

export function circleScenarios(seed, count) {
    const r = random(seed * 9001 + 53);
    return Array.from({ length: count }, (_, i) => circle(r, `circles ${seed} ${i}`));
}

/// The files of two or three tests as one program with the options of the first. Files of the same name become one file.
export function mixedScenarios(tests, seed, count) {
    const r = random(seed * 7001 + 29);
    return Array.from({ length: count }, (_, i) => {
        const parts = list(r, 2, 3, () => r.choice(tests));
        const files = {};
        for (const part of parts)
            for (const [name, text] of Object.entries(part.files)) {
                const isCode = typeof text === "string" && typeof files[name] === "string" && /\.[cm]?[jt]sx?$/.test(name);
                files[name] = isCode ? `${files[name]}\n${text}` : (files[name] ?? text);
            }
        const given = new Set(parts[0].args);
        return { ...parts[0], name: `mixed ${seed} ${i}: ${parts.map((p) => p.name.split(" ")[0].split("/").at(-1)).join(" + ")}`, files, args: [...parts[0].args, ...parts.slice(1).flatMap((p) => p.args.filter((a) => a.startsWith("/") && !given.has(a) && given.add(a)))] };
    });
}
