// The names a program declares, written as they were declared.

import * as path from 'node:path';
import type { ReadFile } from './declarations.ts';
import { plain, tokenize, type Token } from './tokens.ts';

/** 0-based, like the columns. */
export interface Place {
    file: string;
    line: number;
    start: number;
    end: number;
}

export type Kind = 'variable' | 'parameter' | 'constant' | 'member' | 'sub' | 'function' | 'type';

export interface Name {
    kind: Kind;
    /** Where it's declared. */
    place: Place;
    /** The code that declares it, without the other names of the statement. */
    code: string;
    /** Without the type suffix. */
    text: string;
    suffix: string;
    array: boolean;
    /** Of the TYPE it's made of, in capitals. */
    type?: string;
    /** AS STRING. */
    isText?: boolean;
    /** Constants can be used without their suffix. */
    constant?: boolean;
}

type Names = Map<string, Name[]>;

/** A word of a token, such as each of those in team.at.x, and what it stands for if it's declared. */
export interface Part {
    start: number;
    end: number;
    name?: Name;
    /** The TYPE it would be a member of, in capitals. */
    owner?: string;
    text: string;
}

/** What a line declares. */
type Event =
    | { kind: 'include'; file: string }
    | { kind: 'procedure'; name: Name; line: number; library: boolean }
    | { kind: 'end'; line: number }
    | { kind: 'type'; name: Name }
    | { kind: 'end type'; line: number }
    | { kind: 'names'; names: Name[]; shared: boolean }
    /** SHARED in a procedure: the names are the main module's. */
    | { kind: 'link'; names: string[] };

export interface Scope {
    names: Names;
    linked: Set<string>;
}

const LINES =
    /^[ \t]*(?:(?:'|REM\b)?[ \t]*\$INCLUDE[ \t]*:|(?:.*?[ \t:])?(?:DIM|REDIM|STATIC|SHARED|COMMON|CONST|SUB|FUNCTION|TYPE|DECLARE)\b)(?:.*[ \t]_[ \t]*\r?\n)*.*/gim;

export class ProgramNames {
    private readonly main: Scope = { names: new Map(), linked: new Set() };
    /** Shared variables and constants, for every procedure. */
    private readonly shared: Names = new Map();
    private readonly procedures: Names = new Map();
    private readonly subs = new Set<string>();
    private readonly types = new Map<string, { name: Name; members: Names }>();
    /** Procedures of the main file, by the line they start at, and what follows them. */
    private readonly scopes: { line: number; scope: Scope }[] = [];
    /** What the main file declares outside of its procedures, in order, with the last line of each. */
    readonly outline: { name: Name; lastLine: number; members: Name[] }[] = [];
    /** The files it includes, and those they include. */
    readonly includes = new Set<string>();

    constructor(file: string, text: string, readFile: ReadFile) {
        const open = new Set<string>();
        let scope = this.main;
        let members: Names | undefined;
        let inProcedure = false;
        const scan = (current: string, content: string) => {
            if (open.has(current)) return;
            open.add(current);
            const inMain = current === file;
            for (const event of inMain ? readEvents(current, content) : cachedEvents(current, content)) {
                if (event.kind === 'include') {
                    for (const folder of new Set([path.dirname(current), path.dirname(file)])) {
                        const included = path.resolve(folder, event.file);
                        const found = readFile(included);
                        if (found === undefined) continue;
                        this.includes.add(included);
                        scan(included, found);
                        break;
                    }
                } else if (event.kind === 'procedure') {
                    add(this.procedures, event.name);
                    if (event.name.kind === 'sub') this.subs.add(event.name.text.toUpperCase());
                    if (inMain) this.outline.push({ name: event.name, lastLine: event.name.place.line, members: [] });
                    inProcedure = !event.library;
                    scope = { names: new Map(), linked: new Set() };
                    if (inMain) this.scopes.push({ line: event.line, scope });
                    if (event.library) scope = this.main;
                } else if (event.kind === 'end') {
                    if (inMain && inProcedure) this.outline[this.outline.length - 1].lastLine = event.line;
                    inProcedure = false;
                    scope = this.main;
                } else if (event.kind === 'type') {
                    members = new Map();
                    const key = event.name.text.toUpperCase();
                    if (!this.types.has(key)) this.types.set(key, { name: event.name, members });
                    if (inMain) this.outline.push({ name: event.name, lastLine: event.name.place.line, members: [] });
                } else if (event.kind === 'end type') {
                    if (inMain) this.outline[this.outline.length - 1].lastLine = event.line;
                    members = undefined;
                } else if (event.kind === 'link') {
                    if (scope !== this.main) event.names.forEach((name) => scope.linked.add(name));
                } else {
                    for (const name of event.names) {
                        if (members) {
                            add(members, name);
                            if (inMain) this.outline[this.outline.length - 1].members.push(name);
                        } else {
                            if (inMain && !inProcedure && (event.shared || name.constant)) {
                                this.outline.push({ name, lastLine: name.place.line, members: [] });
                            }
                            add(scope.names, name);
                            if (event.shared || (name.constant && scope === this.main)) add(this.shared, name);
                        }
                    }
                }
            }
            open.delete(current);
        };
        scan(file, text);
    }

    /**
     * How each name in the tokens of a line of the main file should be written.
     * Names that aren't declared are left out, and so are the members of a TYPE where it's declared.
     */
    spell(tokens: readonly Token[], scope: Scope | undefined, inType = false): Map<Token, string> {
        const result = new Map<Token, string>();
        for (const [token, parts] of this.lookup(tokens, scope, inType)) {
            if (parts.some((part) => part.name)) result.set(token, parts.map((part) => part.text).join('.') + suffixOf(token.text));
        }
        return result;
    }

    /** What the names in the tokens of a line of the main file stand for. */
    lookup(tokens: readonly Token[], scope: Scope | undefined, inType = false): Map<Token, Part[]> {
        const result = new Map<Token, Part[]>();
        scope ??= this.main;
        /** The TYPE of what's before the period. */
        let type: string | undefined;
        /** Those of what's before the parentheses still open. */
        const outer: (string | undefined)[] = [];
        tokens.forEach((token, index) => {
            const previous = tokens[index - 1]?.text.toUpperCase();
            if (token.text === '(') return void outer.push(type);
            if (token.text === ')') return void (type = outer.pop());
            if (token.kind !== 'name' || token.text.startsWith('$')) {
                if (token.text !== '.') type = undefined;
                return;
            }
            if (previous === 'AS') {
                const declared = this.types.get(token.text.toUpperCase());
                if (declared) result.set(token, [{ start: token.start, end: token.end, name: declared.name, text: declared.name.text }]);
                return;
            }
            if (inType && outer.length === 0) return;
            const suffix = suffixOf(token.text);
            const words = withoutSuffix(token.text).split('.');
            let used = 0;
            const parts: Part[] = [];
            let start = token.start;
            const push = (text: string, name?: Name, owner?: string) => {
                parts.push({ start, end: start + text.length, name, owner, text });
                start += text.length + 1;
            };
            if (previous === '.') {
                if (type === undefined) return;
            } else {
                type = undefined;
                // names can have periods, so the longest one that exists wins
                const array =
                    tokens[index + 1]?.text === '(' ||
                    /^ERASE$/i.test(tokens[0].text) ||
                    (previous === '(' && /^[UL]BOUND$/i.test(tokens[index - 2]?.text ?? ''));
                for (used = words.length; used > 0; used--) {
                    const whole = used === words.length;
                    const name = this.find(words.slice(0, used).join('.'), whole ? suffix : '', whole && array, scope);
                    if (!name) continue;
                    push(name.text, name);
                    type = name.type;
                    break;
                }
                if (used === 0) return;
            }
            for (const word of words.slice(used)) {
                const member: Name | undefined = type === undefined ? undefined : this.types.get(type)?.members.get(word.toUpperCase())?.[0];
                push(member?.text ?? word, member, type);
                type = member?.type;
            }
            result.set(token, parts);
        });
        return result;
    }

    /** The scope of a line of the main file, given the first line of the procedure it's in. */
    scopeAt(procedureLine: number | undefined): Scope {
        return this.scopes.find(({ line }) => line === procedureLine)?.scope ?? this.main;
    }

    /** What can be used in a scope, without what it hides. */
    visible(scope: Scope): Name[] {
        const linked = [...scope.linked].flatMap((key) => this.main.names.get(key) ?? []);
        const lists = [...scope.names.values(), linked, ...(scope === this.main ? [] : this.shared.values()), ...this.procedures.values()];
        const found = new Map<string, Name>();
        for (const name of lists.flat()) {
            const key = `${name.text}${name.suffix}`.toUpperCase();
            if (!found.has(key)) found.set(key, name);
        }
        return [...found.values()];
    }

    /** Variables of the main module, for SHARED. */
    get mainVariables(): Name[] {
        return [...this.main.names.values()].flat().filter((name) => !name.constant);
    }

    get typeNames(): Name[] {
        return [...this.types.values()].map(({ name }) => name);
    }

    membersOf(type: string): Name[] {
        return [...(this.types.get(type)?.members.values() ?? [])].flat();
    }

    isSub(name: string): boolean {
        return this.subs.has(plain(name));
    }

    private find(text: string, suffix: string, array: boolean, scope: Scope): Name | undefined {
        const key = text.toUpperCase();
        const places = scope === this.main ? [scope.names] : [scope.names, ...(scope.linked.has(key) ? [this.main.names] : []), this.shared];
        for (const names of [...places, this.procedures]) {
            const found = (names.get(key) ?? []).filter((name) => fits(name, suffix, array));
            const best = found.find((name) => name.suffix === suffix) ?? found[0];
            if (best) return best;
        }
        return undefined;
    }
}

/** Whether a name used with this suffix is the declared one: a, a$ and a() are three variables. */
function fits(name: Name, suffix: string, array: boolean): boolean {
    if (name.constant) return suffix === '' || name.suffix === suffix;
    if (name.array !== array) return false;
    if (name.suffix === suffix) return true;
    return name.suffix === '' && name.type === undefined && (suffix === '$') === (name.isText ?? false);
}

export const suffixOf = (name: string) => /[~%&!#$`]+\d*$/.exec(name)?.[0] ?? '';
const withoutSuffix = (name: string) => name.replace(/[~%&!#$`]+\d*$/, '');

function add(names: Names, name: Name): void {
    const key = name.text.toUpperCase();
    names.set(key, [...(names.get(key) ?? []), name]);
}

const cache = new Map<string, { content: string; events: Event[] }>();

function cachedEvents(file: string, content: string): Event[] {
    const known = cache.get(file);
    if (known?.content === content) return known.events;
    const events = readEvents(file, content);
    cache.set(file, { content, events });
    return events;
}

/** Joined with the lines it continues on, keeping the position of everything. */
const join = (text: string) => text.replace(/[ \t]_[ \t]*\r?\n/g, (found) => ' '.repeat(found.length));

function readEvents(file: string, content: string): Event[] {
    const events: Event[] = [];
    let library = false;
    const starts = [0];
    for (let next = content.indexOf('\n'); next >= 0; next = content.indexOf('\n', next + 1)) starts.push(next + 1);
    const lineAt = (offset: number) => {
        let low = 0;
        for (let high = starts.length - 1; low < high; ) {
            const middle = Math.ceil((low + high) / 2);
            if (starts[middle] <= offset) low = middle;
            else high = middle - 1;
        }
        return low;
    };
    /** Makes a name from a token of a text that's at the given position of the file. */
    const maker =
        (base: number, text: string): MakeName =>
        (token, kind, code) => {
            const line = lineAt(base + token.start);
            const start = base + token.start - starts[line];
            return {
                kind,
                place: { file, line, start, end: start + token.text.length },
                code: code.map(([from, to]) => text.slice(from.start, to.end).replace(/\s+/g, ' ')).join(' '),
                text: withoutSuffix(token.text),
                suffix: suffixOf(token.text),
                array: false,
            };
        };
    /** The members of a TYPE have no keyword, so all of its lines are read. */
    let typeEnd = 0;
    for (const match of content.matchAll(LINES)) {
        const [found] = match;
        const include = /^[ \t]*(?:'|REM\b)?[ \t]*\$INCLUDE[ \t]*:[ \t]*'([^']+)'/i.exec(found);
        if (include) {
            events.push({ kind: 'include', file: include[1].trim().replace(/\\/g, '/') });
            continue;
        }
        if (match.index < typeEnd) continue;
        const joined = join(found);
        const { tokens } = tokenize(joined);
        const make = maker(match.index, joined);
        for (const statement of split(tokens)) {
            const [first, second, third] = statement.map((token) => token.text.toUpperCase());
            if (first === 'DECLARE') {
                if (statement.some((token) => /^LIBRARY$/i.test(token.text))) library = true;
            } else if (first === 'END') {
                if (second === 'DECLARE') library = false;
                if ((second === 'SUB' || second === 'FUNCTION') && !library) events.push({ kind: 'end', line: lineAt(match.index) });
            } else if ((first === 'SUB' || first === 'FUNCTION') && statement[1]?.kind === 'name') {
                const name = make(statement[1], first === 'SUB' ? 'sub' : 'function', [[statement[0], statement[statement.length - 1]]]);
                events.push({ kind: 'procedure', name: { ...name, constant: true }, line: lineAt(match.index), library });
                const open = statement.findIndex((token) => token.text === '(');
                const close = statement.map((token) => token.text).lastIndexOf(')');
                if (open > 0 && !library) events.push({ kind: 'names', names: readNames(statement.slice(open + 1, close), 'parameter', make), shared: false });
            } else if (first === 'TYPE' && statement[1]?.kind === 'name' && statement[0] === tokens[0]) {
                events.push({ kind: 'type', name: make(statement[1], 'type', [[statement[0], statement[1]]]) });
                const start = match.index + found.length;
                const end = /^[ \t]*END[ \t]+TYPE\b/im.exec(content.slice(start, start + 100_000));
                typeEnd = start + (end?.index ?? 0);
                let position = start;
                for (const text of content.slice(start, typeEnd).split('\n')) {
                    const make = maker(position, text);
                    for (const part of split(tokenize(text).tokens)) {
                        events.push({ kind: 'names', names: readNames(part, 'member', make), shared: false });
                    }
                    position += text.length + 1;
                }
                events.push({ kind: 'end type', line: lineAt(typeEnd) });
            } else if (first === 'CONST') {
                const names = commaParts(statement.slice(1)).flatMap((part): Name[] => {
                    if (part[0]?.kind !== 'name') return [];
                    return [{ ...make(part[0], 'constant', [[statement[0], statement[0]], [part[0], part[part.length - 1]]]), constant: true }];
                });
                events.push({ kind: 'names', names, shared: false });
            } else if (/^(DIM|REDIM|STATIC|COMMON)$/.test(first)) {
                let rest = statement.slice(1);
                while (/^(SHARED|_PRESERVE|_RETAIN)$/i.test(rest[0]?.text ?? '')) rest = rest.slice(1);
                const before = tokens.slice(tokens.indexOf(statement[0]), tokens.indexOf(rest[0]));
                const names = rest.length > 0 ? readNames(rest, 'variable', make, before) : [];
                events.push({ kind: 'names', names, shared: second === 'SHARED' || third === 'SHARED' });
            } else if (first === 'SHARED') {
                events.push({ kind: 'link', names: readNames(statement.slice(1), 'variable', make).map(({ text }) => text.toUpperCase()) });
            }
        }
    }
    return events;
}

/** Statements, by their colons, THENs and ELSEs. */
function split(tokens: Token[]): Token[][] {
    const statements: Token[][] = [[]];
    for (const token of tokens) {
        if (/^(:|THEN|ELSE)$/i.test(token.text)) statements.push([]);
        else statements[statements.length - 1].push(token);
    }
    return statements.filter((statement) => statement.length > 0);
}

function commaParts(tokens: Token[]): Token[][] {
    const parts: Token[][] = [[]];
    let depth = 0;
    for (const token of tokens) {
        if (token.text === '(') depth++;
        if (token.text === ')') depth--;
        if (depth === 0 && token.text === ',') parts.push([]);
        else parts[parts.length - 1].push(token);
    }
    return parts;
}

/** The code is given as the first and last tokens of its pieces. */
type MakeName = (token: Token, kind: Kind, code: [Token, Token][]) => Name;

/** The names in "a AS LONG, b(5) AS Player", "AS LONG a, b" or "BYVAL a", after words such as DIM SHARED. */
function readNames(tokens: Token[], kind: Kind, make: MakeName, before: Token[] = []): Name[] {
    let common: string | undefined;
    const code: [Token, Token][] = before.length > 0 ? [[before[0], before[before.length - 1]]] : [];
    let commonCode: [Token, Token][] = [];
    if (/^AS$/i.test(tokens[0]?.text ?? '')) {
        let next = 1;
        while (/^_UNSIGNED$/i.test(tokens[next]?.text ?? '')) next++;
        common = tokens[next]?.text.toUpperCase();
        next++;
        if (tokens[next]?.text === '*') next += 2;
        commonCode = [[tokens[0], tokens[Math.min(next, tokens.length) - 1]]];
        tokens = tokens.slice(next);
    }
    return commaParts(tokens).flatMap((part) => {
        while (/^(BYVAL|_DYNAMIC|_STATIC|_RETAIN)$/i.test(part[0]?.text ?? '')) part = part.slice(1);
        const [name] = part;
        if (name?.kind !== 'name') return [];
        const as = part.findIndex((token) => /^AS$/i.test(token.text));
        const type = as > 0 ? part[as + 1]?.text.toUpperCase() : common;
        // only the program's own types have members
        const own = type && !/^(_?UNSIGNED|_?BIT|_?BYTE|INTEGER|LONG|_INTEGER64|_OFFSET|SINGLE|DOUBLE|_FLOAT|STRING|_MEM|ANY)$/.test(type);
        return [
            {
                ...make(name, kind, [...code, [name, part[part.length - 1]], ...commonCode]),
                array: part[1]?.text === '(',
                type: own ? type : undefined,
                isText: type === 'STRING',
            },
        ];
    });
}
