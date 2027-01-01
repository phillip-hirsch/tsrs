#!/usr/bin/env node
// Checks that module resolution in the Blood version (blood/) gives the same results and traces as the pinned Go compiler for every scenario that
// gen.mjs takes from the test suite, for the handcrafted ones, for random trees of packages (trees.mjs), and for trees on the real file system
// (disk.mjs). Then one thread and four at once resolve all requests of a scenario in another order with one set of caches, which has to give the
// same results. Needs `blood`, `go` and `ts-ref`; writes only to target/blood-oracle.
//
//   node tools/oracle/module/blood.mjs [--count 3000] [--disk 150] [--seed 1] [--files FILE.jsonl ...]     --files: only the scenarios in these
//   node tools/oracle/module/blood.mjs --project DIR [--names 20000]     what the sources under DIR import, with all their packages
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { args, isMain, main, requireValue, ROOT, run, write } from "../../lib/cli.mjs";
import { buildBlood, buildGo } from "../blood.mjs";
import { clear, diskScenarios, projectScenarios, snapshot } from "./disk.mjs";
import { randomScenarios } from "./trees.mjs";

const OUT = path.join(ROOT, "target/blood-oracle/module");
const DISK = path.join(OUT, "disk");
const parse = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));

/// Go names the message of a trace by its key, which ends in the number that Blood gives.
const byNumber = (trace) => trace.replace(/^[^|]*?(\d+)(?=\||$)/, "$1");

function comparable(output, traced) {
    const results = (output.results ?? []).map(({ traces, list = [], ...result }) => ({ ...result, list, ...(traced && { traces: traces.map(byNumber) }) }));
    // Which request comes first and names the directory depends on the threads.
    const packageJsons = (output.packageJsons ?? []).map((line) => (traced ? line : line.split("|").slice(0, 3).join("|")));
    return { results, automaticTypes: output.automaticTypesInOrder ?? [], packageJsons };
}

/// Prints the first differences and returns how many scenarios differ.
export function compare(name, scenarios, go, blood, traced) {
    requireValue(go.length === scenarios.length && blood.length === scenarios.length, `${name}: ${go.length} answers of Go and ${blood.length} of Blood for ${scenarios.length} scenarios`);
    const different = scenarios.map((_, i) => i).filter((i) => !isDeepStrictEqual(comparable(go[i], traced), comparable(blood[i], traced)));
    console.log(`${name}: ${scenarios.length - different.length}/${scenarios.length} identical`);
    for (const i of different.slice(0, 5)) {
        console.log(`=== ${scenarios[i].name}`);
        const [a, b] = [comparable(go[i], traced), comparable(blood[i], traced)];
        const at = a.results.findIndex((result, j) => !isDeepStrictEqual(result, b.results[j]));
        if (at < 0) {
            const key = isDeepStrictEqual(a.automaticTypes, b.automaticTypes) ? "packageJsons" : "automaticTypes";
            console.log(`${key}\n  go:    ${JSON.stringify(a[key].filter((line) => !b[key].includes(line)))}\n  blood: ${JSON.stringify(b[key].filter((line) => !a[key].includes(line)))}`);
            continue;
        }
        console.log(JSON.stringify(scenarios[i].requests[at]));
        for (const key of Object.keys(a.results[at])) {
            const [x, y] = [a.results[at][key], b.results[at]?.[key]];
            if (isDeepStrictEqual(x, y)) continue;
            const from = Array.isArray(x) && Array.isArray(y) ? x.findIndex((v, k) => v !== y[k]) : -1;
            if (from >= 0) console.log(`${key}[${from}]\n  go:    ${JSON.stringify(x.slice(from, from + 3))}\n  blood: ${JSON.stringify(y.slice(from, from + 3))}`);
            else console.log(`${key}\n  go:    ${JSON.stringify(x)}\n  blood: ${JSON.stringify(y)}`);
        }
    }
    return different.length;
}

/// Compares the scenarios in each way. `reset` runs before each program, for scenarios with files on the disk; what the programs leave there has to
/// be the same if `writes`. Requests that change files have an order, so these run without threads.
export function compareScenarios(name, go, blood, text, { reset = () => {}, writes = false, disk = writes } = {}) {
    const file = path.join(OUT, `${name}.jsonl`);
    write(file, text);
    reset();
    const answers = parse(run([go], { stdio: [fs.openSync(file), "pipe", "inherit"] }).stdout);
    // Go panics where a path isn't rooted, for example. Blood stops, too, but can't go on with the next scenario.
    const refused = answers.filter((answer) => answer.error);
    for (const { name, error } of refused.slice(0, 5)) console.log(`left out, since Go failed: ${name}: ${error}`);
    if (refused.length) console.log(`${name}: ${refused.length} left out`);
    const expected = answers.filter((answer) => !answer.error);
    const lines = text.split("\n").filter((line, i) => line && !answers[i].error);
    const scenarios = lines.map((line) => JSON.parse(line));
    requireValue(scenarios.length, `${name}: no scenarios`);
    write(file, lines.join("\n") + "\n");
    let left;
    if (disk) {
        if (refused.length) {
            reset();
            run([go], { stdio: [fs.openSync(file), "pipe", "inherit"] });
        }
        left = snapshot(DISK);
    }
    reset();
    let different = compare(name, scenarios, expected, parse(run([blood, "resolve", file]).stdout), true);
    if (disk) {
        const found = snapshot(DISK);
        const at = left.findIndex((line, i) => line !== found[i]);
        if (at >= 0 || left.length !== found.length) {
            console.log(`the files that are left differ\n  go:    ${left[at]}\n  blood: ${found[at]}`);
            different++;
        }
        return different;
    }
    if (writes) return different;
    for (const threads of ["1", "4"]) {
        reset();
        const found = parse(run([blood, "resolve", file, threads]).stdout);
        different += compare(`${name} with caches on ${threads} threads`, scenarios, expected, found, false);
    }
    return different;
}

if (isMain(import.meta.url))
    main(() => {
        const options = args("Compare module resolution in Blood with Go", { count: 3000, disk: 150, seed: 1, files: [], project: null, names: 20_000 });
        const [count, disk, seed] = [options.count, options.disk, options.seed].map(Number);
        const go = buildGo("module", ["main.go"]);
        const blood = buildBlood("tsrs-blood-module", "oracle.module");
        let different = 0;
        const check = (...input) => (different += compareScenarios(input[0], go, blood, ...input.slice(1)));
        if (options.files.length) for (const file of options.files) check(path.basename(file, ".jsonl"), fs.readFileSync(file, "utf8"));
        else if (options.project) check("project", projectScenarios(options.project, Number(options.names), seed));
        else {
            check("testdata", run(["node", path.join(ROOT, "tools/oracle/module/gen.mjs")]).stdout);
            if (count) {
                check("random", randomScenarios(seed, count));
                check("random with changes", randomScenarios(seed + 0.5, Math.ceil(count / 3), true), { writes: true, disk: false });
            }
            for (const writes of disk ? [false, true] : []) {
                const { text, reset } = diskScenarios(DISK, seed, disk, writes);
                check(writes ? "disk with changes" : "disk", text, { reset, writes });
                clear(DISK);
            }
        }
        requireValue(different === 0, `${different} scenarios differ from Go; they are in ${OUT}`);
    });
