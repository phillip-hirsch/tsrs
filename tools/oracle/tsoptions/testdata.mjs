// Scenarios for tools/oracle/tsoptions/main.go from the pinned test suite: every command line and every tsconfig.json of the baselines and of the
// test cases, and every JSON text and list of arguments in Go's own unit tests of these packages.
import path from "node:path";
import { read, requireValue, ROOT, walk } from "../../lib/cli.mjs";

export const TSC = path.join(ROOT, "ts-ref/tsc");
export const BASELINES = path.join(TSC, "testdata/baselines/reference");
export const relative = (file) => path.relative(TSC, file);

/// The files in a text with a line `//// [name]` before each. `end` starts what comes after the last one.
export function filesIn(text, end) {
    const files = {};
    let current, lines;
    const finish = () => {
        // A blank line follows each file.
        if (current) files[current] = lines.join("\n").replace(/\n\n?$/, "");
    };
    for (const line of text.split("\n")) {
        const header = line.match(/^\/\/\/\/ \[([^\]]+)\](.*)$/);
        if (!header && !(end && line.startsWith(end))) {
            lines?.push(line);
            continue;
        }
        finish();
        current = undefined;
        if (!header) break;
        const link = header[2].match(/^ -> (\S+)/);
        if (link) files[header[1]] = { symlink: link[1] };
        else [current, lines] = [header[1], []];
    }
    finish();
    return files;
}

/// A tree in memory can't have a file below a link or below another file.
export function possible(files) {
    const names = new Set(Object.keys(files));
    const above = (file) => file.split("/").slice(1, -1).map((_, i, parts) => file.split("/")[0] + "/" + parts.slice(0, i + 1).join("/"));
    return Object.fromEntries(Object.entries(files).filter(([file]) => /^(\/|[a-zA-Z]:\/)/.test(file) && !above(file).some((folder) => names.has(folder))));
}

const base = { cwd: "/", caseSensitive: true, files: {} };

/// Each config as a file, as a text, and as a value from an API.
function configScenarios(name, scenario, config, text) {
    const given = { ...base, ...scenario, name, configs: [config] };
    return [
        { ...given, kind: "config", files: { ...given.files, [config]: text } },
        { ...given, kind: "source", text, base: path.posix.dirname(config) },
        { ...given, kind: "json", text },
        { ...given, kind: "json", text, base: path.posix.dirname(config) },
    ];
}

const probesOf = (files) => [...new Set(Object.keys(files).flatMap((file) => [file, path.posix.dirname(file)]))].slice(0, 40);

function commandLineBaselines() {
    const result = [];
    for (const file of walk(path.join(BASELINES, "tsoptions"), (f) => f.endsWith(".js"))) {
        const args = read(file).match(/^Args::\n(\[.*\])$/m);
        if (args) for (const kind of ["command", "build"]) result.push({ ...base, name: relative(file), kind, args: JSON.parse(args[1]), files: { "/.ts": "", "/0.ts": "" } });
    }
    return result;
}

function configBaselines() {
    const result = [];
    for (const file of walk(path.join(BASELINES, "config"), (f) => f.endsWith(".js"))) {
        const text = read(file);
        // A baseline has one part for each input.
        for (const [i, part] of text.split(/^Fs::$/m).slice(1).entries()) {
            const name = part.match(/^configFileName:: (.*)$/m)?.[1];
            if (!name) continue;
            const files = possible(filesIn(part, "configFileName::"));
            const cwd = Object.keys(files).some((f) => f.startsWith("c:/")) ? "c:/dev" : "/apath";
            const config = /^(\/|[a-z]:\/)/i.test(name) ? name : `${cwd}/${name}`;
            const given = text.split(/^Fs::$/m)[i].match(/^config:\n([\s\S]*?)\n$/m)?.[1];
            const content = given ?? files[config];
            if (typeof content !== "string") continue;
            for (const caseSensitive of [true, false]) result.push(...configScenarios(`${relative(file)} ${i}`, { cwd, caseSensitive, files, probes: probesOf(files) }, config, content));
        }
    }
    return result;
}

/// The first state of each test of `tsc`, with its command lines.
function commandBaselines() {
    const result = [];
    for (const suite of ["tsc", "tsbuild", "tscWatch", "tsbuildWatch"])
        for (const file of walk(path.join(BASELINES, suite), (f) => f.endsWith(".js"))) {
            const text = read(file);
            const start = text.match(/^currentDirectory::(.*)\nuseCaseSensitiveFileNames::(true|false)\nInput::\n/);
            if (!start) continue;
            const rest = text.slice(start[0].length);
            const files = possible(filesIn(rest, "tsc "));
            const given = { ...base, name: relative(file), cwd: start[1], caseSensitive: start[2] === "true", files, probes: probesOf(files) };
            for (const line of new Set(rest.match(/^tsc .*$/gm))) {
                const args = line.split(" ").slice(1);
                const isBuild = ["-b", "--b", "-build", "--build"].includes(args[0]?.toLowerCase());
                result.push({ ...given, kind: isBuild ? "build" : "command", args });
            }
            const configs = Object.keys(files).filter((f) => /config[^/]*\.json$/.test(f) && typeof files[f] === "string");
            if (configs.length) result.push({ ...given, kind: "config", configs });
        }
    return result;
}

/// The test cases with a tsconfig.json.
function caseScenarios() {
    const result = [];
    const cases = path.join(TSC, "testdata/tests/cases");
    for (const file of walk(cases, (f) => /\.tsx?$/.test(f))) {
        const text = read(file).replace(/\r\n?/g, "\n");
        if (!/^\/\/\s*@filename\s*:.*config.*\.json/im.test(text)) continue;
        const files = {};
        let current;
        const absolute = (name) => path.posix.resolve("/.src", name.trim().replaceAll("\\", "/"));
        for (const line of text.split("\n")) {
            const name = line.match(/^\/\/\s*@filename\s*:\s*([^\r\n]*)/i);
            if (name) files[(current = absolute(name[1]))] = "";
            else if (current && !/^\/\/\s*@\w+\s*:/.test(line)) files[current] += line + "\n";
        }
        const kept = possible(files);
        const configs = Object.keys(kept).filter((f) => /config[^/]*\.json$/.test(f));
        if (configs.length) result.push({ ...base, name: relative(file), kind: "config", cwd: "/.src", files: kept, configs, probes: probesOf(kept) });
    }
    return result;
}

/// All raw strings in Go's tests that look like a config, each in the same small project.
function unitTests() {
    const result = [];
    const files = { "/p/a.ts": "", "/p/index.ts": "", "/p/src/main.ts": "", "/p/src/b.tsx": "", "/p/c.js": "", "/p/d.json": "{}", "/p/e.vue": "", "/p/node_modules/x/index.d.ts": "" };
    files["/p/node_modules/mapper/package.json"] = '{"name":"mapper","version":"1.0.0","typescript":{"contentMapper":{"exec":["node","m.js"],"extensions":[".vue"]}}}';
    const tests = ["tsoptions", "outputpaths"].flatMap((name) => [...walk(path.join(TSC, "internal", name), (f) => f.endsWith("_test.go"))]);
    for (const file of tests) {
        const text = read(file);
        for (const [i, [, json]] of [...text.matchAll(/`(\s*[{[/][^`]*)`/g)].entries())
            result.push(...configScenarios(`${relative(file)} text ${i}`, { cwd: "/p", files, probes: probesOf(files) }, "/p/tsconfig.json", json.replaceAll("\r\n", "\n")));
        for (const [i, [, list]] of [...text.matchAll(/\[\]string\{((?:\s*"(?:[^"\\]|\\.)*",?)+\s*)\}/g)].entries()) {
            const args = [...list.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1].replace(/\\x00/g, "\\u0000")}"`));
            for (const kind of ["command", "build"]) result.push({ ...base, name: `${relative(file)} list ${i}`, kind, cwd: "/p", files, args });
        }
    }
    return result;
}

export function testdataScenarios() {
    const groups = { commandLineBaselines, configBaselines, commandBaselines, caseScenarios, unitTests };
    return Object.entries(groups).flatMap(([name, make]) => {
        const list = make();
        requireValue(list.length, `${name}: no scenarios`);
        console.log(`${name}: ${list.length} scenarios`);
        return list;
    });
}
