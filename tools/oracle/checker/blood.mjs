#!/usr/bin/env node
// Checks that the checker of the Blood version (blood/) gives the same symbols and types as the pinned Go one. dump.go says what is asked about a
// program. Each program gets three fresh checkers, which are asked in different orders. The questions that need a function that Blood doesn't have yet
// are left out, and counted for each such function. The programs are the compiler and conformance tests, several of them put together, random ones,
// random modules that export each other, small programs whose types need each other before they are finished, and the library files. Needs `blood`, `go` and `ts-ref`; writes only to target/blood-oracle.
//
//   node tools/oracle/checker/blood.mjs [--group tests] [--every 1] [--count 1500] [--seed 1] [--files FILE.jsonl] [--build true] [--binary BLOOD]
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { args, isMain, main, mapLimit, read, requireValue, ROOT, runAsync, walk, write } from "../../lib/cli.mjs";
import { buildBlood } from "../blood.mjs";
import { testdataScenarios } from "../program/testdata.mjs";
import { buildGoChecker, functions } from "./overlay.mjs";
import { circleScenarios, mixedScenarios, moduleScenarios, randomScenarios } from "./random.mjs";

const OUT = path.join(ROOT, "target/blood-oracle/checker");
const PROCESSES = 4;
const PART = 64; // scenarios for one process
const LIBS = ["es5", "es2015", "es2022,dom,dom.iterable", "esnext,webworker", "esnext,dom", "es5,scripthost"];
const ORDERS = ["source", "backwards", "types"];
const parse = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
const lines = (list) => list.map((entry) => JSON.stringify(entry) + "\n").join("");

/// The functions that Blood doesn't have yet, by their names in Blood.
export function unported() {
    const result = new Map();
    for (const file of walk(path.join(ROOT, "blood/checker"), (f) => f.endsWith(".blood")))
        for (const [, name, goName] of read(file).matchAll(/^(?:pub|priv) fn ([\w.]+)(?:<.*?>)?\(.*unported\("(.+?)"\)/gm)) result.set(name, goName);
    return result;
}

/// Runs Go on a part of the scenarios. Its answers stay the same while only Blood changes, so they are kept.
async function answersOfGo(go, name, part, full) {
    const text = lines(part);
    const file = path.join(OUT, `${name}.jsonl`);
    write(file, text);
    const key = createHash("sha256").update(go.hash).update(text).digest("hex").slice(0, 32);
    const known = path.join(OUT, `go/${key}.jsonl`);
    if (!full && fs.existsSync(known)) return parse(read(known));
    const answers = [];
    for (let rest = part; rest.length; ) {
        write(file, lines(rest));
        const input = fs.openSync(file);
        const { code, stdout, stderr } = await runAsync([go.binary, "-orders", ORDERS.join(","), ...(full ? ["-full"] : [])], { check: false, stdio: [input, "pipe", "pipe"], timeout: 900, env: { ...process.env, GOMEMLIMIT: "1GiB", GOMAXPROCS: "2" } }).finally(() => fs.closeSync(input));
        answers.push(...parse(stdout));
        if (code === 0) break;
        // A few random programs make Go call itself without an end, or take too much memory. A new process goes on after such a program.
        requireValue(/stack overflow|stopped at 2 GB/.test(stderr), `${name}: Go ended with ${code}: ${stderr.slice(0, 2000)}`);
        const last = answers.at(-1)?.name;
        const crashed = rest.findIndex((scenario) => scenario.name === last) + 1;
        answers.push({ name: rest[crashed].name, error: stderr.match(/stack overflow|stopped at 2 GB/)[0] });
        rest = rest.slice(crashed + 1);
    }
    write(file, text);
    if (!full) write(known, lines(answers));
    return answers;
}

/// Runs Blood with the questions that Go answers. Where it stops, that run gets no answer, and a new process goes on after it.
async function answersOfBlood(blood, name, runs, full) {
    const answers = [];
    while (answers.length < runs.length) {
        const rest = [];
        for (const { scenario, order, skip } of runs.slice(answers.length)) {
            if (rest.at(-1)?.scenario !== scenario) rest.push({ scenario, runs: [] });
            rest.at(-1).runs.push({ order, skip });
        }
        const file = path.join(OUT, `${name}.blood.jsonl`);
        write(file, lines(rest.map((entry) => ({ ...entry.scenario, runs: entry.runs }))));
        const { code, stdout, stderr } = await runAsync([blood, file, ...(full ? ["full"] : [])], { check: false, timeout: 600 });
        const printed = stdout.split("\n");
        if (code !== 0) printed.pop(); // it may be cut
        answers.push(...parse(printed.join("\n")));
        if (answers.length < runs.length) answers.push({ stopped: reason(stderr, code), stderr });
    }
    return answers;
}

/// Why Blood stopped: the function that is missing, or the message.
function reason(stderr, code) {
    const caller = stderr.match(/blood blame: caller \w+:checker\.([\w.]+)/)?.[1];
    return caller ? `needs ${caller}` : stderr.trim().split("\n").slice(0, 3).join(" ").slice(0, 300) || `exit ${code}`;
}

/// Compares the answers about `scenarios`, and returns how many runs differ.
async function compare(go, blood, name, scenarios, shown) {
    const parts = Array.from({ length: Math.ceil(scenarios.length / PART) }, (_, i) => scenarios.slice(i * PART, (i + 1) * PART));
    const totals = { runs: 0, questions: 0, left: new Map(), refused: new Map(), silent: new Map(), stopped: new Map() };
    const count = (map, key, n = 1) => map.set(key, (map.get(key) ?? 0) + n);
    const different = [];
    await mapLimit(parts, PROCESSES, async (part, i) => {
        const answers = await answersOfGo(go, `${name}-${i}`, part, false);
        const runs = [];
        let at = 0;
        for (const scenario of part) {
            // Where Go itself stops, there is one answer, with an error.
            const mine = answers[at].error && !answers[at].order ? [answers[at]] : answers.slice(at, at + ORDERS.length);
            at += mine.length;
            requireValue(mine.length && mine.every((answer) => answer.name === scenario.name), `${name}: the answers of Go don't fit ${scenario.name}`);
            for (const answer of mine) {
                if (answer.error) count(totals.refused, answer.error.slice(0, 100));
                else runs.push({ scenario, ...answer });
            }
        }
        const found = await answersOfBlood(blood, `${name}-${i}`, runs, false);
        for (const [j, run] of runs.entries()) {
            totals.questions += run.count;
            for (const [key, n] of Object.entries(run.stops)) count(totals.left, key, n);
            // If a new checker needs a missing function, nothing else can be asked.
            if (run.count === run.skip.length && found[j].hash === run.hash) {
                count(totals.silent, Object.keys(run.stops).join(" and "));
                continue;
            }
            totals.runs++;
            if (found[j].hash === run.hash) continue;
            if (found[j].stopped) count(totals.stopped, found[j].stopped);
            different.push({ run, stopped: found[j].stopped });
        }
    });
    const list = (map) => [...map].sort((a, b) => b[1] - a[1]).map(([key, n]) => `${key} ${n}`);
    const left = [...totals.left.values()].reduce((a, b) => a + b, 0);
    console.log(`${name}: ${totals.runs - different.length}/${totals.runs} identical, ${totals.questions} questions, ${left} left out (${((left / (totals.questions || 1)) * 100).toFixed(2)}%)`);
    if (left) console.log(`  left out, since Blood doesn't have: ${list(totals.left).join(", ")}`);
    for (const line of list(totals.silent)) console.log(`  runs without any answer, since a new checker needs ${line}`);
    for (const line of list(totals.refused)) console.log(`  Go stops: ${line}`);
    for (const line of list(totals.stopped).slice(0, 40)) console.log(`  Blood stops: ${line}`);
    // Only programs that no Go checker can answer may go without an answer.
    const unanswered = [...totals.refused].reduce((sum, [key, n]) => (/^(panic: |too many rounds)/.test(key) ? sum + n : sum), 0);
    if (!different.length) return unanswered;
    write(path.join(OUT, `${name}.different.jsonl`), lines([...new Set(different.map(({ run }) => run.scenario))]));
    for (const { run } of different.filter((d) => !d.stopped).slice(0, shown)) await show(go, blood, name, run);
    for (const { run } of different.filter((d) => d.stopped).slice(0, shown)) await show(go, blood, name, run);
    return different.length + unanswered;
}

/// Prints the first line that differs.
async function show(go, blood, name, run) {
    const before = (await answersOfGo(go, `${name}-shown`, [run.scenario], true)).find((answer) => answer.order === run.order);
    const [after] = await answersOfBlood(blood, `${name}-shown`, [run], true);
    console.log(`=== ${run.scenario.name}, ${run.order}`);
    if (after.stopped) return console.log(after.stderr.trim().split("\n").slice(0, 14).join("\n"));
    const at = before.lines.findIndex((line, i) => line !== after.lines[i]);
    console.log(`  line ${at}\n  go:    ${before.lines[at]}\n  blood: ${after.lines[at]}`);
}

if (isMain(import.meta.url))
    main(async () => {
        const options = args("Compare the checker of Blood with Go", { group: [], every: 1, from: 0, count: 1500, seed: 1, files: [], shown: 5, build: "true", binary: "" });
        const missing = unported();
        const known = new Set(functions().map((f) => f.name));
        const stops = new Set([...missing.values()].filter((name) => known.has(name)));
        requireValue(stops.size === new Set(missing.values()).size || options.build !== "true", `no such functions in Go: ${[...missing.values()].filter((name) => !known.has(name)).join(", ")}`);
        const go = { binary: path.join(OUT, "tsrs-oracle-checker") };
        if (options.build === "true") buildGoChecker(go.binary, { stops });
        go.hash = createHash("sha256").update(fs.readFileSync(go.binary)).digest("hex");
        const blood = options.build === "true" ? buildBlood("tsrs-blood-checker", "oracle.checker") : options.binary || path.join(ROOT, "target/blood-oracle/bin/tsrs-blood-checker");
        console.log(`${stops.size} functions are missing in Blood`);
        const groups = {};
        for (const file of options.files) groups[path.basename(file, ".jsonl")] = parse(read(file));
        if (!options.files.length) {
            const some = (list, every) => list.filter((_, i) => i % every === +options.from % every);
            const tests = testdataScenarios().caseScenarios.map((scenario) => ({ ...scenario, smallLibs: false }));
            groups.tests = some(tests, +options.every);
            groups.mixed = mixedScenarios(tests, +options.seed, +options.count);
            groups.random = randomScenarios(+options.seed, +options.count);
            groups.modules = moduleScenarios(+options.seed, Math.ceil(+options.count / 4));
            groups.circles = circleScenarios(+options.seed, Math.ceil(+options.count / 2)); // Go needs many rounds for them
            groups.libs = LIBS.map((lib) => ({ name: `library ${lib}`, cwd: "/.src", caseSensitive: true, smallLibs: false, libs: true, files: { "/.src/a.ts": "" }, args: ["--lib", lib, "--strict", "true", "/.src/a.ts"] }));
        }
        const unknown = options.group.filter((name) => !Object.hasOwn(groups, name));
        requireValue(!unknown.length, `no such groups: ${unknown.join(", ")}; there are ${Object.keys(groups).join(", ")}`);
        let different = 0;
        for (const [name, scenarios] of Object.entries(groups)) if (!options.group.length || options.group.includes(name)) different += await compare(go, blood, name, scenarios, +options.shown);
        requireValue(different === 0, `${different} runs differ from Go, or Go has no answer; the scenarios are in ${OUT}`);
    });
