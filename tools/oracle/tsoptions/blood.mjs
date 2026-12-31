#!/usr/bin/env node
// Checks that the Blood version (blood/) reads tsconfig.json files and command lines as the pinned Go compiler does: for everything in the test
// suite and in Go's own unit tests (testdata.mjs), and for random ones that are often wrong (random.mjs). Then one thread and four at once read all
// configs again, twice and in another order, with one cache for the configs that others extend. That has to give what Go gives without a cache.
// Needs `blood`, `go` and `ts-ref`; writes only to target/blood-oracle.
//
//   node tools/oracle/tsoptions/blood.mjs [--count 3000] [--seed 1] [--files FILE.jsonl ...]     --files: only the scenarios in these
//   node tools/oracle/tsoptions/blood.mjs --project DIR                                         every tsconfig*.json under DIR
import fs from "node:fs";
import path from "node:path";
import { args, isMain, main, requireValue, ROOT, run, walk, write } from "../../lib/cli.mjs";
import { buildBlood, buildGo } from "../blood.mjs";
import { randomGroups } from "./random.mjs";
import { testdataScenarios } from "./testdata.mjs";

const OUT = path.join(ROOT, "target/blood-oracle/tsoptions");
const parse = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
// Neither program should need more than a few hundred MB. A limit on Go's heap makes a mistake slow instead of dangerous.
const env = { ...process.env, GOMEMLIMIT: "2GiB" };

/// Prints the first differences and returns how many scenarios differ.
function compare(name, scenarios, go, blood) {
    requireValue(blood.length === scenarios.length, `${name}: ${blood.length} answers of Blood for ${scenarios.length} scenarios; it stopped at ${scenarios[blood.length]?.name}`);
    const first = scenarios.map((_, i) => {
        const [a, b] = [go[i], blood[i].lines];
        const at = a.findIndex((line, j) => line !== b[j]);
        return at < 0 && a.length !== b.length ? a.length : at;
    });
    const different = first.map((at, i) => [at, i]).filter(([at]) => at >= 0);
    console.log(`${name}: ${scenarios.length - different.length}/${scenarios.length} identical`);
    for (const [at, i] of different.slice(0, 5)) console.log(`=== ${scenarios[i].name}, line ${at}\n  go:    ${go[i][at]}\n  blood: ${blood[i].lines[at]}`);
    return different.length;
}

function compareScenarios(name, go, blood, scenarios) {
    requireValue(scenarios.length, `${name}: no scenarios`);
    const file = path.join(OUT, `${name.replaceAll(" ", "-")}.jsonl`);
    const save = (list) => write(file, list.map((scenario) => JSON.stringify(scenario) + "\n").join(""));
    save(scenarios);
    const answers = parse(run([go], { stdio: [fs.openSync(file), "pipe", "inherit"], env }).stdout);
    requireValue(answers.length === scenarios.length, `${name}: ${answers.length} answers of Go for ${scenarios.length} scenarios`);
    // Go panics where a path isn't rooted, for example. Blood stops, too, but can't go on with the next scenario.
    const refused = new Map();
    for (const { error } of answers) if (error) refused.set(error.replace(/: .*/, ""), (refused.get(error.replace(/: .*/, "")) ?? 0) + 1);
    for (const [error, count] of refused) console.log(`${name}: ${count} left out, since Go stops: ${error}`);
    const kept = scenarios.filter((_, i) => !answers[i].error);
    const lines = answers.filter((answer) => !answer.error).map((answer) => answer.lines);
    requireValue(kept.length > scenarios.length * 0.9, `${name}: Go refused too many scenarios`);
    save(kept);
    let different = compare(name, kept, lines, parse(run([blood, file]).stdout));
    const configs = kept.map((scenario, i) => [scenario, lines[i].filter((line) => !/^(equal|later)/.test(line))]).filter(([scenario]) => scenario.kind === "config");
    if (!configs.length) return different;
    save(configs.map(([scenario]) => scenario));
    for (const threads of ["1", "4"]) different += compare(`${name} with a cache on ${threads} threads`, configs.map(([s]) => s), configs.map(([, l]) => l), parse(run([blood, file, threads]).stdout));
    save(kept);
    return different;
}

/// The configs of a real project, each of them alone, and all of them with one cache.
function projectScenarios(directory) {
    const root = fs.realpathSync(directory);
    const configs = [...walk(root, (file) => /(^|\/)[tj]sconfig[^/]*\.json$/.test(file) && !file.includes("/node_modules/"))].sort();
    const scenario = { cwd: root, caseSensitive: false, disk: true, files: {}, kind: "config" };
    const probes = configs.slice(0, 20).flatMap((config) => [path.dirname(config), path.join(path.dirname(config), "src/new.ts")]);
    return [...configs.map((config) => ({ ...scenario, name: path.relative(root, config), configs: [config], probes })), { ...scenario, name: "all configs", configs }];
}

if (isMain(import.meta.url))
    main(() => {
        const options = args("Compare how Blood and Go read configs and command lines", { count: 3000, seed: 1, files: [], project: null });
        const go = buildGo("tsoptions", ["main.go"]);
        const blood = buildBlood("tsrs-blood-tsoptions", "tsoptions_oracle");
        let different = 0;
        const check = (name, scenarios) => (different += compareScenarios(name, go, blood, scenarios));
        if (options.files.length) for (const file of options.files) check(path.basename(file, ".jsonl"), parse(fs.readFileSync(file, "utf8")));
        else if (options.project) check("project", projectScenarios(options.project));
        else {
            check("testdata", testdataScenarios());
            for (const [name, scenarios] of Object.entries(randomGroups(Number(options.seed), Number(options.count)))) check(name, scenarios);
        }
        requireValue(different === 0, `${different} scenarios differ from Go; they are in ${OUT}`);
    });
