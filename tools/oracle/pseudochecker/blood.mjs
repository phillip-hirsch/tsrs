#!/usr/bin/env node
// Checks that the Blood `pseudochecker` (blood/) gives the same types as the pinned Go one: for every node of every conformance test file, every
// library file and random files. `main.go` says what is asked. Needs `blood`, `go` and `ts-ref`; writes only to target/blood-oracle.
//
//   node tools/oracle/pseudochecker/blood.mjs [--list FILE] [--seed 1] [--count 4000] [--diffs 3] [--build true]
import path from "node:path";
import { args, main, read, ROOT } from "../../lib/cli.mjs";
import { buildBlood, buildGo, buildGoAst, listFiles } from "../blood.mjs";
import { compareQuestions } from "../questions.mjs";
import { writeSources } from "./random.mjs";

const OUT = path.join(ROOT, "target/blood-oracle");

main(async () => {
    const a = args("Compare the Blood pseudochecker with Go.", { list: null, seed: 1, count: 4000, diffs: 3, build: "true" });
    const bin = (name) => path.join(OUT, "bin", name);
    const isBuilt = a.build !== "true";
    const go = isBuilt ? bin("tsrs-oracle-pseudochecker") : buildGo("pseudochecker", ["main.go"]);
    const blood = isBuilt ? bin("tsrs-blood-pseudochecker") : buildBlood("tsrs-blood-pseudochecker", "oracle.pseudochecker");
    const lists = a.list ? { list: read(a.list) } : listFiles(isBuilt ? bin("tsrs-oracle-ast") : buildGoAst());
    if (!a.list) lists.random = writeSources(path.join(OUT, "pseudochecker-random"), +a.seed, +a.count);
    await compareQuestions(go, blood, lists, +a.diffs);
});
