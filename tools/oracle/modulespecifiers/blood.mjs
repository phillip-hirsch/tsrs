#!/usr/bin/env node
// Checks that the Blood version (blood/) names modules as the pinned Go compiler does: for the handcrafted projects of scenarios.jsonl, for random
// ones (random.mjs), and for random patterns that exclude names. Needs `blood`, `go` and `ts-ref`; writes only to target/blood-oracle.
//
//   node tools/oracle/modulespecifiers/blood.mjs [--count 6000] [--seed 1] [--files FILE.jsonl ...]     --files: only the scenarios in these
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { args, isMain, main, mapLimit, requireValue, ROOT, runAsync, write } from "../../lib/cli.mjs";
import { buildBlood, buildGo } from "../blood.mjs";
import { patternScenario, randomScenarios } from "./random.mjs";

const OUT = path.join(ROOT, "target/blood-oracle/modulespecifiers");
const PROCESSES = 4;
const KINDS = ["Unknown", "NodeModules", "Paths", "Redirect", "Relative", "Ambient"];
const parse = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
const save = (file, scenarios) => write(file, scenarios.map((scenario) => JSON.stringify(scenario) + "\n").join(""));

/// The scenarios without what Go can't answer (it panics), its answers to the rest, and how many requests are left out.
async function askGo(go, file, scenarios) {
    save(file, scenarios);
    const { stdout } = await runAsync([go], { stdio: [fs.openSync(file), "pipe", "inherit"], timeout: 300 });
    const answers = parse(stdout);
    requireValue(answers.length === scenarios.length, `${file}: ${answers.length} answers of Go for ${scenarios.length} scenarios`);
    const refused = [];
    const kept = scenarios.flatMap((scenario, i) => {
        const { error, results, symlinks } = answers[i];
        if (error) refused.push(...scenario.requests.map(() => error));
        if (error) return [];
        const fine = scenario.requests.map((_, j) => j).filter((j) => !results[j]?.error?.startsWith("panic"));
        for (const result of results) if (result.error?.startsWith("panic")) refused.push(result.error);
        const expected = { symlinks, results: results.length ? fine.map((j) => ({ specifiers: results[j].specifiers, kind: KINDS[results[j].kind], error: results[j].error ?? "" })) : [] };
        return [{ scenario: { ...scenario, requests: fine.map((j) => scenario.requests[j]) }, expected }];
    });
    return { kept, refused };
}

/// Go walks the resolutions in the order of a map, and the first link to a directory names it. So it doesn't always give the same answer. Returns the
/// projects where Blood gives none of the answers that Go gives in 200 runs.
async function withoutUnstable(go, file, pairs) {
    // Without links the answer is the same each time, and the project with the patterns is long.
    const fixed = pairs.filter(({ scenario }) => !Object.keys(scenario.symlinks ?? {}).length);
    if (fixed.length) return [...fixed, ...pairs.filter((pair) => !fixed.includes(pair))];
    for (let at = 0; at < pairs.length; at += 100) {
        const some = pairs.slice(at, at + 100);
        const { kept } = await askGo(go, file, some.flatMap(({ scenario }) => Array(200).fill(scenario)));
        const left = some.filter(({ found }, i) => !kept.slice(i * 200, (i + 1) * 200).some(({ expected }) => isDeepStrictEqual(expected, found)));
        if (left.length) return [...left, ...pairs.slice(at + 100)]; // real differences, so asking for the rest isn't worth the time
    }
    return [];
}

/// Runs Blood. Where it stops, that scenario gets no answer, and a new process goes on after it.
async function askBlood(blood, file, scenarios) {
    const answers = [];
    let stops = 0;
    while (answers.length < scenarios.length) {
        save(file, scenarios.slice(answers.length));
        const { code, stdout, stderr } = await runAsync([blood, file], { check: false, timeout: 300 });
        const lines = stdout.split("\n");
        if (code !== 0) lines.pop(); // it may be cut
        answers.push(...parse(lines.join("\n")));
        if (answers.length === scenarios.length) break;
        requireValue(stops++ < 20, `Blood stops too often, the last time with ${code} at ${scenarios[answers.length].name}\n${stderr}`);
        answers.push({ symlinks: [`stopped with ${code}: ${stderr.trim().split("\n").slice(0, 12).join("\n    ")}`], results: [] });
    }
    return answers.map(({ symlinks, results }) => ({ symlinks, results: results.map(({ specifiers, kind, error }) => ({ specifiers, kind, error })) }));
}

/// Prints the first differences and returns how many there are, at least one for each pair.
function report(pairs, shown) {
    let [different, printed] = [0, 0];
    for (const { scenario, expected, found } of pairs) {
        let here = 0;
        // The first two of a project are enough to see what is wrong.
        const print = (...lines) => void (different++, ++here < 3 && printed++ < shown && console.log(lines.join("\n")));
        const [links, foundLinks] = [expected.symlinks, found.symlinks].map((list) => JSON.stringify(list));
        if (links !== foundLinks) print(`=== ${scenario.name}: links`, `  go:    ${links}`, `  blood: ${foundLinks}`);
        for (const [j, result] of expected.results.entries()) {
            const [a, b] = [JSON.stringify(result), JSON.stringify(found.results[j])];
            if (a !== b && scenario.requests[j].op === "excluded") {
                const at = result.specifiers.findIndex((text, k) => text !== found.results[j]?.specifiers[k]);
                print(`=== ${JSON.stringify(scenario.requests[j].exclude[at])} on ${JSON.stringify(scenario.requests[j].to)}: go ${result.specifiers[at]}`);
            } else if (a !== b) print(`=== ${scenario.name}: ${JSON.stringify(scenario.requests[j])}`, `  go:    ${a}`, `  blood: ${b}`);
        }
        if (!here) print(`=== ${scenario.name}: ${expected.results.length} answers of Go, ${found.results.length} of Blood`);
    }
    return different;
}

if (isMain(import.meta.url))
    main(async () => {
        const options = args("Compare how Blood and Go name modules", { count: 6000, seed: 1, patterns: 3000, shown: 10, files: [] });
        const [count, seed, patterns] = [options.count, options.seed, options.patterns].map(Number);
        const go = buildGo("modulespecifiers", ["main.go"]);
        const blood = buildBlood("tsrs-blood-modulespecifiers", "oracle.modulespecifiers");
        const groups = options.files.length
            ? Object.fromEntries(options.files.map((file) => [path.basename(file, ".jsonl"), parse(fs.readFileSync(file, "utf8"))]))
            : { handcrafted: parse(fs.readFileSync(path.join(ROOT, "tools/oracle/modulespecifiers/scenarios.jsonl"), "utf8")), random: randomScenarios(seed, count), patterns: [patternScenario(seed, patterns)] };
        let different = 0;
        for (const [name, scenarios] of Object.entries(groups)) {
            const size = Math.ceil(scenarios.length / PROCESSES);
            const parts = Array.from({ length: PROCESSES }, (_, i) => scenarios.slice(i * size, (i + 1) * size)).filter((part) => part.length);
            const asked = await mapLimit(parts, PROCESSES, async (part, i) => {
                const { kept, refused } = await askGo(go, path.join(OUT, `${name}-${i}.jsonl`), part);
                return { kept, refused, found: await askBlood(blood, path.join(OUT, `${name}-${i}.blood.jsonl`), kept.map(({ scenario }) => scenario)) };
            });
            const [kept, found, refused] = ["kept", "found", "refused"].map((key) => asked.flatMap((part) => part[key]));
            const reasons = new Map();
            for (const reason of refused) reasons.set(reason.slice(0, 80), (reasons.get(reason.slice(0, 80)) ?? 0) + 1);
            for (const [reason, times] of reasons) console.log(`${name}: ${times} requests left out, since Go stops: ${reason}`);
            const requests = kept.reduce((sum, { expected }) => sum + expected.results.length, 0);
            requireValue(requests > refused.length * 9, `${name}: Go refused too many requests`);
            const kinds = {};
            for (const { expected } of kept) for (const { kind } of expected.results) kinds[kind] = (kinds[kind] ?? 0) + 1;
            const pairs = kept.map(({ scenario, expected }, i) => ({ scenario, expected, found: found[i] })).filter(({ expected, found }) => !isDeepStrictEqual(expected, found));
            const left = await withoutUnstable(go, path.join(OUT, `${name}-again.jsonl`), pairs);
            const wrong = report(left, Number(options.shown));
            different += wrong;
            console.log(`${name}: ${kept.length} projects, ${requests} requests, ${wrong} different, ${pairs.length - left.length} projects with one of the answers that Go gives in turn (${Object.entries(kinds).map(([kind, n]) => `${kind} ${n}`).join(", ")})`);
        }
        requireValue(different === 0, `${different} answers differ from Go; the projects are in ${OUT}`);
    });
