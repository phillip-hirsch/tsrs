#!/usr/bin/env node
// Checks that the Blood version (blood/) loads programs as the pinned Go compiler does: the same files in the same order, for the same reasons, with
// the same modules, references and errors. The scenarios are from the test suite (testdata.mjs), random (random.mjs), for rare states (special.mjs), or
// have content mappers that run (mappers.mjs). Blood loads each with one thread and with four, several times. Needs `blood`, `go` and `ts-ref`;
// writes only to target/blood-oracle.
//
//   node tools/oracle/program/blood.mjs [--count 3000] [--seed 1] [--rounds 2] [--files FILE.jsonl ...]     --files: only the scenarios in these
//   node tools/oracle/program/blood.mjs --project CONFIG ...                                                real projects, by their tsconfig.json
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { args, isMain, main, mapLimit, requireValue, ROOT, runAsync, walk, write } from "../../lib/cli.mjs";
import { buildBlood, buildGo } from "../blood.mjs";
import { mapperScenarios } from "./mappers.mjs";
import { diskScenarios, randomScenarios } from "./random.mjs";
import { specialScenarios } from "./special.mjs";
import { testdataScenarios } from "./testdata.mjs";

const OUT = path.join(ROOT, "target/blood-oracle/program");
const LIBS = path.join(OUT, "libs.json");
const LIBS_ON_DISK = path.join(OUT, "libs");
const PROCESSES = 4;
const parse = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
const save = (file, scenarios) => write(file, scenarios.map((scenario) => JSON.stringify(scenario) + "\n").join(""));

/// Library files that refer to each other as the real ones do, but are quick to parse.
function writeSmallLibs() {
    const folder = path.join(ROOT, "ts-ref/tsc/internal/bundled/libs");
    const libs = {};
    for (const file of walk(folder, (f) => f.endsWith(".d.ts"))) {
        const references = fs.readFileSync(file, "utf8").match(/^\/\/\/ <reference .*$/gm) ?? [];
        libs[path.basename(file)] = [...references, `interface ${path.basename(file).replace(/\W/g, "_")} {}`, ""].join("\n");
        write(path.join(LIBS_ON_DISK, path.basename(file)), libs[path.basename(file)]);
    }
    requireValue(Object.keys(libs).length > 100, "no library files");
    write(LIBS, JSON.stringify(libs));
}

/// Runs Go on `scenarios`. Go is the slow side, and its answers stay the same while only Blood changes, so they are kept.
async function answersOfGo(go, name, scenarios, full) {
    const file = path.join(OUT, `${name}.jsonl`);
    save(file, scenarios);
    const key = createHash("sha256");
    for (const input of [go, LIBS, file]) key.update(fs.readFileSync(input));
    const known = path.join(OUT, `go/${name}-${key.digest("hex").slice(0, 32)}.jsonl`);
    const keeps = !full && scenarios.every((scenario) => !scenario.disk);
    if (keeps && fs.existsSync(known)) return parse(fs.readFileSync(known, "utf8"));
    const { stdout } = await runAsync([go, "-libs", LIBS, ...(full ? ["-full"] : [])], { stdio: [fs.openSync(file), "pipe", "inherit"], timeout: 300, env: { ...process.env, GOMEMLIMIT: "2GiB" } });
    const answers = parse(stdout);
    requireValue(answers.length === scenarios.length, `${name}: ${answers.length} answers of Go for ${scenarios.length} scenarios`);
    if (keeps) write(known, stdout);
    return answers;
}

/// Go walks some maps in a random order, so it doesn't always give the same answer. Returns all that it gives in 100 runs, for each scenario.
async function allAnswersOfGo(go, name, scenarios) {
    const repeated = scenarios.flatMap((scenario) => Array(100).fill(scenario));
    const answers = await answersOfGo(go, `${name}-repeated`, repeated, false);
    return scenarios.map((_, i) => new Set(answers.slice(i * 100, (i + 1) * 100).map((answer) => answer.hash)));
}

/// Runs Blood on `scenarios`. Where it stops, that scenario gets no answer, and a new process goes on after it.
async function answersOfBlood(blood, name, scenarios, threads, full) {
    const answers = [];
    let stops = 0;
    while (answers.length < scenarios.length) {
        const file = path.join(OUT, `${name}.blood.jsonl`);
        save(file, scenarios.slice(answers.length));
        const { code, stdout, stderr } = await runAsync([blood, file, LIBS, String(threads), ...(full ? ["full"] : [])], { check: false, timeout: 300 });
        const lines = stdout.split("\n");
        if (code !== 0) lines.pop(); // it may be cut
        answers.push(...parse(lines.join("\n")));
        if (answers.length === scenarios.length) break;
        requireValue(stops++ < 20, `${name}: Blood stops too often, the last time with ${code} at ${scenarios[answers.length].name}\n${stderr}`);
        answers.push({ hash: "stopped", lines: [`stopped with ${code}: ${stderr.trim().split("\n").slice(0, 12).join("\n    ")}`] });
    }
    return answers;
}

/// Cuts the list into one part for each process.
async function inParts(list, run) {
    const size = Math.ceil(list.length / PROCESSES);
    const parts = Array.from({ length: PROCESSES }, (_, i) => list.slice(i * size, (i + 1) * size)).filter((part) => part.length);
    return (await mapLimit(parts, PROCESSES, run)).flat();
}

/// Compares the hashes, and prints the first line that differs in a few of the scenarios. Returns how many differ.
async function compare(name, go, blood, scenarios, rounds) {
    const answers = await inParts(scenarios, (part, i) => answersOfGo(go, `${name}-${i}`, part, false));
    const refused = new Map();
    for (const { error } of answers) if (error) refused.set(error.slice(0, 100), (refused.get(error.slice(0, 100)) ?? 0) + 1);
    for (const [error, count] of refused) console.log(`${name}: ${count} left out, since Go stops: ${error}`);
    const kept = scenarios.filter((_, i) => !answers[i].error);
    const hashes = answers.filter((answer) => !answer.error).map((answer) => answer.hash);
    requireValue(kept.length > scenarios.length * 0.9, `${name}: Go refused too many scenarios`);
    let total = 0;
    for (const threads of [1, ...Array(rounds).fill(4)]) {
        // Four threads each, so one process at a time.
        const run = (part, i) => answersOfBlood(blood, `${name}-${threads}-${i}`, part, threads, false);
        const found = threads === 1 ? await inParts(kept, run) : await run(kept, 0);
        let different = kept.map((_, i) => i).filter((i) => found[i].hash !== hashes[i]);
        let unstable = 0;
        if (different.length > 0 && different.length < 50) {
            const all = await allAnswersOfGo(go, name, different.map((i) => kept[i]));
            const left = different.filter((i, j) => !all[j].has(found[i].hash));
            unstable = different.length - left.length;
            different = left;
        }
        console.log(`${name}, threads ${threads}: ${kept.length - different.length}/${kept.length} identical${unstable ? `, ${unstable} of them to one of the answers that Go gives in turn` : ""}`);
        total += different.length;
        if (!different.length) continue;
        save(path.join(OUT, `${name}.different.jsonl`), different.map((i) => kept[i]));
        const shown = different.slice(0, SHOWN).map((i) => kept[i]);
        const [a, b] = [await answersOfGo(go, `${name}-shown`, shown, true), await answersOfBlood(blood, `${name}-shown`, shown, threads, true)];
        for (const [i, scenario] of shown.entries()) {
            const at = a[i].lines.findIndex((line, j) => line !== b[i].lines[j]);
            const line = at < 0 ? a[i].lines.length : at;
            console.log(`=== ${scenario.name}, line ${line}${at < 0 && a[i].lines.length === b[i].lines.length ? ": the same when alone" : ""}\n  go:    ${a[i].lines[line]}\n  blood: ${b[i].lines[line]}`);
        }
    }
    return total;
}

/// The scenario with two edits: one file gets a declaration, which leaves the rest of the program as it is, and another loses its first import.
function edited(scenario) {
    const sources = Object.keys(scenario.files).filter((file) => /\.[mc]?[jt]sx?$/.test(file) && typeof scenario.files[file] === "string" && !file.includes("/node_modules/"));
    if (!sources.length) return scenario;
    const [first, last] = [sources[0], sources.at(-1)];
    const text = `${scenario.files[last]}\ninterface Added { a: string }\n`;
    const before = first === last ? text : scenario.files[first];
    return { ...scenario, edits: [{ path: last, text }, { path: first, text: before.replace(/^.*\b(import|require)\b.*$/m, "") }] };
}

let SHOWN = 5;

if (isMain(import.meta.url))
    main(async () => {
        const options = args("Compare how Blood and Go load programs", { count: 3000, seed: 1, rounds: 2, shown: 5, files: [], project: [], group: [] });
        SHOWN = Number(options.shown);
        writeSmallLibs();
        const go = buildGo("program", ["main.go", "mapper.go", "../contentmapper/spawn.go"]);
        const blood = buildBlood("tsrs-blood-program", "oracle.program");
        let different = 0;
        const check = async (name, scenarios) => (different += await compare(name, go, blood, scenarios, Number(options.rounds)));
        if (options.files.length) for (const file of options.files) await check(path.basename(file, ".jsonl"), parse(fs.readFileSync(file, "utf8")));
        else if (options.project.length) await check("projects", options.project.map((config) => ({ name: config, cwd: path.dirname(fs.realpathSync(config)), caseSensitive: false, disk: true, files: {}, args: [], config: fs.realpathSync(config) })));
        else {
            const groups = options.group.length && options.group.every((name) => /random|mappers|special/i.test(name)) ? {} : testdataScenarios();
            const all = Object.values(groups).flat();
            groups.withRealLibs = all.filter((_, i) => i % 40 === 0).map((scenario) => ({ ...scenario, smallLibs: false }));
            groups.edited = all.filter((_, i) => i % 12 === 0).map(edited);
            groups.special = specialScenarios();
            groups.random = randomScenarios(Number(options.seed), Number(options.count));
            // A disk can have what the file system in memory of Go's tests can't: links in circles.
            if (!options.group.length || options.group.includes("randomOnDisk")) groups.randomOnDisk = diskScenarios(path.join(OUT, "disk"), LIBS_ON_DISK, Number(options.seed) + 0.5, Math.ceil(Number(options.count) / 8));
            Object.assign(groups, mapperScenarios(go, Number(options.seed), Math.ceil(Number(options.count) / 8)));
            for (const [name, scenarios] of Object.entries(groups)) if (!options.group.length || options.group.includes(name)) await check(name, scenarios);
        }
        requireValue(different === 0, `${different} scenarios differ from Go; they are in ${OUT}`);
    });
