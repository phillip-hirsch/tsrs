// Builds the Go oracle with changed copies of the files of Go's checker package (`go build -overlay`), so that nothing in ts-ref changes.
import fs from "node:fs";
import path from "node:path";
import { requireValue, ROOT, run, write } from "../../lib/cli.mjs";

const TSC = fs.realpathSync(path.join(ROOT, "ts-ref/tsc"));
const PACKAGE = path.join(TSC, "internal/checker");

/// The functions of Go's checker package, in a fixed order: `getTypeOfSymbol` of `Checker`, and `Relater.isRelatedTo` of other types.
export function functions() {
    const result = [];
    for (const file of fs.readdirSync(PACKAGE).filter((f) => f.endsWith(".go") && !f.endsWith("_test.go")).sort()) {
        const lines = fs.readFileSync(path.join(PACKAGE, file), "utf8").split("\n");
        for (const [i, line] of lines.entries()) {
            const match = line.match(/^func (?:\(\w* ?\*?(\w+)(?:\[.*?\])?\) )?(\w+)[([]/);
            if (!match || match[2] === "init") continue;
            let body = i;
            while (!/\{$|\{ .*\}$/.test(lines[body])) body++;
            let end = body;
            if (!/\{ .*\}$/.test(lines[body])) while (lines[end] !== "}") end++;
            result.push({ name: match[1] && match[1] !== "Checker" ? `${match[1]}.${match[2]}` : match[2], file, line: i, body, lines: end - i + 1 });
        }
    }
    return result;
}

/// Builds the oracle. Each function in `stops` panics with its name, and with `counts` every function counts its calls.
export function buildGoChecker(output, { stops = new Set(), counts = false } = {}) {
    const folder = `${output}-overlay`;
    fs.rmSync(folder, { recursive: true, force: true });
    const replace = { [path.join(PACKAGE, "tsrs_oracle.go")]: path.join(ROOT, "tools/oracle/checker/dump.go") };
    const all = functions();
    const missing = [...stops].filter((name) => !all.some((f) => f.name === name));
    requireValue(!missing.length, `no such functions in Go's checker: ${missing.join(", ")}`);
    const byFile = new Map();
    for (const [index, f] of all.entries()) {
        const code = [stops.has(f.name) && `panic(OracleStop{${JSON.stringify(f.name)}})`, counts && `OracleHits[${index}]++`].filter(Boolean);
        if (!code.length) continue;
        if (!byFile.has(f.file)) byFile.set(f.file, fs.readFileSync(path.join(PACKAGE, f.file), "utf8").split("\n"));
        const lines = byFile.get(f.file);
        // `if` keeps the vet of the compiler quiet about what follows.
        const text = code.map((c) => (c.startsWith("panic") ? `if true { ${c} }` : c)).join("; ");
        lines[f.body] = lines[f.body].endsWith("{") ? `${lines[f.body]} ${text}` : lines[f.body].replace("{ ", `{ ${text}; `);
    }
    for (const [file, lines] of byFile) write((replace[path.join(PACKAGE, file)] = path.join(folder, file)), lines.join("\n"));
    // Go numbers a symbol when its number is first needed, and the numbers are the last resort in the order of types. In Blood every
    // symbol has one from the start. So here a symbol of a file gets its number when the binder makes it.
    const binder = path.join(TSC, "internal/binder/binder.go");
    const made = "\tresult.SetName(name)\n\treturn result\n";
    const parts = fs.readFileSync(binder, "utf8").split(made);
    requireValue(parts.length === 2, "no single place where Go's binder makes a symbol");
    write((replace[binder] = path.join(folder, "binder.go")), parts.join("\tresult.SetName(name)\n\tast.GetSymbolId(result)\n\treturn result\n"));
    const source = path.join(TSC, "cmd/tsrs-oracle-checker");
    fs.mkdirSync(source, { recursive: true });
    for (const file of ["main.go", "count.go"]) fs.copyFileSync(path.join(ROOT, "tools/oracle/checker", file), path.join(source, file));
    write(path.join(folder, "overlay.json"), JSON.stringify({ Replace: replace }));
    run(["go", "build", "-overlay", path.join(folder, "overlay.json"), "-o", output, "./cmd/tsrs-oracle-checker"], { cwd: TSC });
    return output;
}
