// The layout that the generators of blood/ share, so that what they print follows the rules of blood/PORTING.md.
const WIDTH = 120;

// Lines with no comment past column 120: a long one goes on in the next line, and one behind code moves above it.
function wrapComments(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.length <= WIDTH) {
            out.push(line);
            continue;
        }
        const [, indent, mark, text] = /^(\s*)(\/\/\/?) (.*)$/.exec(line) ?? [];
        if (mark) {
            const room = WIDTH - indent.length - mark.length - 1;
            // A word that is longer than a line, such as a link, stays in one piece.
            const end = [text.lastIndexOf(" ", room), text.indexOf(" ", room)].find((at) => at > 0);
            if (end === undefined) {
                out.push(line);
                continue;
            }
            out.push(`${indent}${mark} ${text.slice(0, end)}`);
            // The rest joins the next line if that one goes on with the sentence.
            const rest = text.slice(end + 1);
            const next = /^(\s*)(\/\/\/?) (\S.*)$/.exec(lines[i + 1] ?? "");
            if (next?.[1] === indent && next[2] === mark && !/[.:]$/.test(rest)) lines[i + 1] = `${indent}${mark} ${rest} ${next[3]}`;
            else lines.splice(i + 1, 0, `${indent}${mark} ${rest}`);
            continue;
        }
        const [, before, code, comment] = /^(\s*)((?:"(?:[^"\\]|\\.)*"|[^"])*?) \/\/ (.*)$/.exec(line) ?? [];
        if (comment) lines.splice(i + 1, 0, `${before}/// ${comment}`, before + code);
        else out.push(line);
    }
    return out;
}

// Match arms with one short statement on one line.
function foldArms(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const [, indent, head] = /^(\s*)(.* =>) \{$/.exec(lines[i]) ?? [];
        const body = lines[i + 1]?.trim() ?? "";
        const fits = head && lines[i + 2] === `${indent}}` && !/^\/\/|[{]$|^(let|return|continue|break|for|while|if)\b/.test(body) && !/ \/\/ | = /.test(body);
        const folded = `${indent}${head} ${body}`;
        if (fits && folded.length <= WIDTH) {
            out.push(folded);
            i += 2;
        } else out.push(lines[i]);
    }
    return out;
}

// The text of a file: `lines`, which may have line breaks in them, with one empty line at most between two others.
export function bloodText(header, lines) {
    const split = [header, ...lines].join("\n").split("\n");
    return foldArms(wrapComments(split)).join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}
