// The names a program declares, written as they were declared.

import * as path from 'node:path';
import type { ReadFile } from './declarations.ts';
import { plain, tokenize, type Token } from './tokens.ts';

interface Name {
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

/** What a line declares. */
type Event =
    | { kind: 'include'; file: string }
    | { kind: 'procedure'; name: string; line: number; library: boolean; isSub: boolean }
    | { kind: 'end' }
    | { kind: 'type'; name: string }
    | { kind: 'end type' }
    | { kind: 'names'; names: Name[]; shared: boolean }
    /** SHARED in a procedure: the names are the main module's. */
    | { kind: 'link'; names: string[] };

interface Scope {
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
    private readonly types = new Map<string, { text: string; members: Names }>();
    /** Procedures of the main file, by the line they start at, and what follows them. */
    private readonly scopes: { line: number; scope: Scope }[] = [];

    constructor(file: string, text: string, readFile: ReadFile) {
        const open = new Set<string>();
        let scope = this.main;
        let members: Names | undefined;
        const scan = (current: string, content: string) => {
            if (open.has(current)) return;
            open.add(current);
            const inMain = current === file;
            for (const event of inMain ? readEvents(content) : cachedEvents(current, content)) {
                if (event.kind === 'include') {
                    for (const folder of new Set([path.dirname(current), path.dirname(file)])) {
                        const included = path.resolve(folder, event.file);
                        const found = readFile(included);
                        if (found === undefined) continue;
                        scan(included, found);
                        break;
                    }
                } else if (event.kind === 'procedure') {
                    add(this.procedures, { text: withoutSuffix(event.name), suffix: suffixOf(event.name), array: false, constant: true });
                    if (event.isSub) this.subs.add(plain(event.name));
                    scope = { names: new Map(), linked: new Set() };
                    if (inMain) this.scopes.push({ line: event.line, scope });
                    if (event.library) scope = this.main;
                } else if (event.kind === 'end') {
                    scope = this.main;
                } else if (event.kind === 'type') {
                    members = new Map();
                    const key = event.name.toUpperCase();
                    if (!this.types.has(key)) this.types.set(key, { text: event.name, members });
                } else if (event.kind === 'end type') {
                    members = undefined;
                } else if (event.kind === 'link') {
                    if (scope !== this.main) event.names.forEach((name) => scope.linked.add(name));
                } else {
                    for (const name of event.names) {
                        if (members) add(members, name);
                        else {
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
                if (declared) result.set(token, declared.text);
                return;
            }
            if (inType && outer.length === 0) return;
            const suffix = suffixOf(token.text);
            const words = withoutSuffix(token.text).split('.');
            let used = 0;
            const parts: string[] = [];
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
                    parts.push(name.text);
                    type = name.type;
                    break;
                }
                if (used === 0) return;
            }
            for (const word of words.slice(used)) {
                const member: Name | undefined = type === undefined ? undefined : this.types.get(type)?.members.get(word.toUpperCase())?.[0];
                parts.push(member?.text ?? word);
                type = member?.type;
            }
            result.set(token, parts.join('.') + suffix);
        });
        return result;
    }

    /** The scope of a line of the main file, given the first line of the procedure it's in. */
    scopeAt(procedureLine: number | undefined): Scope {
        return this.scopes.find(({ line }) => line === procedureLine)?.scope ?? this.main;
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

const suffixOf = (name: string) => /[~%&!#$`]+\d*$/.exec(name)?.[0] ?? '';
const withoutSuffix = (name: string) => name.replace(/[~%&!#$`]+\d*$/, '');

function add(names: Names, name: Name): void {
    const key = name.text.toUpperCase();
    names.set(key, [...(names.get(key) ?? []), name]);
}

const cache = new Map<string, { content: string; events: Event[] }>();

function cachedEvents(file: string, content: string): Event[] {
    const known = cache.get(file);
    if (known?.content === content) return known.events;
    const events = readEvents(content);
    cache.set(file, { content, events });
    return events;
}

function readEvents(content: string): Event[] {
    const events: Event[] = [];
    let library = false;
    let line = 0;
    let counted = 0;
    const lineAt = (offset: number) => {
        for (let next = content.indexOf('\n', counted); next >= 0 && next < offset; next = content.indexOf('\n', counted)) {
            line++;
            counted = next + 1;
        }
        return line;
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
        const { tokens } = tokenize(found.replace(/[ \t]_[ \t]*\r?\n/g, ' '));
        for (const statement of split(tokens)) {
            const [first, second, third] = statement.map((token) => token.text.toUpperCase());
            if (first === 'DECLARE') {
                if (statement.some((token) => /^LIBRARY$/i.test(token.text))) library = true;
            } else if (first === 'END') {
                if (second === 'DECLARE') library = false;
                if ((second === 'SUB' || second === 'FUNCTION') && !library) events.push({ kind: 'end' });
            } else if ((first === 'SUB' || first === 'FUNCTION') && statement[1]?.kind === 'name') {
                events.push({ kind: 'procedure', name: statement[1].text, line: lineAt(match.index), library, isSub: first === 'SUB' });
                const open = statement.findIndex((token) => token.text === '(');
                const close = statement.map((token) => token.text).lastIndexOf(')');
                if (open > 0 && !library) events.push({ kind: 'names', names: readNames(statement.slice(open + 1, close)), shared: false });
            } else if (first === 'TYPE' && statement[1]?.kind === 'name' && statement[0] === tokens[0]) {
                events.push({ kind: 'type', name: statement[1].text });
                const start = match.index + found.length;
                const end = /^[ \t]*END[ \t]+TYPE\b/im.exec(content.slice(start, start + 100_000));
                typeEnd = start + (end?.index ?? 0);
                for (const text of content.slice(start, typeEnd).split('\n')) {
                    for (const part of split(tokenize(text).tokens)) events.push({ kind: 'names', names: readNames(part), shared: false });
                }
                events.push({ kind: 'end type' });
            } else if (first === 'CONST') {
                const names = commaParts(statement.slice(1)).flatMap(([name]) => (name?.kind === 'name' ? [name.text] : []));
                events.push({
                    kind: 'names',
                    names: names.map((name) => ({ text: withoutSuffix(name), suffix: suffixOf(name), array: false, constant: true })),
                    shared: false,
                });
            } else if (/^(DIM|REDIM|STATIC|COMMON)$/.test(first)) {
                let rest = statement.slice(1);
                while (/^(SHARED|_PRESERVE|_RETAIN)$/i.test(rest[0]?.text ?? '')) rest = rest.slice(1);
                events.push({ kind: 'names', names: readNames(rest), shared: second === 'SHARED' || third === 'SHARED' });
            } else if (first === 'SHARED') {
                events.push({ kind: 'link', names: readNames(statement.slice(1)).map(({ text }) => text.toUpperCase()) });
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

/** The names in "a AS LONG, b(5) AS Player", "AS LONG a, b" or "BYVAL a". */
function readNames(tokens: Token[]): Name[] {
    let common: string | undefined;
    if (/^AS$/i.test(tokens[0]?.text ?? '')) {
        let next = 1;
        while (/^_UNSIGNED$/i.test(tokens[next]?.text ?? '')) next++;
        common = tokens[next]?.text.toUpperCase();
        next++;
        if (tokens[next]?.text === '*') next += 2;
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
                text: withoutSuffix(name.text),
                suffix: suffixOf(name.text),
                array: part[1]?.text === '(',
                type: own ? type : undefined,
                isText: type === 'STRING',
            },
        ];
    });
}
