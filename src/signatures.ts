// Finds the call being typed, and which of its parameters comes next.

import * as builtins from './builtins.ts';
import type { Procedure } from './declarations.ts';
import { readTemplates, type Template } from './template.ts';
import { plain, tokenize, type Token } from './tokens.ts';

export interface Signature {
    label: string;
    /** Where each parameter is in the label. */
    parameters: [number, number][];
}

export interface Help {
    signatures: Signature[];
    active: number;
    /** As many as there are parameters, or more, if it's none of them. */
    parameter: number;
}

let templates: { functions: Map<string, Template[]>; statements: Map<string, Template[]> } | undefined;

/** The statement line up to the cursor, with the lines it continues from. */
export function textBefore(line: string, previous: (back: number) => string | undefined): string {
    for (let back = 1; ; back++) {
        const text = previous(back);
        if (text === undefined || !/(^|\s)_\s*$/.test(text)) return line;
        line = text.replace(/_\s*$/, '') + line;
    }
}

/** Help for the call that the cursor, at the end of the text, is in. */
export function findHelp(text: string, procedures: Map<string, Procedure>, noPrefix = false): Help | undefined {
    const { tokens, comment } = tokenize(text);
    if (comment) return undefined;

    /** Parentheses still open, by position. */
    const open: number[] = [];
    let start = 0;
    tokens.forEach((token, index) => {
        const word = token.text.toUpperCase();
        if (word === ':' || word === 'THEN' || word === 'ELSE') {
            start = index + 1;
            open.length = 0;
        } else if (word === '(') open.push(index);
        else if (word === ')') open.pop();
        else if (token.kind === 'number' && index === start) start++; // line number
    });

    const first = tokens[start];
    if (!first || first.kind !== 'name') return undefined;
    const command = first.text.toUpperCase();
    if (/^(SUB|FUNCTION|DECLARE|DATA|TYPE)$/.test(command) || command.startsWith('$')) return undefined;

    for (const position of open.reverse()) {
        const name = tokens[position - 1];
        // at the start of a statement the parentheses are part of its arguments
        if (name?.kind !== 'name' || (position - 1 === start && isStatement(first, procedures, noPrefix))) continue;
        const called = position - 2 === start && command === 'CALL';
        const help = describe(name, tokens.slice(position), called ? 'call' : 'function', procedures, noPrefix);
        if (help) return help;
    }
    // the name itself may still be being typed
    if (command === 'CALL' || first.end === text.length) return undefined;
    if (command === 'LINE' && tokens[start + 1]?.text.toUpperCase() === 'INPUT') return undefined;
    return describe(first, tokens.slice(start + 1), 'statement', procedures, noPrefix);
}

function isStatement(name: Token, procedures: Map<string, Procedure>, noPrefix: boolean): boolean {
    const procedure = procedures.get(plain(name.text));
    return procedure ? procedure.kind === 'SUB' : builtin(name, 'statements', noPrefix).length > 0;
}

function describe(
    name: Token,
    typed: Token[],
    use: 'call' | 'function' | 'statement',
    procedures: Map<string, Procedure>,
    noPrefix: boolean,
): Help | undefined {
    const procedure = procedures.get(plain(name.text));
    if (procedure) {
        if ((procedure.kind === 'FUNCTION') !== (use === 'function') || procedure.parameters.length === 0) return undefined;
        return { signatures: [signature(procedure)], active: 0, parameter: commas(typed, use === 'statement' ? 0 : 1) };
    }
    if (use === 'call') return undefined;
    const found = builtin(name, use === 'function' ? 'functions' : 'statements', noPrefix).filter(
        ({ parameters }) => parameters.length > 0,
    );
    if (found.length === 0) return undefined;
    const matches = found.map((template) => template.match(typed));
    const active = Math.max(0, matches.findIndex((match) => match !== undefined));
    return { signatures: found, active, parameter: matches[active] ?? found[active].parameters.length };
}

function builtin(name: Token, kind: 'functions' | 'statements', noPrefix: boolean): Template[] {
    templates ??= {
        functions: readTemplates(builtins.functions),
        // a list of anything, which would only be in the way
        statements: readTemplates(builtins.statements.filter((label) => !/^L?PRINT /.test(label))),
    };
    const key = plain(name.text);
    return templates[kind].get(key) ?? (noPrefix ? templates[kind].get(`_${key}`) : undefined) ?? [];
}

function signature({ kind, name, parameters }: Procedure): Signature {
    let label = `${kind} ${name} (`;
    const ranges = parameters.map((parameter, index): [number, number] => {
        if (index > 0) label += ', ';
        const start = label.length;
        label += parameter;
        return [start, label.length];
    });
    return { label: `${label})`, parameters: ranges };
}

/** Commas outside of any parentheses but the given number of them. */
function commas(tokens: Token[], level: number): number {
    let depth = 0;
    let count = 0;
    for (const { text } of tokens) {
        if (text === '(') depth++;
        else if (text === ')') depth--;
        else if (text === ',' && depth === level) count++;
    }
    return count;
}
