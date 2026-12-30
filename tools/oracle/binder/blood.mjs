#!/usr/bin/env node
// Checks that the Blood binder (blood/) makes the same symbols, tables, flow nodes and diagnostics as the pinned Go binder on every
// conformance test file and every library file, and that its name and reference resolvers give the same answers. The files are read by
// one thread and then by four at once. Needs `blood`, `go` and `ts-ref`; writes only to target/blood-oracle.
//
// After it, this compares the two on changed files:
//   ORACLE_GO=target/blood-oracle/bin/tsrs-oracle-binder ORACLE_RS=target/blood-oracle/bin/tsrs-blood-binder node tools/fuzz/parser.mjs
import { main, run } from "../../lib/cli.mjs";
import { buildBlood, buildGo, buildGoAst, compareAll } from "../blood.mjs";

const THREADS = "4";

main(() => {
    const blood = buildBlood("tsrs-blood-binder", "binder_oracle");
    compareAll(buildGoAst(), buildGo("binder", ["main.go"]), blood, (name, list, hashes) => {
        const found = new Set(run([blood, "hash", THREADS], { input: list }).stdout.split("\n"));
        const different = hashes.filter((line) => !found.has(line));
        console.log(`${name} on ${THREADS} threads: ${hashes.length - different.length}/${hashes.length} identical`);
        for (const line of different.slice(0, 3)) console.log(`=== ${line.slice(17)}`);
        return different.length;
    });
});
