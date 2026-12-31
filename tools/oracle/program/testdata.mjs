// Scenarios for tools/oracle/program/main.go from the pinned test suite: the programs that the baselines of `tsc` build, and all compiler and
// conformance tests.
import path from "node:path";
import { read, requireValue, walk } from "../../lib/cli.mjs";
import { BASELINES, filesIn, possible, relative, TSC } from "../tsoptions/testdata.mjs";

const isConfig = (file) => /config[^/]*\.json$/.test(file);

/// The first state of each test of `tsc`: a program for each command line, and one for each config.
function commandBaselines() {
    const result = [];
    for (const suite of ["tsc", "tsbuild", "tscWatch", "tsbuildWatch"])
        for (const file of walk(path.join(BASELINES, suite), (f) => f.endsWith(".js"))) {
            const text = read(file);
            const start = text.match(/^currentDirectory::(.*)\nuseCaseSensitiveFileNames::(true|false)\nInput::\n/);
            if (!start) continue;
            const rest = text.slice(start[0].length);
            const files = possible(filesIn(rest, "tsc "));
            const given = { name: relative(file), cwd: start[1], caseSensitive: start[2] === "true", smallLibs: true, files, args: [] };
            for (const line of new Set(rest.match(/^tsc .*$/gm))) {
                const args = line.split(" ").slice(1);
                if (/^--?b(uild)?$/i.test(args[0])) continue;
                const at = args.findIndex((arg) => /^--?p(roject)?$/i.test(arg));
                let config;
                if (at >= 0) {
                    config = path.posix.resolve(given.cwd, args[at + 1] ?? ".");
                    if (!config.endsWith(".json")) config += "/tsconfig.json";
                    args.splice(at, 2);
                } else if (!args.some((arg) => /\.(ts|tsx|js|jsx|mts|cts)$/.test(arg))) config = `${given.cwd}/tsconfig.json`;
                result.push({ ...given, name: `${given.name} ${line}`, args, config: files[config] === undefined ? "" : config });
            }
            for (const config of Object.keys(files).filter((f) => isConfig(f) && typeof files[f] === "string")) {
                result.push({ ...given, name: `${given.name} ${config}`, config });
                if (/"references"/.test(files[config])) result.push({ ...given, name: `${given.name} ${config} with sources`, config, useSource: true });
            }
        }
    return result;
}

// What the test harness itself reads, or what no command line can say.
const HARNESS = new Set(
    ["filename", "symlink", "link", "currentdirectory", "usecasesensitivefilenames", "noimplicitreferences", "libfiles", "baselinefile", "noerrortruncation"].concat(
        ["suppressoutputpathcheck", "notypesandsymbols", "fullemitpaths", "reportdiagnostics", "capturesuggestions", "typescriptversion", "allownontsextensions"],
    ),
);

/// Every value of an option that a test runs with, at most `limit` combinations.
function variants(options, limit) {
    let result = [[]];
    for (const [name, value] of Object.entries(options)) {
        if (HARNESS.has(name)) continue;
        const isList = ["lib", "types", "typeroots", "rootdirs", "paths", "modulesuffixes", "customconditions", "plugins"].includes(name);
        let values = isList ? [value] : value.split(",").map((v) => v.trim()).filter((v) => v && !v.startsWith("-"));
        if (values.includes("*")) values = name === "module" ? ["commonjs", "esnext", "nodenext", "preserve"] : name === "moduleresolution" ? ["bundler", "node16"] : ["es5", "esnext"];
        if (result.length * values.length > limit) values = values.slice(0, 1);
        result = values.flatMap((v) => result.map((args) => [...args, `--${name}`, v]));
    }
    return result;
}

function caseScenarios() {
    const result = [];
    for (const file of walk(path.join(TSC, "testdata/tests/cases"), (f) => /\.tsx?$/.test(f) && !f.includes("/transpile/"))) {
        const text = read(file);
        const files = {};
        const units = [];
        const options = {};
        let current, currentLines;
        const absolute = (name) => path.posix.resolve(options.currentdirectory ? path.posix.resolve("/.src", options.currentdirectory) : "/.src", name.trim().replaceAll("\\", "/"));
        const finish = () => {
            if (current === undefined) return;
            files[current] = currentLines.join("\n");
            if (!units.includes(current)) units.push(current);
        };
        const links = {};
        currentLines = [];
        for (const line of text.split(/\r?\n/)) {
            const link = line.match(/^\/\/\s*@link\s*:\s*(\S+)\s*->\s*(\S+)/i);
            const option = line.match(/^\/\/\s*@(\w+)\s*:\s*([^\r\n]*)/);
            if (link) links[link[2]] = link[1];
            else if (!option) {
                if (currentLines.length || line) currentLines.push(line);
            } else {
                const [name, value] = [option[1].toLowerCase(), option[2].trim()];
                if (name === "filename") {
                    finish();
                    [current, currentLines] = [absolute(value), []];
                } else if (name === "symlink" && current) for (const to of value.split(",")) links[to.trim()] = current;
                else options[name] = value.replace(/;$/, "");
            }
        }
        current ??= absolute(path.basename(file));
        finish();
        for (const [link, target] of Object.entries(links)) if (link) files[absolute(link)] = { symlink: absolute(target) };
        const kept = possible(files);
        const given = { cwd: absolute("."), caseSensitive: options.usecasesensitivefilenames !== "false", smallLibs: true, files: kept };
        const config = units.find((f) => /\/[tj]sconfig\.json$/.test(f));
        const last = units.at(-1);
        const onlyLast = options.noimplicitreferences || /require\(|reference\spath/.test(files[last]);
        const roots = (onlyLast ? [last] : units).filter((f) => !isConfig(f) && !f.endsWith("/package.json") && !/\/node_modules\//.test(f));
        for (const args of variants(options, 6)) {
            const name = `${relative(file)} ${args.join(" ")}`;
            if (config) result.push({ ...given, name, args, config });
            else result.push({ ...given, name, args: [...args, ...roots] });
        }
    }
    return result;
}

export function testdataScenarios() {
    const groups = { commandBaselines, caseScenarios };
    return Object.fromEntries(
        Object.entries(groups).map(([name, make]) => {
            const list = make();
            requireValue(list.length, `${name}: no scenarios`);
            return [name, list];
        }),
    );
}
