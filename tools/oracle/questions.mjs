// For the oracles that ask numbered questions about a file, such as `astnav`. Go stops at some questions: its program prints their numbers, and the
// Blood program leaves them out.
import { mapLimit, requireValue, run, runAsync } from "../lib/cli.mjs";
import { unified } from "../lib/diff.mjs";

const JOBS = 4;

/// The lines that `binary` prints for `lines`, which it gets in parts.
async function hash(binary, lines) {
    const parts = Array.from({ length: Math.ceil(lines.length / 100) }, (_, i) => lines.slice(i * 100, (i + 1) * 100));
    const results = await mapLimit(parts, JOBS, async (part) => {
        const { stdout, stderr, code } = await runAsync([binary, "hash"], { input: part.join("\n") + "\n", check: false, timeout: 600 });
        // A file that makes the program stop takes the others of its part with it, so they are asked one by one.
        if (code === 0) return stdout.trimEnd().split("\n");
        if (part.length === 1) return [`stopped: ${stderr.trim().split("\n").at(-1)}`];
        const lines = [];
        for (const line of part) lines.push(...(await hash(binary, [line])));
        return lines;
    });
    return results.flat();
}

/// Compares the answers for the files of every list of `lists`, and shows what is different in the first `diffs` files of each.
export async function compareQuestions(go, blood, lists, diffs) {
    let different = 0;
    for (const [name, text] of Object.entries(lists)) different += await compareList(go, blood, name, text.split("\n").filter(Boolean), diffs);
    requireValue(different === 0, `${different} files differ from Go`);
}

async function compareList(go, blood, name, files, diffs) {
    const before = (await hash(go, files)).map((line) => line.split("\t"));
    requireValue(before.every((line) => line.length === 3), `${name}: Go stopped at ${files[before.findIndex((line) => line.length !== 3)]}`);
    const questions = files.map((line, i) => `${line.split("\t")[0]}\t${line.split("\t")[1] ?? "-"}\t${before[i][1]}`);
    const after = await hash(blood, questions);
    const different = questions.filter((_, i) => after[i] !== `${before[i][0]} ${before[i][2]}`);
    const stops = before.reduce((sum, [, panics]) => sum + panics.split(",").filter(Boolean).length, 0);
    console.log(`${name}: ${files.length - different.length}/${files.length} identical, ${stops} questions left out, since Go stops`);
    for (const line of different.slice(0, diffs)) {
        const [file, flags, panics] = line.split("\t");
        const texts = [[go, "print", file, flags], [blood, "print", file, flags, panics]].map((argv) => {
            const p = run(argv, { check: false });
            return p.stdout + p.stderr.slice(-2000);
        });
        console.log(`=== ${line}\n${unified(...texts, "go", "blood").split("\n").slice(0, +(process.env.ORACLE_LINES ?? 40)).join("\n")}`);
    }
    return different.length;
}
