// A content mapper that does what its argument says, for tools/oracle/contentmapper/blood.mjs. The argument is an object in JSON:
//
//   { start: [ACTION ...], METHOD: [ACTION ...] | [[ACTION ...] ...], last: METHOD, endless: true }
//
// `start` runs before anything is read. A method with a list of lists uses the next list for each request and repeats the last. A method that isn't
// named gives a right answer. The program closes its input before it answers the first request with the method `last`. With `endless` it ignores the end of its input. An action has one of these members:
//
//   result, error    answer the request                       raw, frame      print text, without (`times` times) and with a header; $ID, $PARAMS and $CONTENT are filled in
//   sleep            wait so many milliseconds                exit, signal    end this program
//   stderr           print text there, `times` times          hold            keep the answers to so many requests, and then give them in reverse order
//   block            do nothing for so many milliseconds, not even read
//   grandchild       start a program that keeps the pipes for so many milliseconds
//   close            close "stdin" or "stdout"                flood           print to "stdout" or "stderr" without end
//   about            answer with what this process sees: "cwd", "argv", "pwd", "pipes", "env"       table           answer with a line of a file: the name of the source file says which
import { spawn } from "node:child_process";
import fs from "node:fs";

const plan = JSON.parse(process.argv[2] ?? "{}");
const counts = {};
const held = [];
let lines;

/// Everything is written at once, so that nothing is lost when the program ends.
function print(fd, text) {
    const bytes = typeof text === "string" ? Buffer.from(text) : text;
    for (let at = 0; at < bytes.length; ) {
        try {
            at += fs.writeSync(fd, bytes, at);
        } catch (error) {
            if (error.code === "EPIPE") process.exit(0);
            if (error.code !== "EAGAIN") throw error;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
        }
    }
}

const frame = (text) => print(1, `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
const answer = (message, member) => frame(`{"jsonrpc":"2.0","id":${JSON.stringify(message.id)},${member}}`);
const verbatim = ({ content }) => ({ text: content, extension: ".ts", mappings: [[0, Buffer.byteLength(content), 0, Buffer.byteLength(content), 0]] });
const defaults = {
    initialize: () => ({ positionEncoding: "utf-8", diagnosticSource: "mapper" }),
    openProject: () => ({}),
    closeProject: () => null,
    transform: verbatim,
};

function about(what) {
    if (what === "cwd") return process.cwd();
    if (what === "argv") return JSON.stringify(process.argv.slice(3));
    if (what === "pwd") return process.env.PWD;
    if (what === "env") return String(process.env.CONTENT_MAPPER_TEST);
    // Pipes besides the first three. Node has some of its own, so only the difference between two parents says something.
    const isPipe = (fd) => {
        try {
            return fd > 2 && fs.fstatSync(fd).isFIFO();
        } catch {
            return false;
        }
    };
    return `${fs.readdirSync(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd").filter((fd) => isPipe(Number(fd))).length} pipes`;
}

async function act(action, message) {
    const fill = (text) => text.replaceAll("$ID", JSON.stringify(message?.id)).replaceAll("$PARAMS", JSON.stringify(message?.params)).replaceAll("$CONTENT", JSON.stringify(message?.params?.content));
    if ("result" in action) answer(message, `"result":${fill(typeof action.result === "string" ? action.result : JSON.stringify(action.result))}`);
    if ("error" in action) answer(message, `"error":${JSON.stringify(action.error)}`);
    if ("raw" in action) for (let i = 0; i < (action.times ?? 1); i++) print(1, Buffer.from(fill(action.raw), action.latin1 ? "latin1" : "utf8"));
    if ("frame" in action) frame(fill(action.frame));
    if ("sleep" in action) await new Promise((resolve) => setTimeout(resolve, action.sleep));
    if ("block" in action) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, action.block);
    if ("exit" in action) process.exit(action.exit);
    if ("signal" in action) process.kill(process.pid, action.signal);
    if ("stderr" in action) for (let i = 0; i < (action.times ?? 1); i++) print(2, action.stderr);
    if ("close" in action) fs.closeSync(action.close === "stdin" ? 0 : 1);
    if ("grandchild" in action) spawn(process.execPath, ["-e", `setTimeout(() => {}, ${action.grandchild})`], { stdio: "inherit", detached: true }).unref();
    if ("flood" in action) for (const text = "Content-Type: x\r\n".repeat(4000); ; ) print(action.flood === "stdout" ? 1 : 2, text);
    if ("about" in action) answer(message, `"result":${JSON.stringify(verbatim({ content: about(action.about) }))}`.replace(/"mappings":\[\[.*\]\]/, '"mappings":[]'));
    if ("table" in action) {
        lines ??= fs.readFileSync(action.table, "utf8").split("\n");
        answer(message, `"result":${lines[Number(/(\d+)[^/]*$/.exec(message.params.fileName)[1])]}`);
    }
    if ("hold" in action) {
        held.push(message);
        if (held.length === action.hold) for (const each of held.splice(0).reverse()) answer(each, `"result":${JSON.stringify(verbatim(each.params))}`);
    }
}

async function handle(message) {
    let actions = plan[message.method];
    if (Array.isArray(actions?.[0])) {
        const count = (counts[message.method] = (counts[message.method] ?? -1) + 1);
        actions = actions[Math.min(count, actions.length - 1)];
    }
    if (!actions) return message.method in defaults && answer(message, `"result":${JSON.stringify(defaults[message.method](message.params))}`);
    for (const action of actions) await act(action, message);
}

for (const action of plan.start ?? []) await act(action);

let input = Buffer.alloc(0);
const chunk = Buffer.alloc(1 << 20);
const read = () => new Promise((resolve) => fs.read(0, chunk, 0, chunk.length, null, (error, count) => resolve(error ? 0 : count)));
let ended = false;
for (let count; !ended && (count = await read()) > 0; ) {
    input = Buffer.concat([input, chunk.subarray(0, count)]);
    for (;;) {
        const end = input.indexOf("\r\n\r\n");
        if (end < 0) break;
        const length = Number(/Content-Length: (\d+)/.exec(input.toString("latin1", 0, end))[1]);
        if (input.length < end + 4 + length) break;
        const message = JSON.parse(input.toString("utf8", end + 4, end + 4 + length));
        input = input.subarray(end + 4 + length);
        if (plan.last && message.method === plan.last) {
            fs.closeSync(0);
            ended = true;
        }
        void handle(message);
    }
}
// Nobody stops this program if the one that started it was killed.
if (plan.endless) setTimeout(() => {}, 60_000);
