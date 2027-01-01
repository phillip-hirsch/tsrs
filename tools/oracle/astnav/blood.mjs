#!/usr/bin/env node
// Checks that the Blood `astnav` (blood/) gives the same answers as the pinned Go one: for every position and every node of every conformance
// test file, every library file and random files with broken syntax and JSDoc. `main.go` says what is asked. Needs `blood`, `go` and `ts-ref`;
// writes only to target/blood-oracle.
//
//   node tools/oracle/astnav/blood.mjs [--list FILE] [--seed 1] [--count 4000] [--diffs 3] [--build true]
import path from "node:path";
import { args, main, read, ROOT } from "../../lib/cli.mjs";
import { buildBlood, buildGo, buildGoAst, listFiles } from "../blood.mjs";
import { writeTexts } from "../printer/texts.mjs";
import { compareQuestions } from "../questions.mjs";

const OUT = path.join(ROOT, "target/blood-oracle");

main(async () => {
    const a = args("Compare the Blood astnav with Go.", { list: null, seed: 1, count: 4000, diffs: 3, build: "true" });
    const bin = (name) => path.join(OUT, "bin", name);
    const isBuilt = a.build !== "true";
    const go = isBuilt ? bin("tsrs-oracle-astnav") : buildGo("astnav", ["main.go"]);
    const blood = isBuilt ? bin("tsrs-blood-astnav") : buildBlood("tsrs-blood-astnav", "oracle.astnav");
    const lists = a.list ? { list: read(a.list) } : listFiles(isBuilt ? bin("tsrs-oracle-ast") : buildGoAst());
    if (!a.list) lists.random = writeTexts(path.join(OUT, "astnav-random"), lists.tests, +a.seed, +a.count);
    // Once more, with nodes that have no position.
    for (const [name, text] of Object.entries(lists)) {
        if (name !== "libs") lists[`${name}, lost positions`] = text.replace(/^([^\t\n]+)(?:\t(.*))?$/gm, (_, file, flags = "") => `${file}\t${flags}n`);
    }
    await compareQuestions(go, blood, lists, +a.diffs);
});
