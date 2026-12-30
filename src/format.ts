// Finds what isn't written the way it should be: keywords, names and spaces, as in the QB64pe IDE.

import { constants, keywords } from './keywords.ts';
import type { ProgramNames } from './names.ts';
import { tokenize, type Token } from './tokens.ts';

export type Style = 'CamelCase' | 'UPPERCASE' | 'lowercase';

export interface Options {
    keywords: Style;
    /** Corrects the spaces between words. */
    spacing?: boolean;
    /** Writes the program's names as they were declared. */
    names?: ProgramNames;
}

export interface Correction {
    /** 0-based, like the columns. */
    line: number;
    start: number;
    end: number;
    text: string;
}

const spelling = new Map(keywords.map((word) => [word.toUpperCase(), word]));
const fixed = new Map(constants.map((word) => [word.toUpperCase(), word]));

export const isKeyword = (word: string) => spelling.has(word.toUpperCase()) || fixed.has(word.toUpperCase());

/** A keyword in the chosen style. Constants such as _TRUE are always the same. */
export function spell(word: string, style: Style): string {
    if (fixed.has(word.toUpperCase())) return fixed.get(word.toUpperCase())!;
    return style === 'UPPERCASE' ? word.toUpperCase() : style === 'lowercase' ? word.toLowerCase() : word;
}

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
export function findCorrections(lines: readonly string[], first: number, last: number, options: Options): Correction[] {
    const { keywords: style, names } = options;
    const write = (word: string) => (style === 'UPPERCASE' ? word.toUpperCase() : style === 'lowercase' ? word.toLowerCase() : word);
    const corrections: Correction[] = [];
    const continues = (line: number) => /(^|\s)_\s*$/.test(lines[line] ?? '');
    let begin = first;
    while (begin > 0 && continues(begin - 1)) begin--;
    /** First line of the procedure that the line is in, if any. */
    let procedure = names && procedureAt(lines, begin);
    let inType = names !== undefined && isInType(lines, begin);

    let statement = new Statement(names);
    for (let line = begin; line <= Math.min(last, lines.length - 1); line++) {
        const text = lines[line];
        const correct = (start: number, end: number, word: string) => {
            if (line >= first && text.slice(start, end) !== word) corrections.push({ line, start, end, text: word });
        };
        if (line > begin && !continues(line - 1)) statement = new Statement(names);
        if (names && STARTS.test(text)) procedure = line;
        if (names && /^\s*END\s+TYPE\b/i.test(text)) inType = false;
        const { tokens, comment } = tokenize(text);
        const spelled = names?.spell(tokens, names.scopeAt(procedure), inType);
        for (const [index, token] of tokens.entries()) {
            const next = tokens[index + 1];
            const space = options.spacing ? statement.space(tokens, index) : undefined;
            const isLabel = index === 0 && next?.text === ':' && !names?.isSub(token.text);
            const isTarget = /^(GOTO|GOSUB|RESTORE|RESUME)$/i.test(tokens[index - 1]?.text ?? '');
            const free = statement.isCode();
            const word = statement.keyword(token, next);
            if (index > 0 && space !== undefined) correct(tokens[index - 1].end, token.start, space);
            if (word !== undefined) {
                const upper = word.toUpperCase();
                // the values of metacommands and the B or BF of LINE aren't in the list
                const known = spelling.get(upper) ?? (upper.length > 2 ? word[0].toUpperCase() + word.slice(1).toLowerCase() : upper);
                const constant = fixed.get(upper) ?? (upper.startsWith('_GL_') ? upper : undefined);
                correct(token.start, token.start + word.length, constant ?? write(known));
            } else if (token.text === '?' && free) {
                correct(token.start, token.end, write('Print'));
            } else if (free && !isLabel && !isTarget) {
                const name = spelled?.get(token);
                if (name !== undefined) correct(token.start, token.end, name);
            }
        }
        const from = tokens.length > 0 ? tokens[tokens.length - 1].end : 0;
        if (comment) {
            const rest = text.slice(from);
            if (options.spacing && from > 0 && statement.isCode() && /^\S/.test(rest)) correct(from, from, ' ');
            const rem = /^(\s*)REM\b/i.exec(rest);
            if (rem) correct(from + rem[1].length, from + rem[0].length, write('Rem'));
            const meta = IN_COMMENT.exec(rest);
            if (meta) correct(from + meta[0].length - meta[1].length, from + meta[0].length, write(spelling.get(meta[1].toUpperCase())!));
        }
        if (names && ENDS.test(text)) procedure = undefined;
        if (names && /^\s*TYPE\s+\w/i.test(text)) inType = true;
    }
    return corrections;
}

const STARTS = /^\s*(SUB|FUNCTION)\s+\w/i;
const ENDS = /^\s*END\s+(SUB|FUNCTION)\b/i;

/** First line of the procedure that a line is in, but not of one that starts there. */
export function procedureAt(lines: readonly string[], line: number): number | undefined {
    for (let above = line - 1; above >= 0; above--) {
        if (ENDS.test(lines[above])) return undefined;
        if (STARTS.test(lines[above])) return above;
    }
    return undefined;
}

export function isInType(lines: readonly string[], line: number): boolean {
    for (let above = line - 1; above >= 0; above--) {
        const found = /^\s*(?:(TYPE)\s+\w|END\s+TYPE\b|(?:END\s+)?(?:SUB|FUNCTION)\b)/i.exec(lines[above]);
        if (found) return found[1] !== undefined;
    }
    return false;
}

/** These aren't functions, so a parenthesis after them is apart, and a sign isn't an operation. */
const NOT_VALUES =
    /^(AND|OR|XOR|EQV|IMP|NOT|MOD|IS|_ANDALSO|_ORELSE|_NEGATE|IF|ELSEIF|THEN|ELSE|WHILE|UNTIL|CASE|EVERYCASE|TO|STEP|USING|AS|SUB|FUNCTION|RETURN|LET)$/;
/** Statements with (1, 2)-(3, 4). */
const AREAS = /^(LINE|GET|PUT|VIEW|WINDOW|_PUTIMAGE|_MAPTRIANGLE|_WINDOWSIZELIMIT)$/;
/** DEFINT A-Z. */
const RANGES = /^(DEFINT|DEFLNG|DEFSNG|DEFDBL|DEFSTR|_DEFINE)$/;

/** Tells which words of a statement are keywords, and the spaces between them, as they come. */
class Statement {
    private words: string[] = [];
    private depth = 0;
    /** Outside of parentheses. */
    private commas = 0;
    /** The last word is the sign of a number, or the dash of (1, 2)-(3, 4). */
    private joined = false;

    constructor(private readonly names?: ProgramNames) {}

    /** Neither DATA nor a metacommand, whose words are something else. */
    isCode(): boolean {
        return this.words[0] !== 'DATA' && !this.words[0]?.startsWith('$');
    }

    /** What goes before a token, to be asked before it's given to keyword. Undefined to leave it as it is. */
    space(tokens: readonly Token[], index: number): string | undefined {
        const token = tokens[index];
        const previous = tokens[index - 1];
        const { words, joined } = this;
        const text = token.text.toUpperCase();
        const before = previous?.text.toUpperCase();
        const first = words.length === 1;
        const isSign = text === '-' || text === '+';
        const afterValue =
            words.length > 0 &&
            !first &&
            (previous ? previous.kind !== 'symbol' || before === ')' : true) &&
            !NOT_VALUES.test(before ?? words[words.length - 1] ?? '');
        const isDash =
            text === '-' &&
            before === ')' &&
            this.depth === 0 &&
            AREAS.test(words[0] ?? '') &&
            (this.commas === 0 || words[0].startsWith('_')) &&
            /^(\(|STEP)$/i.test(tokens[index + 1]?.text ?? '');
        this.joined = isDash || (isSign && !afterValue);

        if (!previous || !this.isCode() || (text !== '_' && token.kind === 'symbol' && !/^[-+*/\\^=<>(),;:.#?]$/.test(text))) return undefined;
        if (text === '_' || before === ':') return before === ':' && text === ':' ? '' : ' ';
        if (text === ':' || text === ')' || before === '(' || text === '.' || before === '.' || before === '#') return '';
        if (previous.kind === 'symbol' && !/^[-+*/\\^=<>),;?]$/.test(before!)) return undefined;
        if (isDash) return '';
        if (RANGES.test(words[0] ?? '') && (text === '-' || before === '-')) return '';
        // 5x: it may be a number that isn't finished
        if (previous.kind === 'number' && token.kind === 'name' && previous.end === token.start && !spelling.has(text)) return undefined;
        if (text === ';' && before === 'INPUT' && words[0] === 'LINE') return ' ';
        if (text === ',' || text === ';') return (first && previous.kind !== 'symbol') || before === ',' || before === '?' ? ' ' : '';
        if (joined) return '';
        // <= and the like
        if (/^[<>=]$/.test(text) && /^[<>=]$/.test(before!)) return '';
        if (text !== '(') return ' ';
        if (previous.kind !== 'name') return ' ';
        if (/^(SUB|FUNCTION)$/.test(words[words.length - 2] ?? '')) return ' ';
        if (before === 'STEP') return words[0] === 'FOR' ? ' ' : '';
        if (NOT_VALUES.test(before!)) return ' ';
        return first && this.isCall(tokens, index) ? ' ' : '';
    }

    /** The parenthesis after the first word begins an argument: it's not an array, KEY(1) ON or MID$(a$, 1) = b$. */
    private isCall(tokens: readonly Token[], open: number): boolean {
        const name = tokens[open - 1].text;
        if (/^PRINT$/i.test(name) || this.names?.isSub(name)) return true;
        let depth = 0;
        for (let index = open; index < tokens.length; index++) {
            if (tokens[index].text === '(') depth++;
            if (tokens[index].text === ')' && --depth === 0) return !/^([=.]|ON|OFF|STOP|FREE|AS|_DYNAMIC|_STATIC|_RETAIN)$/i.test(tokens[index + 1]?.text ?? '');
        }
        // it goes on in the next line
        return spelling.has(name.toUpperCase());
    }

    /** The part of the token that is a keyword, if any. */
    keyword(token: Token, next?: Token): string | undefined {
        const { words } = this;
        const upper = token.text.toUpperCase();
        const previous = words[words.length - 1];
        const meta = words[0]?.startsWith('$');
        if ((upper === ':' && !meta) || (words[0] === 'DATA' && upper !== ':')) {
            if (upper === ':') this.reset();
            return undefined;
        }
        if (upper === '_') return undefined;
        // a line number
        if (words.length === 0 && token.kind === 'number') return undefined;
        words.push(upper);
        if (upper === '(') this.depth++;
        if (upper === ')') this.depth--;
        if (upper === ',' && this.depth === 0) this.commas++;
        if (token.kind !== 'name') return undefined;
        if (meta) return this.inMetacommand(token.text, upper, previous);

        // LINE (1, 2)-(3, 4), color, BF
        if (/^BF?$/.test(upper) && words[0] === 'LINE') return previous === ',' && this.commas === 2 ? token.text : undefined;
        if (!spelling.has(upper) && !fixed.has(upper) && !upper.startsWith('_GL_')) return undefined;
        // a member after an index, or the name of a procedure
        if (previous === '.' || ((previous === 'SUB' || previous === 'FUNCTION') && !/^(END|EXIT)$/.test(words[0]))) return undefined;
        // the members of a TYPE: AS LONG len, pos, and below len AS LONG
        if (words[0] === 'AS' && !/^(AS|TO|_.*)$/.test(upper) && !TYPE.test(upper)) return undefined;
        if (words.length === 1 && next?.text.toUpperCase() === 'AS' && !DECLARATION.test(upper)) return undefined;
        const context = CONTEXT[upper];
        if (context && !context.test(words.slice(0, -1).join(' '))) return undefined;
        if (upper === 'THEN' || upper === 'ELSE') this.reset();
        return token.text;
    }

    private reset(): void {
        this.words = [];
        this.depth = 0;
        this.commas = 0;
    }

    private inMetacommand(word: string, upper: string, previous: string): string | undefined {
        if (this.words.length === 2 && this.words[0] === '$END' && upper === 'IF') return word;
        if (/^\$(IF|ELSEIF)$/.test(this.words[0])) return upper === 'THEN' ? word : undefined;
        return this.words.length === 3 && previous === ':' && VALUES.test(upper) ? word : undefined;
    }
}
