// Scenarios for the real file system: the random trees of trees.mjs, with what a tree in memory doesn't have. That is, names with other characters,
// files and folders that can't be read, pipes, links in a circle, other encodings, and requests that change files. Also scenarios for a project
// that is on the disk already.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { random, requireValue } from "../../lib/cli.mjs";
import { randomScenario } from "./trees.mjs";

const NAMES = ["é.ts", "e\u0301.ts", "a b.ts", "a\\b.ts", "a:b.ts", "日本.ts", "\u{1F600}.d.ts", "a\nb.ts", ".hidden.ts", "...", "#x.ts", "%41.ts", "K.ts", "\u212A.ts", "ß.ts", "SS.ts", "x.ts ", "*.ts"];
const FOLDERS = ["é", "a b", ".git", "日本", "a\\b", "K", "..."];
const utf16 = (text, big) => {
    const bytes = Buffer.from("\uFEFF" + text, "utf16le");
    return big ? bytes.swap16() : bytes;
};
const CONTENTS = [Buffer.from(""), Buffer.from("\uFEFF"), Buffer.from("\uFEFF{}"), Buffer.from([0xef, 0xbb]), Buffer.from([0xff, 0xfe]), Buffer.from([0xfe, 0xff, 0x61]), Buffer.from([0xff, 0xfe, 0x61, 0, 0x62]), Buffer.from([0x61, 0xff, 0x62])]
    .concat([utf16("a\u{1F600}é"), utf16("a\u{1F600}é", true), Buffer.from([0xff, 0xfe, 0x00, 0xd8, 0x61, 0]), Buffer.from("x".repeat(70_000)), Buffer.from("\0")]);
const PACKAGES = [utf16('{"name":"a","main":"./lib"}'), utf16('{"types":"./a.d.ts"}', true), Buffer.from('\uFEFF{"main":"./b"}'), Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d])];

/// Puts `root` before every path that starts at the root.
function under(root, value) {
    if (typeof value === "string") return value.startsWith("/") ? (value === "/" ? root : root + value) : value;
    if (Array.isArray(value)) return value.map((item) => under(root, item));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key.startsWith("/") ? root + key : key, under(root, item)]));
    return value;
}

/// A scenario, and how to make its files: a list of [operation, path, argument].
function diskScenario(seed, root, writes) {
    const { files, ...scenario } = under(root, randomScenario(seed));
    const next = random(seed + 7);
    const below = (n) => Math.floor(next() * n);
    const chance = (p) => next() < p;
    const pick = (list) => list[below(list.length)];
    const shuffled = (list) => random(seed + 9).shuffle(list);
    const times = (most, act) => {
        for (let i = below(most + 1); i > 0; i--) act();
    };
    const steps = Object.entries(files).map(([file, content]) => (typeof content === "string" ? ["file", file, content] : ["link", file, content.symlink]));
    const known = steps.map(([, file]) => file);
    const folders = [...new Set(known.map((file) => path.posix.dirname(file)))].filter((folder) => folder.startsWith(root + "/")).concat(`${root}/p`);
    const add = (...step) => {
        steps.push(step);
        known.push(step[1]);
    };
    times(4, () => {
        const folder = chance(0.3) ? `${pick(folders)}/${pick(FOLDERS)}` : pick(folders);
        if (!folders.includes(folder)) folders.push(folder);
        add("file", `${folder}/${pick(NAMES)}`, pick(CONTENTS));
    });
    times(2, () => add("file", `${pick(folders)}/package.json`, pick(PACKAGES)));
    times(4, () => {
        const from = `${pick(folders)}/${pick(["link", "loop", "a", "b.ts", "index.d.ts", "K", "é"])}`;
        const to = pick([() => pick(known), () => pick(folders), () => from, () => root + "/nowhere", () => pick(known) + "/", () => path.posix.join(pick(folders), "link")])();
        add("link", from, chance(0.6) ? path.posix.relative(path.posix.dirname(from), to) || "." : to);
    });
    if (chance(0.4)) {
        // Directories of types whose names are other ones once their `\` is a `/`.
        const root = pick(scenario.options.typeRoots?.filter((folder) => folder.startsWith("/")) ?? [`${folders.at(-1)}/node_modules/@types`]) ?? `${folders.at(-1)}/types`;
        times(4, () => add("file", `${root}/${pick(["a\\z", "z", "a\\.b", ".x\\y", "é", "b"])}/${pick(["index.d.ts", "package.json"])}`, pick(['{"typings":null}', "{}", ""])));
        scenario.options.types = pick([["*"], ["b", "*", "a"], ["*", "z"]]);
    }
    if (chance(0.3)) {
        // Names that TypeScript reads as a drive or a URL, and names of links that lead elsewhere once their `\` is a `/`.
        const [folder, other] = [pick(folders), pick(folders)];
        add("file", `${folder}/d:/a.ts`, "");
        add("file", `${folder}/x:/a/b.ts`, "");
        add("link", `${folder}/${pick(["index.ts", "a.ts", "lib.ts"])}`, pick(["d:/a.ts", "x://a/b.ts", "./d:/a.ts", "d:"]));
        add("link", `${other}/${pick(["missing\\..\\a.ts", "lib\\a.ts", "..\\index.ts", "a\\"])}`, pick([pick(known), "a.ts", "nowhere"]));
    }
    if (!writes && chance(0.2)) {
        // A link through a name that isn't UTF-8, which only Linux has. Elsewhere it leads nowhere. It is outside of
        // the tree, because no answer in JSON can have it.
        const [folder, link] = [pick(folders), `${pick(folders)}/node_modules/raw`];
        steps.push(["raw", link, folder, `${root}-raw-`]);
        known.push(link);
        for (const kind of ["stat", "list"]) scenario.requests.push({ kind, name: "", file: link, mode: 0 });
        for (const name of ["raw", "raw/index.ts"]) scenario.requests.push({ kind: "module", name, file: `${path.posix.dirname(path.posix.dirname(link))}/x.ts`, mode: 0 });
    }
    if (chance(0.1)) add("pipe", `${pick(folders)}/pipe.ts`);
    times(3, () => steps.push(chance(0.5) ? ["mode", pick(known), pick([0, 0, 0o200, 0o444])] : ["mode", pick(folders), pick([0, 0o111, 0o444, 0o555])]));

    const place = () => {
        const chosen = pick(chance(0.6) ? known : folders);
        return pick([chosen, chosen, chosen, path.posix.dirname(chosen), chosen + "/", chosen.toUpperCase().replace(root.toUpperCase(), root), `${chosen}/x`, `${chosen}/../${pick(["a", "index.ts"])}`]);
    };
    const ask = (kind) => {
        const file = place();
        // Nobody writes to the pipe, so a program that reads it would wait forever.
        if (!(kind === "read" && /pipe/i.test(file))) scenario.requests.push({ kind, name: "", file, mode: 0 });
    };
    for (let i = 0; i < 12; i++) ask(pick(["list", "stat", "read", "read"]));
    ask("walk");
    // Go reads directories ahead when it looks for entry points, also ones that it then has no use for. So the cache knows more in Go.
    if (writes && scenario.cached) scenario.requests = scenario.requests.filter(({ kind }) => kind !== "entrypoints");
    const lookups = scenario.requests.filter(({ kind }) => ["module", "type", "stat", "list", "read", "config"].includes(kind));
    const links = steps.filter(([operation]) => operation === "link").map(([, file]) => file.toLowerCase());
    if (writes && chance(0.3)) {
        // A path through a link that leads nowhere at first. The cache keeps that answer, also after something below it was found.
        const link = `${pick(folders)}/late`;
        steps.push(["link", link, pick(folders)]);
        links.push(link.toLowerCase());
        const stat = (file) => ({ kind: "stat", name: "", file, mode: 0 });
        const asked = [`${link}/new`, `${link}/new/a.ts`];
        scenario.requests.push(stat(asked[0]), { kind: "write", name: "", file: asked[1], mode: 0, text: "" }, ...shuffled([...asked, ...asked]).map(stat));
    }
    if (writes)
        for (let i = 0; i < 10; i++) {
            // The answers from before the change, with a cache and without.
            times(3, () => scenario.requests.push(pick(lookups)));
            if (scenario.cached && chance(0.2)) scenario.requests.push({ kind: "cache", name: pick(["clear", "clear", "disable", "enable"]), file: root, mode: 0 });
            const kind = pick(["write", "write", "append", "remove", "times"]);
            const file = path.posix.normalize(chance(0.5) ? place() : `${pick(folders)}/${pick(["new", "a", "é"])}/${pick(["new/a.ts", "a.ts", "b"])}`);
            // `remove` takes everything under a folder with it.
            if (!file.startsWith(root + "/") || /pipe/i.test(file)) continue;
            // Blood takes the real path of a directory from the cache, where Go asks again: see "Not the same as Go" in blood/PORTING.md.
            if (scenario.cached && kind === "remove" && links.some((link) => `${link}/`.startsWith(`${file.toLowerCase().replace(/\/$/, "")}/`))) continue;
            scenario.requests.push({ kind, name: "", file, mode: below(9) - 4, text: pick(["", "text", "é\u{1F600}"]) }, { kind: "stat", name: "", file, mode: 0 }, { kind: "read", name: "", file, mode: 0 });
        }
    return { scenario: { ...scenario, name: `disk/${seed}`, disk: true }, steps };
}

function make(steps) {
    for (const [operation, file, argument, start] of steps) {
        try {
            if (operation === "mode") {
                if (!fs.lstatSync(file).isSymbolicLink()) fs.chmodSync(file, argument);
                continue;
            }
            fs.mkdirSync(path.dirname(file), { recursive: true });
            if (operation === "file") fs.writeFileSync(file, argument, { flag: "wx" });
            else if (operation === "link") fs.symlinkSync(argument, file);
            else if (operation === "raw") {
                const between = Buffer.concat([Buffer.from(start), Buffer.from([0xff])]);
                fs.symlinkSync(between, file);
                fs.symlinkSync(argument, between);
            }
            else execFileSync("mkfifo", [file]);
        } catch {
            // Something is in the way, such as the same name in another case. The next program gets the same tree.
        }
    }
}

/// Deletes the trees, whatever their permissions are.
export function clear(folder) {
    if (!fs.existsSync(folder)) return;
    execFileSync("chmod", ["-R", "u+rwx", folder]);
    fs.rmSync(folder, { recursive: true });
}

/// What is on the disk under `folder`.
export function snapshot(folder) {
    const lines = [];
    const visit = (file) => {
        const stat = fs.lstatSync(file);
        const mode = (stat.mode & 0o7777).toString(8);
        if (stat.isSymbolicLink()) lines.push(`${file} -> ${fs.readlinkSync(file)}`);
        else if (stat.isDirectory()) {
            lines.push(`${file}/ ${mode}`);
            fs.chmodSync(file, 0o700);
            for (const name of fs.readdirSync(file).sort()) visit(path.join(file, name));
        } else if (stat.isFile()) {
            fs.chmodSync(file, 0o600);
            lines.push(`${file} ${mode} ${createHash("sha1").update(fs.readFileSync(file)).digest("hex")}`);
        } else lines.push(`${file} other`);
    };
    visit(folder);
    return lines;
}

/// Scenarios on trees below `folder`, and a function that makes these trees anew.
export function diskScenarios(folder, seed, count, writes) {
    requireValue(path.basename(folder) === "disk", `not a folder for test trees: ${folder}`);
    const made = Array.from({ length: count }, (_, i) => diskScenario(seed * 1_000_000 + i, path.join(folder, `t${i}`), writes));
    const reset = () => {
        clear(folder);
        fs.mkdirSync(folder, { recursive: true });
        for (const { steps } of made) make(steps);
    };
    return { text: made.map(({ scenario }) => JSON.stringify(scenario)).join("\n") + "\n", reset };
}

const SPECIFIER = /(?:\bfrom|\bimport|\brequire|\bimport\s*\(|\brequire\s*\()\s*(["'])([^"'\n]+)\1|<reference\s+types=(["'])([^"'\n]+)\3/g;

/// The names that the source files under `folder`, those of its packages included, ask for: [kind, name, file]. It takes `count` of them.
export function projectNames(folder, count, seed) {
    const files = [];
    const visit = (directory) => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            if (entry.isDirectory() && entry.name !== ".git") visit(path.join(directory, entry.name));
            else if (entry.isFile() && /\.([cm]?[jt]sx?|vue)$/.test(entry.name) && !entry.name.endsWith(".min.js")) files.push(path.join(directory, entry.name));
        }
    };
    visit(fs.realpathSync(folder));
    random(seed).shuffle(files);
    const names = new Map();
    for (const file of files) {
        if (names.size >= count) break;
        for (const [, , module, , type] of fs.readFileSync(file, "utf8").slice(0, 200_000).matchAll(SPECIFIER)) {
            const kind = module ? "module" : "type";
            names.set(`${kind}|${module ?? type}|${path.dirname(file)}`, [kind, module ?? type, file]);
        }
    }
    return [...names.values()];
}

/// Scenarios with these names in some modes of resolution.
export function projectScenarios(folder, count, seed) {
    const names = projectNames(folder, count, seed);
    const settings = [
        { module: 99, moduleResolution: 100 },
        { module: 199, moduleResolution: 99, allowJs: true },
        { module: 1, moduleResolution: 100, resolveJsonModule: true, customConditions: ["development", "source"] },
        { module: 100, moduleResolution: 3, preserveSymlinks: true },
    ];
    const lines = [];
    for (let at = 0; at < names.length; at += 2000) {
        const requests = names.slice(at, at + 2000).map(([kind, name, file], i) => ({ kind, name, file, mode: i % 3 ? 99 : 1 }));
        lines.push(JSON.stringify({ name: `project/${lines.length}`, cwd: path.resolve(folder), disk: true, files: {}, options: settings[lines.length % settings.length], requests }));
    }
    return lines.join("\n") + "\n";
}
