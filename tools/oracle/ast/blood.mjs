#!/usr/bin/env node
// Checks that the Blood parser (blood/) builds the same trees as the pinned Go parser on every conformance test
// file and every library file. Needs `blood`, `go` and `ts-ref`; writes only to target/blood-oracle.
import { main } from "../../lib/cli.mjs";
import { buildBlood, buildGoAst, compareAll } from "../blood.mjs";

main(() => {
    const go = buildGoAst();
    compareAll(go, go, buildBlood("tsrs-blood", "oracle.parser"));
});
