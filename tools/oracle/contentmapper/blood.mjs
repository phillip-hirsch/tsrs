#!/usr/bin/env node
// Checks that the Blood version (blood/) talks to content mappers as the pinned Go compiler does. Both programs start the same real mappers
// (child.mjs, and Go's own test mappers) and get the same steps (scenarios.mjs); then both are asked about random span maps, answers, frames, messages,
// texts and identities (random.mjs). Blood runs the steps with one thread and with four that share a host, and says whether a child or a pipe is left.
// Where Go would hang or stop, only Blood runs, and has to give up in time.
// Needs `blood`, `go` and `ts-ref`; writes only to target/blood-oracle.
//
//   node tools/oracle/contentmapper/blood.mjs [--count 4000] [--seed 1] [--group NAME] [--name TEXT] [--shown 5]
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { args, isMain, main, read, requireValue, ROOT, write } from "../../lib/cli.mjs";
import { buildBlood, buildGo } from "../blood.mjs";
import { randomGroups, randomTransforms } from "./random.mjs";
import { hostGroups, ownScenarios, slowScenarios } from "./scenarios.mjs";

const OUT = path.join(ROOT, "target/blood-oracle/contentmapper");
const env = { ...process.env, GOMEMLIMIT: "2GiB", CONTENT_MAPPER_TEST: "\u00e9 $x\n" };
const parse = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));

/// The program of the spawner can't be imported, so main.go has a copy.
function checkSpawner() {
    const part = (file) => read(file).match(/\/\/ spawnProcess launches[\s\S]*?\) Close\(\) error \{[\s\S]*?\n\}\n/)?.[0];
    const copy = part(path.join(ROOT, "tools/oracle/contentmapper/spawn.go"));
    requireValue(copy && copy === part(path.join(ROOT, "ts-ref/tsc/cmd/tsc/sys.go")), "tools/oracle/contentmapper/spawn.go differs from cmd/tsc/sys.go: copy spawnProcess and childProcess again");
}

/// Files that are more or less programs, for the scenarios that start one.
function makeFiles() {
    const dir = path.join(OUT, "files");
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
    const file = (name, text, mode) => {
        fs.writeFileSync(path.join(dir, name), text);
        fs.chmodSync(path.join(dir, name), mode);
        return path.join(dir, name);
    };
    const start = `exec '${process.execPath}' '${path.join(ROOT, "tools/oracle/contentmapper/child.mjs")}' '{}'\n`;
    for (const name of ["good", "sub/good"]) file(name, `#!/bin/sh\n${start}`, 0o755);
    fs.rmSync(path.join(OUT, "link"), { force: true });
    fs.symlinkSync(dir, path.join(OUT, "link"));
    return { dir, link: path.join(OUT, "link"), plain: file("plain", `#!/bin/sh\n${start}`, 0o644), empty: file("empty", "", 0o755), garbage: file("garbage", Buffer.from([1, 2, 3, 0, 255, 10]), 0o755), script: file("script", start, 0o755), interpreter: file("interpreter", "#!/no/such/interpreter\n", 0o755) };
}

/// Writes the answers of the scenarios that have a table, and puts its name into the plan of the mapper.
function withTables(scenarios) {
    fs.mkdirSync(path.join(OUT, "tables"), { recursive: true });
    return scenarios.map(({ table, ...scenario }) => {
        if (!table) return scenario;
        const file = path.join(OUT, "tables", `${scenario.name.replaceAll(/[^a-z0-9]+/g, "-")}.txt`);
        write(file, table.join("\n"));
        const mappers = scenario.mappers.map(({ plan, exec, ...m }) => ({ ...m, exec: [...exec.slice(0, 2), JSON.stringify(plan).replace('"$TABLE"', () => JSON.stringify(file))] }));
        return { ...scenario, mappers };
    });
}

/// Runs a program and gives its answers. A program that doesn't end is stopped.
const answers = (argv, seconds = 150) =>
    new Promise((resolve, reject) => {
        const child = spawn(argv[0], argv.slice(1), { env, stdio: ["ignore", "pipe", "inherit"], timeout: seconds * 1000, killSignal: "SIGKILL" });
        const chunks = [];
        child.stdout.on("data", (chunk) => chunks.push(chunk));
        child.on("error", reject);
        child.on("close", (code, signal) => {
            const list = parse(Buffer.concat(chunks).toString());
            // What came before the end says which scenario it was.
            if (code !== 0) console.log(`${path.basename(argv[0])} ended with ${code ?? signal} after ${list.length} scenarios`);
            resolve(list);
        });
    });

/// Go chooses some words at random: json/v2 does so for "cannot" and "unable to" in each process, and when a mapper ends, the reader and the writer
/// race for the error that a waiting request gets.
const fold = (line) => line.replaceAll("unable to", "cannot").replace(/write \|1: (broken pipe|file already closed)/g, "ipc: connection closed");

/// The reader of Go has a text of its own for a stream that ends right after a header, but the connection takes it for a usual end.
const foldFrame = (line) => line.replace("end|jsonrpc: read content: EOF", "end|EOF");

/// Go keeps the `data` of an error as `any`, so its log has the numbers as JavaScript writes them, and the members in any order. Blood has them as they came.
const sorted = (_, value) => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort()) : value);
const foldData = (line) => line.replace(/"data":(.*)\}\}$/, (_, data) => `"data":${JSON.stringify(JSON.parse(data), sorted)}}}`);

/// When a mapper ends before it answered `initialize`, Go only sometimes knows its exit code already. Blood always waits for it.
const ENDED = [[/initialize request failed: ipc: connection closed/, /process exited before initialization with code (-?\d+)/], [/initialize\|Request\|(.*)\|\|ipc: connection closed\|0\|/, /initialize\|ProcessExit\|.*\|\|\|(-?\d+)\|/]];
const same = (go, blood) => go === blood || ENDED.some(([unknown, exit]) => exit.test(blood ?? "") && go?.replace(unknown, "") === blood.replace(exit, ""));
const wrongCode = ({ code }, lines) => code !== undefined && !lines.some((line) => ENDED[0][1].exec(line)?.[1] === String(code));

/// The first line where the two answers differ, and both lines. Nothing if they are the same.
function difference(scenario, go, blood) {
    const each = scenario.kind === "framing" ? foldFrame : scenario.kind === "message" ? (line) => foldData(fold(line)) : fold;
    const a = go.lines.map(each);
    const b = (blood?.lines ?? ["no answer"]).map(each);
    const at = a.findIndex((line, j) => !same(line, b[j]));
    if (at < 0 && a.length === b.length && !wrongCode(scenario, b)) return;
    const line = at < 0 ? a.length : at;
    return { line, go: a[line], blood: b[line] };
}

/// Compares the answers and prints some that differ. Returns how many do. When a mapper ends or prints nonsense, goroutines of Go race for what to say about it.
/// So where the answers differ, `again` asks Go up to 40 times more, and one of its answers has to be the same as Blood's in full.
async function compare(name, scenarios, go, blood, shown, again) {
    requireValue(go.length === scenarios.length, `${name}: ${go.length} answers of Go for ${scenarios.length} scenarios; it stopped at ${scenarios[go.length]?.name}`);
    const all = scenarios.map((scenario, i) => ({ scenario, blood: blood[i], found: difference(scenario, go[i], blood[i]) })).filter(({ found }) => found);
    let different = all;
    for (let round = 0; again && round < 40 && different.length > 0 && different.length < 20; round++) {
        const more = await again(different.map(({ scenario }) => scenario));
        different = different.filter(({ scenario, blood }, i) => !more[i] || difference(scenario, more[i], blood));
    }
    const lines = go.reduce((sum, { lines }) => sum + lines.length, 0);
    const other = all.filter((one) => !different.includes(one));
    console.log(`${name}: ${scenarios.length - different.length}/${scenarios.length} identical, ${lines} lines${other.length ? `; Go gave the answer only when asked again: ${other.map(({ scenario }) => scenario.name).join(", ")}` : ""}`);
    for (const { scenario, found } of different.slice(0, shown)) console.log(`=== ${scenario.name}, line ${found.line}\n  go:    ${found.go?.slice(0, 600)}\n  blood: ${found.blood?.slice(0, 600)}`);
    return different.length;
}

if (isMain(import.meta.url))
    main(async () => {
        const options = args("Compare how Blood and Go talk to content mappers", { count: 4000, seed: 1, group: "", name: "", shown: 5 });
        checkSpawner();
        const go = buildGo("contentmapper", ["main.go", "spawn.go"]);
        const blood = buildBlood("tsrs-blood-contentmapper", "contentmapper_oracle");
        const serve = (name) => [go, "serve", name];
        const [seed, count, shown] = [Number(options.seed), Number(options.count), Number(options.shown)];
        let different = 0;
        const selected = (group, scenarios) => (!options.group || group === options.group ? scenarios.filter(({ name }) => name.includes(options.name)) : []);
        const save = (group, scenarios) => {
            const file = path.join(OUT, `${group.replaceAll(/[^A-Za-z0-9]+/g, "-")}.jsonl`);
            write(file, scenarios.map((scenario) => JSON.stringify(scenario) + "\n").join(""));
            return file;
        };

        const hosts = { ...hostGroups(serve, makeFiles()), "random answers": randomTransforms(seed, count / 2), "without an answer": slowScenarios() };
        for (const [group, all] of Object.entries(hosts)) {
            const scenarios = withTables(selected(group, all));
            if (!scenarios.length) continue;
            const file = save(group, scenarios);
            const again = (some) => answers([go, save(`${group} again`, some)]);
            // Both wait for mappers most of the time.
            const [expected, one] = await Promise.all([answers([go, file]), answers([blood, file])]);
            different += await compare(group, scenarios, expected, one, shown, again);
            different += await compare(`${group}, 4 threads`, scenarios, expected, await answers([blood, file, "4"]), shown, again);
        }
        for (const scenario of selected("own", ownScenarios())) {
            const { within, expect, ...rest } = scenario;
            const start = performance.now();
            const [answer] = await answers([blood, save("own", [rest])], within * 4);
            const seconds = (performance.now() - start) / 1000;
            const lines = answer?.lines.join("\n") ?? "no answer";
            const ok = expect.test(lines) && seconds < within && !/^LEFT/m.test(lines);
            if (!ok) different++;
            console.log(`${ok ? "right" : "WRONG"}: ${rest.name}, ${seconds.toFixed(1)} s${ok ? "" : `\n${lines.slice(0, 2000)}`}`);
        }
        for (const [group, all] of Object.entries(randomGroups(seed, count))) {
            const scenarios = selected(group, all);
            if (!scenarios.length) continue;
            const file = save(group, scenarios);
            const [expected, actual] = await Promise.all([answers([go, file]), answers([blood, file])]);
            different += await compare(group, scenarios, expected, actual, shown);
        }
        requireValue(different === 0, `${different} scenarios differ from Go; they are in ${OUT}`);
    });
