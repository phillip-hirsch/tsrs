#!/usr/bin/env node
// Checks that the Blood parser (blood/) builds the same trees as the pinned Go parser on every conformance test
// file and every library file. Needs `blood`, `go` and `ts-ref`; writes only to target/blood-oracle.
import fs from "node:fs";
import path from "node:path";
import { ROOT, main, read, requireValue, run, write } from "../../lib/cli.mjs";
import { referencePin } from "../../lib/typescript-reference.mjs";

const OUT = path.join(ROOT, "target/blood-oracle");
const GO = path.join(OUT, "bin/tsrs-oracle-ast");
const BLOOD = path.join(OUT, "bin/tsrs-blood");
const env = { ...process.env, ORACLE_GO: GO, ORACLE_RS: BLOOD };
const compare = (...argv) => run(["node", path.join(ROOT, "tools/oracle/ast/run.mjs"), ...argv], { env });

main(() => {
    const git = (...argv) => run(["git", "-C", path.join(ROOT, "ts-ref"), ...argv]).stdout.trim();
    const { commit } = referencePin();
    requireValue(git("rev-parse", "HEAD") === commit, `ts-ref is not at the pinned commit ${commit}`);
    requireValue(!git("status", "--porcelain", "--untracked-files=no"), "ts-ref has local changes");

    const oracle = path.join(ROOT, "ts-ref/tsc/cmd/tsrs-oracle-ast");
    fs.mkdirSync(oracle, { recursive: true });
    for (const file of ["main.go", "fields_gen.go", "kinds_gen.go"])
        fs.copyFileSync(path.join(ROOT, "tools/oracle/ast", file), path.join(oracle, file));
    run(["go", "build", "-o", GO, "./cmd/tsrs-oracle-ast"], { cwd: path.join(ROOT, "ts-ref/tsc") });
    run(["blood", "build", "--release", "--lto", "full", "-o", BLOOD], { cwd: path.join(ROOT, "blood") });

    fs.rmSync(path.join(OUT, "units"), { recursive: true, force: true });
    const lists = { tests: ["--make-tests", path.join(OUT, "units")], libs: ["--make-libs"] };
    let different = 0;
    for (const [name, make] of Object.entries(lists)) {
        const list = path.join(OUT, `${name}.list`);
        const made = compare(...make);
        requireValue(!made.stderr, `${name}: ${made.stderr}`);
        write(list, made.stdout);
        const files = made.stdout.split("\n").filter(Boolean);
        requireValue(files.length, `${name}: no files to compare`);
        // Two units written to one file (names can differ in case or Unicode form) would leave one of them out.
        const inodes = new Set(files.map((line) => fs.statSync(line.split("\t")[0]).ino));
        requireValue(inodes.size === files.length, `${name}: two units share a file`);
        const out = path.join(OUT, `out-${name}`);
        process.stdout.write(compare(list, "--diffs", "3", "--out", out).stdout);
        // When both parsers fail on a file, the driver counts it as identical.
        const hashes = read(path.join(out, "go.hashes")).match(/^[0-9a-f]{16} /gm) ?? [];
        requireValue(hashes.length === files.length, `${name}: Go parsed ${hashes.length} of ${files.length} files`);
        for (const file of ["mismatches.list", "non_utf8.list"])
            different += read(path.join(out, file)).split("\n").filter(Boolean).length;
    }
    requireValue(different === 0, `${different} files differ from Go; the lists are in ${OUT}`);
});
