// The syntax references of QB64's own commands, such as
//   LOCATE [row%][, column%] [, cursor%][, cursorStart%, cursorStop%]
// Capitals and symbols are typed as they are, [] is optional, {|} is a choice.

import type { Token } from './tokens.ts';

interface Node {
    id: number;
    kind: 'literal' | 'parameter' | 'optional';
    text: string;
    next?: Node;
    /** What's inside the brackets, which goes on to next. */
    inner?: Node;
    /** Position in parameters. */
    parameter: number;
}

type Piece = { kind: Node['kind']; text: string; parameter: number; inner?: Piece[] };

export class Template {
    /** In capitals, without the type suffix. */
    readonly name: string;
    /** Where each parameter is in the label. */
    readonly parameters: [number, number][] = [];
    private readonly first?: Node;
    private position: number;
    private nodes = 0;

    constructor(readonly label: string) {
        const name = /^\w+/.exec(label)![0];
        this.name = name;
        this.position = /^\w+[~%&!#$`]*/.exec(label)![0].length;
        this.first = this.link(this.parse(), undefined);
    }

    /**
     * Which parameter the typed text ends in, or parameters.length if it's past
     * them all. Undefined if the text doesn't fit.
     */
    match(typed: Token[]): number | undefined {
        const failed = new Set<string>();
        const none = this.parameters.length;
        const visit = (node: Node | undefined, at: number): number | undefined => {
            if (!node) return at === typed.length ? none : undefined;
            const key = `${node.id}:${at}`;
            if (failed.has(key)) return undefined;
            const result = step(node, at);
            if (result === undefined) failed.add(key);
            return result;
        };
        const step = (node: Node, at: number): number | undefined => {
            if (node.kind === 'optional') {
                // INSTR([start%,] base$...: without it until there are too many arguments
                const leading = node.text === ',';
                const [one, other] = leading ? [node.next, node.inner] : [node.inner, node.next];
                return visit(one, at) ?? visit(other, at);
            }
            const token = typed[at];
            if (node.kind === 'literal') {
                if (!token) return visit(node.next, at);
                return token.text.toUpperCase() === node.text ? visit(node.next, at + 1) : undefined;
            }
            if (!token) return node.parameter;
            // left out, as in LOCATE , 5
            if (token.text === ',') return visit(node.next, at);
            if (!fits(node.text, token)) return undefined;
            let depth = 0;
            for (let end = at; end < typed.length; end++) {
                const { text } = typed[end];
                if (depth === 0 && (text === ',' || text === ')' || text === ';')) return undefined;
                if (text === '(') depth++;
                if (text === ')') depth--;
                if (depth > 0) continue;
                const rest = end + 1 < typed.length ? visit(node.next, end + 1) : undefined;
                if (rest !== undefined) return rest;
            }
            return node.parameter;
        };
        return visit(this.first, 0);
    }

    private parse(close?: string): Piece[] {
        const pieces: Piece[] = [];
        const { label } = this;
        const parameter = (end: number) => {
            const text = label.slice(this.position, end);
            pieces.push({ kind: 'parameter', text, parameter: this.parameters.push([this.position, end]) - 1 });
            this.position = end;
        };
        while (this.position < label.length) {
            const char = label[this.position];
            const rest = label.slice(this.position);
            const word = /^\w[\w.]*(?:[~%&!#$`]+)?/.exec(rest)?.[0];
            if (char === close) {
                this.position++;
                break;
            }
            if (/\s/.test(char)) {
                this.position++;
            } else if (char === '[') {
                this.position++;
                const inner = this.parse(']');
                const last = inner[inner.length - 1];
                pieces.push({ kind: 'optional', text: last?.kind === 'literal' ? last.text : '', parameter: -1, inner });
            } else if (char === '{') {
                parameter(this.position + rest.indexOf('}') + 1);
            } else if (char === '"') {
                parameter(this.position + rest.indexOf('"', 1) + 1);
            } else if (word && !/^_?[A-Z][A-Z0-9_]+\$?$/.test(word)) {
                parameter(this.position + word.length);
            } else {
                const text = word ?? char;
                pieces.push({ kind: 'literal', text, parameter: -1 });
                this.position += text.length;
            }
        }
        return pieces;
    }

    private link(pieces: Piece[], next: Node | undefined): Node | undefined {
        for (const { inner, ...piece } of [...pieces].reverse()) {
            next = { ...piece, id: this.nodes++, next, inner: inner && this.link(inner, next) };
        }
        return next;
    }
}

/** Tells apart texts and numbers, where that's clear, and knows the words of a choice. */
function fits(parameter: string, token: Token): boolean {
    if (parameter.startsWith('{')) {
        const choices = parameter.slice(1, -1).split('|').map((choice) => choice.trim());
        const typed = token.text.toUpperCase();
        if (!choices.every((choice) => /^[A-Z_]/.test(choice))) return true;
        return choices.some((choice) => [choice, choice.replace(/^_/, '')].some((word) => word.toUpperCase().startsWith(typed)));
    }
    if (/^\w+\$$/.test(parameter)) return token.kind !== 'number';
    const isText = token.kind === 'string' || (token.kind === 'name' && token.text.endsWith('$'));
    return !(/[%&!#]$/.test(parameter) && isText);
}

export const readTemplates = (labels: string[]) => {
    const templates = new Map<string, Template[]>();
    for (const label of labels) {
        const template = new Template(label);
        templates.set(template.name, [...(templates.get(template.name) ?? []), template]);
    }
    return templates;
};

