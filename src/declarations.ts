// The SUBs and FUNCTIONs a program declares, in its own text and in its $INCLUDE files.

import * as path from 'node:path';
import { plain, tokenize } from './tokens.ts';

export interface Procedure {
    kind: 'SUB' | 'FUNCTION';
    /** As declared, with its type suffix. */
    name: string;
    /** As declared. Those without a type get the one they have by default. */
    parameters: string[];
}

export type ReadFile = (file: string) => string | undefined;

const TYPES: Record<string, string> = { INT: 'INTEGER', LNG: 'LONG', SNG: 'SINGLE', DBL: 'DOUBLE', STR: 'STRING' };
// only the lines that matter, with the ones they continue on
const LINES =
    /^[ \t]*(?:(?:SUB|FUNCTION|DEF(?:INT|LNG|SNG|DBL|STR)|_?DEFINE)[ \t]|(?:'|REM\b)?[ \t]*\$INCLUDE[ \t]*:)(?:.*[ \t]_[ \t]*\r?\n)*.*/gim;

/** By name, in capitals and without suffix. SUBs and FUNCTIONs share their names. */
export function findProcedures(file: string, text: string, readFile: ReadFile): Map<string, Procedure> {
    const procedures = new Map<string, Procedure>();
    /** Type of names by their first letter, set by DEFLNG and the like. */
    const defaults = new Map<string, string>();
    const open = new Set<string>();

    const scan = (file: string, text: string) => {
        if (open.has(file)) return;
        open.add(file);
        for (const [found] of text.matchAll(LINES)) {
            const include = /^[ \t]*(?:'|REM\b)?[ \t]*\$INCLUDE[ \t]*:[ \t]*'([^']+)'/i.exec(found);
            if (include) {
                const name = include[1].trim().replace(/\\/g, '/');
                const candidates = [path.resolve(path.dirname(file), name), path.resolve(path.dirname(mainFile), name)];
                for (const candidate of new Set(candidates)) {
                    const content = readFile(candidate);
                    if (content === undefined) continue;
                    scan(candidate, content);
                    break;
                }
                continue;
            }
            const line = found.replace(/[ \t]_[ \t]*\r?\n/g, ' ');
            if (/^\s*_?DEF/i.test(line)) setDefaults(line, defaults);
            else {
                const procedure = parseProcedure(line, defaults);
                if (procedure && !procedures.has(plain(procedure.name))) procedures.set(plain(procedure.name), procedure);
            }
        }
        open.delete(file);
    };
    const mainFile = file;
    scan(file, text);
    return procedures;
}

function setDefaults(line: string, defaults: Map<string, string>): void {
    const short = /^\s*DEF(INT|LNG|SNG|DBL|STR)\s+([^':]*)/i.exec(line);
    const long = /^\s*_?DEFINE\s+([^':]*?)\s+AS\s+([^':]*)/i.exec(line);
    const type = short ? TYPES[short[1].toUpperCase()] : long?.[2].trim().toUpperCase();
    if (!type) return;
    for (const range of (short?.[2] ?? long?.[1] ?? '').toUpperCase().split(',')) {
        const [from, to = from] = range.split('-').map((letter) => letter.trim());
        if (!/^[A-Z_]$/.test(from) || !/^[A-Z_]$/.test(to)) continue;
        for (let code = from.charCodeAt(0); code <= to.charCodeAt(0); code++) defaults.set(String.fromCharCode(code), type);
    }
}

function parseProcedure(line: string, defaults: Map<string, string>): Procedure | undefined {
    const { tokens } = tokenize(line);
    const [keyword, name] = tokens;
    if (name?.kind !== 'name') return undefined;
    const parameters: string[] = [];
    // what's between the name and the parenthesis is an ALIAS
    const open = tokens.findIndex((token) => token.text === '(');
    if (open > 0) {
        let depth = 0;
        let start = tokens[open].end;
        for (const token of tokens.slice(open)) {
            if (token.text === '(') depth++;
            if (token.text === ')') depth--;
            if (depth === 0 || (depth === 1 && token.text === ',')) {
                const parameter = line.slice(start, token.start).trim().replace(/\s+/g, ' ');
                if (parameter) parameters.push(withType(parameter, defaults));
                start = token.end;
            }
            if (depth === 0) break;
        }
    }
    return { kind: keyword.text.toUpperCase() as Procedure['kind'], name: name.text, parameters };
}

function withType(parameter: string, defaults: Map<string, string>): string {
    const [, name, suffix] = /^(?:BYVAL\s+)?(\w[\w.]*)([~%&!#$`]*)/i.exec(parameter) ?? [];
    if (!name || suffix || /\sAS\s/i.test(parameter)) return parameter;
    return `${parameter} AS ${defaults.get(name[0].toUpperCase()) ?? 'SINGLE'}`;
}
