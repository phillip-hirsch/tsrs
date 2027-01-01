#!/usr/bin/env node
// Checks that the Blood printer (blood/) prints the same text and the same source map as the pinned Go printer: every conformance test file,
// every library file and random ones, in all modes of `main.go` and `cases.go`. Needs `blood`, `go` and `ts-ref`; writes only to target/blood-oracle.
//
//   node tools/oracle/printer/blood.mjs [--mode all] [--list FILE] [--seed 1] [--count 6000] [--diffs 3] [--build true]
import path from "node:path";
import { args, main, read, requireValue, ROOT, run, write } from "../../lib/cli.mjs";
import { unified } from "../../lib/diff.mjs";
import { buildBlood, buildGo, buildGoAst, listFiles } from "../blood.mjs";
import { hashAll } from "../hash.mjs";
import { writeTexts } from "./texts.mjs";

const JOBS = 4;
const OUT = path.join(ROOT, "target/blood-oracle");

/// The files for which the two programs do not say the same. Go says "PANIC" when it cannot print a file. Then there is nothing to compare.
async function compare(go, blood, name, lines, mode, diffs, isDetail = false) {
    const [before, after] = [await hashAll(go, lines, JOBS, mode), await hashAll(blood, lines, JOBS, mode)];
    const file = (line) => line.split("\t")[0];
    // A program that says nothing about a file has ended or did not find it.
    const different = lines.filter((line) => (before[file(line)] !== after[file(line)] && before[file(line)] !== "PANIC") || before[file(line)] === "CRASH");
    const panics = lines.filter((line) => before[file(line)] === "PANIC");
    if (different.length || !isDetail) console.log(`${name} [${mode}]: ${lines.length - different.length - panics.length}/${lines.length} identical, Go panics on ${panics.length}`);
    for (const line of different.slice(0, diffs)) {
        const [input, flags = "-"] = line.split("\t");
        const texts = [go, blood].map((binary) => {
            const p = run([binary, "print", mode, input, flags], { check: false });
            return p.stdout + p.stderr.slice(-2000);
        });
        console.log(`=== ${line}\n${unified(...texts, "go", "blood").split("\n").slice(0, +(process.env.ORACLE_LINES ?? 60)).join("\n")}`);
    }
    return { different, panics };
}

main(async () => {
    const a = args("Compare the Blood printer with Go.", { mode: "all", list: null, seed: 1, count: 6000, diffs: 3, build: "true" });
    const bin = (name) => path.join(OUT, "bin", name);
    const [go, blood] = a.build === "true" ? [buildGo("printer", ["main.go", "cases.go"]), buildBlood("tsrs-blood-printer", "oracle.printer")] : [bin("tsrs-oracle-printer"), bin("tsrs-blood-printer")];
    // With a seed that only one of them can read, nothing would be compared.
    const shape = (mode) => mode.replace(/^change:\d:/, "change:0:").replace(/:\d+$/, ":0");
    requireValue(["all", ...run([go, "modes"]).stdout.trim().split("\n")].map(shape).includes(shape(a.mode)), `there is no mode ${a.mode}`);
    const lists = a.list ? { list: read(a.list) } : listFiles(a.build === "true" ? buildGoAst() : bin("tsrs-oracle-ast"));
    if (!a.list) lists.random = writeTexts(path.join(OUT, "printer-random"), lists.tests, +a.seed, +a.count);
    let count = 0;
    const failed = [];
    for (const [name, text] of Object.entries(lists)) {
        const lines = text.split("\n").filter(Boolean);
        requireValue(lines.length, `${name}: no files to compare`);
        const { different, panics } = await compare(go, blood, name, lines, a.mode, a.diffs);
        // Other changes and nodes for each seed.
        if (a.mode === "all" && name === "random")
            for (const mode of [`change:7:${1000 + +a.seed}`, `factory:${1000 + +a.seed}`, `mapped:${4 * +a.seed}`, `mapped:${4 * +a.seed + 2}`, `source:${1000 + +a.seed}`]) different.push(...(await compare(go, blood, name, lines, mode, a.diffs)).different);
        // One panic hides the other modes of a file.
        if (a.mode === "all" && panics.length) {
            const modes = run([go, "modes"]).stdout.trim().split("\n");
            for (const mode of modes) different.push(...(await compare(go, blood, name, panics, mode, a.diffs, true)).different);
        }
        count += different.length;
        failed.push(...different);
    }
    write(path.join(OUT, "printer.list"), failed.map((line) => `${line}\n`).join(""));
    requireValue(count === 0, `${count} files differ from Go; see ${path.join(OUT, "printer.list")}`);
});
