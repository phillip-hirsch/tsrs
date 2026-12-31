#!/usr/bin/env node
// Checks that module resolution in the Blood version (blood/) gives the same results and traces as the pinned Go compiler for every scenario that
// gen.mjs takes from the test suite and for the handcrafted ones. Then one thread and four at once resolve all requests of a scenario in another
// order with one set of caches, which has to give the same results. Needs `blood`, `go` and `ts-ref`; writes only to target/blood-oracle.
//
//   node tools/oracle/module/blood.mjs [FILE.jsonl ...]     only the scenarios in these files
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isMain, main, requireValue, ROOT, run, write } from "../../lib/cli.mjs";
import { buildBlood, buildGo } from "../blood.mjs";

const OUT = path.join(ROOT, "target/blood-oracle/module");
const parse = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));

/// Go names the message of a trace by its key, which ends in the number that Blood gives.
const byNumber = (trace) => trace.replace(/^[^|]*?(\d+)(?=\||$)/, "$1");

function comparable(output, traced) {
    const results = (output.results ?? []).map(({ traces, ...result }) => (traced ? { ...result, traces: traces.map(byNumber) } : result));
    return { results, automaticTypes: output.automaticTypes ?? [] };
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
            console.log(`go:    ${JSON.stringify(a.automaticTypes)}\nblood: ${JSON.stringify(b.automaticTypes)}`);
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

/// Compares all of the scenarios in each way.
export function compareScenarios(name, go, blood, text) {
    const file = path.join(OUT, `${name}.jsonl`);
    write(file, text);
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
    let different = compare(name, scenarios, expected, parse(run([blood, "resolve", file]).stdout), true);
    for (const threads of ["1", "4"]) {
        const found = parse(run([blood, "resolve", file, threads]).stdout);
        different += compare(`${name} with caches on ${threads} threads`, scenarios, expected, found, false);
    }
    return different;
}

if (isMain(import.meta.url))
    main(() => {
        const go = buildGo("module", ["main.go"]);
        const blood = buildBlood("tsrs-blood-module", "module_oracle");
        const given = process.argv.slice(2).map((file) => [path.basename(file, ".jsonl"), fs.readFileSync(file, "utf8")]);
        const inputs = given.length ? given : [["testdata", run(["node", path.join(ROOT, "tools/oracle/module/gen.mjs")]).stdout]];
        const different = inputs.reduce((sum, [name, text]) => sum + compareScenarios(name, go, blood, text), 0);
        requireValue(different === 0, `${different} scenarios differ from Go; they are in ${OUT}`);
    });
