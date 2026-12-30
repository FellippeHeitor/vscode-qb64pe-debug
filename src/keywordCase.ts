// Finds the keywords that aren't written the way they should be.

import { constants, keywords } from './keywords.ts';
import { tokenize, type Token } from './tokens.ts';

export type Style = 'CamelCase' | 'UPPERCASE' | 'lowercase';

export interface Correction {
    /** 0-based, like the columns. */
    line: number;
    start: number;
    end: number;
    text: string;
}

const spelling = new Map(keywords.map((word) => [word.toUpperCase(), word]));
const fixed = new Map(constants.map((word) => [word.toUpperCase(), word]));

const NEVER = /(?!)/;

/** Names a program can give its variables: keywords only after these words of the statement. */
const CONTEXT: Record<string, RegExp> = {
    ABSOLUTE: /^CALL$/,
    CDECL: /^DECLARE /,
    CUSTOMTYPE: /^DECLARE$/,
    DYNAMIC: /^DECLARE$/,
    FREE: /^(ON )?TIMER \(.*\)$/,
    INTERRUPT: /^CALL$/,
    INTERRUPTX: /^(CALL)?$/,
    LIBRARY: /^DECLARE( (STATIC|DYNAMIC|CUSTOMTYPE))*$/,
    ONLY: NEVER,
    SIGNAL: /^ON$/,
    SMOOTH: NEVER,
    STRETCH: NEVER,
};
/** What can follow the colon of a metacommand. */
const VALUES = /^(CONSOLE|ONLY|ON|OFF|STRETCH|SMOOTH|MIDI|HTTP)$/;
const TYPE = /^(_BIT|_BYTE|INTEGER|LONG|_INTEGER64|_OFFSET|_UNSIGNED|SINGLE|DOUBLE|_FLOAT|STRING|_MEM)$/;
const DECLARATION = /^(DIM|REDIM|STATIC|SHARED|COMMON|CONST)$/;
const IN_COMMENT = /^\s*(?:'|REM\b)\s*(\$(?:INCLUDE|DYNAMIC|STATIC|FORMAT))\b/i;

/** Corrects the lines from first to last, both 0-based. */
export function findCorrections(lines: readonly string[], first: number, last: number, style: Style): Correction[] {
    const write = (word: string) => (style === 'UPPERCASE' ? word.toUpperCase() : style === 'lowercase' ? word.toLowerCase() : word);
    const corrections: Correction[] = [];
    const continues = (line: number) => /(^|\s)_\s*$/.test(lines[line] ?? '');
    let begin = first;
    while (begin > 0 && continues(begin - 1)) begin--;

    let statement = new Statement();
    for (let line = begin; line <= Math.min(last, lines.length - 1); line++) {
        const text = lines[line];
        const correct = (start: number, end: number, word: string) => {
            if (line >= first && text.slice(start, end) !== word) corrections.push({ line, start, end, text: word });
        };
        if (line > begin && !continues(line - 1)) statement = new Statement();
        const { tokens, comment } = tokenize(text);
        for (const [index, token] of tokens.entries()) {
            const word = statement.keyword(token, tokens[index + 1]);
            if (word === undefined) continue;
            const upper = word.toUpperCase();
            // the values of metacommands and the B or BF of LINE aren't in the list
            const known = spelling.get(upper) ?? (upper.length > 2 ? word[0].toUpperCase() + word.slice(1).toLowerCase() : upper);
            const constant = fixed.get(upper) ?? (upper.startsWith('_GL_') ? upper : undefined);
            correct(token.start, token.start + word.length, constant ?? write(known));
        }
        if (comment) {
            const from = tokens.length > 0 ? tokens[tokens.length - 1].end : 0;
            const rest = text.slice(from);
            const rem = /^(\s*)REM\b/i.exec(rest);
            if (rem) correct(from + rem[1].length, from + rem[0].length, write('Rem'));
            const meta = IN_COMMENT.exec(rest);
            if (meta) correct(from + meta[0].length - meta[1].length, from + meta[0].length, write(spelling.get(meta[1].toUpperCase())!));
        }
    }
    return corrections;
}

/** Tells which words of a statement are keywords, as they come. */
class Statement {
    private words: string[] = [];

    /** The part of the token that is a keyword, if any. */
    keyword(token: Token, next?: Token): string | undefined {
        const { words } = this;
        const upper = token.text.toUpperCase();
        const previous = words[words.length - 1];
        const meta = words[0]?.startsWith('$');
        if ((upper === ':' && !meta) || (words[0] === 'DATA' && upper !== ':')) {
            if (upper === ':') this.words = [];
            return undefined;
        }
        if (upper === '_') return undefined;
        words.push(upper);
        if (token.kind !== 'name') return undefined;
        if (meta) return this.inMetacommand(token.text, upper, previous);

        // PRINT#1
        const word = /^(PRINT|INPUT|WRITE|GET|PUT|SEEK|CLOSE)#\d*$/i.exec(token.text) ? token.text.replace(/#.*/, '') : token.text;
        const key = word.toUpperCase();
        if (/^BF?$/.test(key) && words[0] === 'LINE') {
            // LINE (1, 2)-(3, 4), color, BF
            let depth = 0;
            let commas = 0;
            for (const text of words) {
                if (text === '(') depth++;
                else if (text === ')') depth--;
                else if (text === ',' && depth === 0) commas++;
            }
            return previous === ',' && commas === 2 ? word : undefined;
        }
        if (!spelling.has(key) && !fixed.has(key) && !key.startsWith('_GL_')) return undefined;
        // a member after an index, or the name of a procedure
        if (previous === '.' || ((previous === 'SUB' || previous === 'FUNCTION') && !/^(END|EXIT)$/.test(words[0]))) return undefined;
        // the members of a TYPE: len AS LONG len, pos, and below len AS LONG
        if (words[0] === 'AS' && !/^(AS|TO|_.*)$/.test(key) && !TYPE.test(key)) return undefined;
        if (words.length === 1 && next?.text.toUpperCase() === 'AS' && !DECLARATION.test(key)) return undefined;
        const context = CONTEXT[key];
        if (context && !context.test(words.slice(0, -1).join(' '))) return undefined;
        if (key === 'THEN' || key === 'ELSE') this.words = [];
        return word;
    }

    private inMetacommand(word: string, upper: string, previous: string): string | undefined {
        if (this.words.length === 2 && this.words[0] === '$END' && upper === 'IF') return word;
        if (/^\$(IF|ELSEIF)$/.test(this.words[0])) return upper === 'THEN' ? word : undefined;
        return this.words.length === 3 && previous === ':' && VALUES.test(upper) ? word : undefined;
    }
}
