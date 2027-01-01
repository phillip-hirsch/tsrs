// What the comparisons of the Blood port (blood/) with the pinned Go compiler share. Needs `blood`, `go` and `ts-ref`; writes only to
// target/blood-oracle and to the folder of the Go oracle in ts-ref.
import fs from "node:fs";
import path from "node:path";
import { ROOT, read, requireValue, run, write } from "../lib/cli.mjs";
import { referencePin } from "../lib/typescript-reference.mjs";

const OUT = path.join(ROOT, "target/blood-oracle");
const driver = (go, blood, ...argv) =>
    run(["node", path.join(ROOT, "tools/oracle/ast/run.mjs"), ...argv], {
        env: { ...process.env, ORACLE_GO: go, ORACLE_RS: blood },
    });

/// Gives some texts a byte order mark, and takes the line breaks out of some of these. `next` gives numbers from 0 to 1.
export function withMarks(files, next, mark = "\ufeff") {
    const marked = (text) => (next() < 0.08 ? mark + (next() < 0.4 ? text.replace(/[\r\n]+/g, " ") : text) : text);
    return Object.fromEntries(Object.entries(files).map(([file, text]) => [file, typeof text === "string" ? marked(text) : text]));
}

/// Builds the Go oracle in `tools/oracle/NAME`. The files can also be in another folder.
export function buildGo(name, files) {
    const git = (...argv) => run(["git", "-C", path.join(ROOT, "ts-ref"), ...argv]).stdout.trim();
    const { commit } = referencePin();
    requireValue(git("rev-parse", "HEAD") === commit, `ts-ref is not at the pinned commit ${commit}`);
    requireValue(!git("status", "--porcelain", "--untracked-files=no"), "ts-ref has local changes");

    const binary = path.join(OUT, `bin/tsrs-oracle-${name}`);
    const source = path.join(ROOT, `ts-ref/tsc/cmd/tsrs-oracle-${name}`);
    fs.mkdirSync(source, { recursive: true });
    for (const file of files) fs.copyFileSync(path.join(ROOT, "tools/oracle", name, file), path.join(source, path.basename(file)));
    run(["go", "build", "-o", binary, `./cmd/tsrs-oracle-${name}`], { cwd: path.join(ROOT, "ts-ref/tsc") });
    return binary;
}

export const buildGoAst = () => buildGo("ast", ["main.go", "fields_gen.go", "kinds_gen.go"]);

/// Builds the program whose `main` is in the namespace `namespace`.
export function buildBlood(name, namespace) {
    const binary = path.join(OUT, "bin", name);
    const build = ["blood", "build", "--release", "--lto", "full", "-o", binary, `${namespace}.main`];
    run(build, { cwd: path.join(ROOT, "blood") });
    return binary;
}

/// The lists of every conformance test file, which `goAst` splits, and of every library file, as text.
export function listFiles(goAst) {
    fs.rmSync(path.join(OUT, "units"), { recursive: true, force: true });
    const lists = {};
    for (const [name, make] of Object.entries({ tests: ["--make-tests", path.join(OUT, "units")], libs: ["--make-libs"] })) {
        const made = driver(goAst, "", ...make);
        requireValue(!made.stderr, `${name}: ${made.stderr}`);
        write(path.join(OUT, `${name}.list`), made.stdout);
        const files = made.stdout.split("\n").filter(Boolean);
        requireValue(files.length, `${name}: no files to compare`);
        // Two units written to one file (names can differ in case or Unicode form) would leave one of them out.
        const inodes = new Set(files.map((line) => fs.statSync(line.split("\t")[0]).ino));
        requireValue(inodes.size === files.length, `${name}: two units share a file`);
        lists[name] = made.stdout;
    }
    return lists;
}

/// Compares what `go` and `blood` say of every file of `listFiles`. `each` gets the
/// list of the files and the hashes of Go, and returns how many files differ in a check of its own.
export function compareAll(goAst, go, blood, each = () => 0) {
    let different = 0;
    for (const [name, text] of Object.entries(listFiles(goAst))) {
        const list = path.join(OUT, `${name}.list`);
        const files = text.split("\n").filter(Boolean);
        const out = path.join(OUT, `out-${name}`);
        process.stdout.write(driver(go, blood, list, "--diffs", "3", "--out", out).stdout);
        // When both programs fail on a file, the driver counts it as identical.
        const hashes = read(path.join(out, "go.hashes")).match(/^[0-9a-f]{16} .+$/gm) ?? [];
        requireValue(hashes.length === files.length, `${name}: Go read ${hashes.length} of ${files.length} files`);
        for (const file of ["mismatches.list", "non_utf8.list"])
            different += read(path.join(out, file)).split("\n").filter(Boolean).length;
        different += each(name, text, hashes);
    }
    requireValue(different === 0, `${different} files differ from Go; the lists are in ${OUT}`);
}
