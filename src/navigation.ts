// What a word of the program is: where it's declared, and what to say about it.

import * as builtins from './builtins.ts';
import type { ReadFile } from './declarations.ts';
import { isInType, isKeyword, procedureAt } from './format.ts';
import type { Name, Part, Place, ProgramNames, Scope } from './names.ts';
import { plain, tokenize } from './tokens.ts';

export interface Label {
    text: string;
    place: Place;
}

export type Target =
    | { kind: 'name'; name: Name; owner?: string; start: number; end: number }
    /** A variable that isn't declared: the place is its first use in the procedure. */
    | { kind: 'used'; place: Place; start: number; end: number }
    | { kind: 'label'; label: Label; start: number; end: number }
    | { kind: 'file'; file: string; start: number; end: number }
    /** Without a place, since it's QB64's own. */
    | { kind: 'keyword'; word: string; start: number; end: number };

const ENDS = /^\s*END\s+(SUB|FUNCTION)\b/i;
const STARTS = /^\s*(SUB|FUNCTION)\s+\w/i;
const JUMPS = /^(GOTO|GOSUB|RESTORE|RESUME|RETURN|RUN)$/;

/** First and last lines of the procedure a line is in, or undefined in the main module. */
export function procedureRange(lines: readonly string[], line: number): [number, number] | undefined {
    const first = STARTS.test(lines[line] ?? '') ? line : procedureAt(lines, line);
    if (first === undefined) return undefined;
    let last = line;
    while (last < lines.length - 1 && !ENDS.test(lines[last])) last++;
    return [first, last];
}

/** Lines that share their variables and labels with this one. */
function* linesAround(lines: readonly string[], line: number): Generator<number> {
    const range = procedureRange(lines, line);
    if (range) {
        for (let at = range[0]; at <= range[1]; at++) yield at;
        return;
    }
    let inProcedure = false;
    let inLibrary = false;
    for (let at = 0; at < lines.length; at++) {
        if (/^\s*DECLARE\b.*\bLIBRARY\b/i.test(lines[at])) inLibrary = true;
        if (/^\s*END\s+DECLARE\b/i.test(lines[at])) inLibrary = false;
        if (STARTS.test(lines[at]) && !inLibrary) inProcedure = true;
        if (!inProcedure) yield at;
        if (ENDS.test(lines[at])) inProcedure = false;
    }
}

export function scopeOf(lines: readonly string[], line: number, names: ProgramNames): Scope {
    return names.scopeAt(procedureRange(lines, line)?.[0]);
}

/** Labels and line numbers that a line can jump to. */
export function labelsAround(file: string, lines: readonly string[], line: number, names: ProgramNames): Label[] {
    return [...linesAround(lines, line)].flatMap((at) => labelAt(file, lines, at, names) ?? []);
}

export function labelAt(file: string, lines: readonly string[], line: number, names: ProgramNames): Label | undefined {
    const [, space, text, colon] = /^(\s*)([A-Z_][\w.]*|\d+)[ \t]*(:?)/i.exec(lines[line]) ?? [];
    if (text === undefined || /(^|\s)_\s*$/.test(lines[line - 1] ?? '')) return undefined;
    if (!/^\d/.test(text) && (!colon || isKeyword(text) || names.isSub(text))) return undefined;
    return { text, place: { file, line, start: space.length, end: space.length + text.length } };
}

/** Variables used without declaring them, as first written, by name in capitals with suffix. */
export function usedNames(file: string, lines: readonly string[], line: number, names: ProgramNames): Map<string, Label> {
    const found = new Map<string, Label>();
    const scope = scopeOf(lines, line, names);
    let inType = false;
    for (const at of linesAround(lines, line)) {
        if (/^\s*TYPE\s+\w/i.test(lines[at])) inType = true;
        if (/^\s*END\s+TYPE\b/i.test(lines[at])) inType = false;
        if (inType || /^\s*(DATA|\$|DECLARE|END\s+DECLARE)/i.test(lines[at])) continue;
        const { tokens } = tokenize(lines[at]);
        const known = names.lookup(tokens, scope);
        const label = labelAt(file, lines, at, names);
        tokens.forEach((token, index) => {
            if (token.kind !== 'name' || token.text.startsWith('$') || token.text === '_' || isKeyword(token.text)) return;
            const previous = tokens[index - 1]?.text.toUpperCase() ?? '';
            if (previous === '.' || previous === 'AS' || JUMPS.test(previous) || label?.place.start === token.start) return;
            if (known.get(token)?.some(({ name }) => name)) return;
            const key = token.text.toUpperCase();
            if (!found.has(key)) found.set(key, { text: token.text, place: { file, line: at, start: token.start, end: token.end } });
        });
    }
    return found;
}

/** What's at a position of the main file, if anything is known about it. */
export function findTarget(
    file: string,
    lines: readonly string[],
    line: number,
    column: number,
    names: ProgramNames,
): Target | undefined {
    const text = lines[line] ?? '';
    const include = /^\s*(?:'|REM\b)?\s*\$INCLUDE\s*:\s*'([^']+)'/i.exec(text);
    if (include) {
        const start = include[0].length - include[1].length - 1;
        const end = include[0].length - 1;
        return column >= start && column <= end ? { kind: 'file', file: include[1].trim().replace(/\\/g, '/'), start, end } : undefined;
    }
    const { tokens } = tokenize(text);
    const touches = ({ start, end }: { start: number; end: number }) => column >= start && column <= end;
    // between two words that touch, such as f(x, the name wins
    const index = tokens.findIndex((token) => touches(token) && token.kind !== 'symbol' && token.kind !== 'string');
    const token = tokens[index];
    if (!token) return undefined;
    const previous = tokens[index - 1]?.text.toUpperCase() ?? '';

    if (JUMPS.test(previous) || (/^(THEN|ELSE)$/.test(previous) && token.kind === 'number') || (index === 0 && labelAt(file, lines, line, names))) {
        const key = token.text.toUpperCase();
        const label = labelsAround(file, lines, line, names).find((label) => label.text.toUpperCase() === key);
        if (label) return { kind: 'label', label, start: token.start, end: token.end };
    }
    if (token.kind !== 'name' || /^DATA$/i.test(tokens[0].text)) return undefined;

    const { start, end } = token;
    const inType = isInType(lines, line);
    const parts = names.lookup(tokens, scopeOf(lines, line, names), inType).get(token);
    const part: Part | undefined = parts?.find(touches) ?? parts?.[parts.length - 1];
    if (part?.name) return { kind: 'name', name: part.name, owner: part.owner, start: part.start, end: part.end };
    if (part?.owner || previous === '.' || (inType && previous !== 'AS')) return undefined;
    if (isKeyword(token.text)) return { kind: 'keyword', word: token.text, start, end };
    const used = usedNames(file, lines, line, names).get(token.text.toUpperCase());
    return used && { kind: 'used', place: used.place, start, end };
}

let references: Map<string, string[]> | undefined;

/** How QB64's own command is used, as in its source. */
export function builtinSyntax(word: string): string[] {
    if (!references) {
        references = new Map();
        for (const label of [...builtins.functions, ...builtins.statements]) {
            const key = /^\w+/.exec(label)![0];
            references.set(key, [...(references.get(key) ?? []), label]);
        }
    }
    return references.get(plain(word)) ?? [];
}

/** The page of a command in QB64pe's wiki. */
export const wikiPage = (word: string) =>
    `https://qb64phoenix.com/qb64wiki/index.php/${encodeURIComponent(word.toUpperCase().replace(/^_(?!GL)/, ''))}`;

/** The declaration in one line. */
export function describe(name: Name): string {
    if (name.kind === 'parameter') return `${name.code} ' parameter`;
    return name.kind === 'member' ? `${name.code} ' member` : name.code;
}

/** The comment at the end of the declaration's line, or the ones right above it. */
export function commentOf({ file, line }: Place, readFile: ReadFile): string | undefined {
    const lines = readFile(file)?.split(/\r\n|\r|\n/);
    if (!lines) return undefined;
    const comments: string[] = [];
    for (let above = line - 1; above >= 0; above--) {
        const comment = /^\s*(?:'|REM\b)(?!\s*\$)(.*)$/i.exec(lines[above]);
        if (!comment) break;
        // lines such as '-------- only separate
        comments.unshift(/\w/.test(comment[1]) ? comment[1].trim() : '');
    }
    const { tokens, comment } = tokenize(lines[line] ?? '');
    if (comment) {
        const rest = lines[line].slice(tokens[tokens.length - 1]?.end ?? 0).trim();
        comments.push(rest.replace(/^('|REM\b)\s*/i, ''));
    }
    return comments.join('\n').trim() || undefined;
}

