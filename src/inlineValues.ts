// Finds what to show the value of next to the code while paused.

import { ProgramSource } from './source.ts';
import { plain, tokenize, type Token } from './tokens.ts';

export interface Candidate {
    /** 1-based, like the column. */
    line: number;
    column: number;
    endColumn: number;
    /** May not be a variable: only the program knows. */
    expression: string;
}

const DECLARATION = /^\s*(DIM|REDIM|SHARED|STATIC|COMMON|SUB|FUNCTION)\b/i;
const NOT_CODE = /^\s*(DATA|DECLARE|CONST|\$\w+)\b/i;

/**
 * Names, elements and members in the lines from first to last, which belong to
 * the procedure of the paused line and don't come after it.
 */
export function findCandidates(text: string, first: number, last: number, paused: number): Candidate[] {
    const source = new ProgramSource(text);
    const candidates: Candidate[] = [];
    let block: string | undefined;
    source.lines.slice(0, Math.min(last, paused)).forEach((content, index) => {
        const line = index + 1;
        // the members of a TYPE aren't variables
        const opened = /^\s*(?:(TYPE)\s+\w|(DECLARE)\b.*\bLIBRARY\b)/i.exec(content);
        if (opened) block = (opened[1] ?? opened[2]).toUpperCase();
        const inBlock = block !== undefined;
        if (block && new RegExp(`^\\s*END\\s+${block}\\b`, 'i').test(content)) block = undefined;
        if (inBlock || line < first || !source.sameProcedure(line, paused) || NOT_CODE.test(content)) return;

        const seen = new Set<string>();
        const add = (tokens: Token[]) => {
            const [start, end] = [tokens[0].start, tokens[tokens.length - 1].end];
            const expression = content.slice(start, end);
            const key = expression.replace(/\s/g, '').toUpperCase();
            if (seen.has(key)) return;
            seen.add(key);
            candidates.push({ line, column: start + 1, endColumn: end + 1, expression });
        };
        const { tokens } = tokenize(content);
        const declares = DECLARATION.test(content);
        tokens.forEach((token, position) => {
            const previous = tokens[position - 1];
            if (token.kind !== 'name' || token.text === '_' || token.text.startsWith('$')) return;
            // a type, or a member that comes after an index
            if (previous && (/^AS$/i.test(previous.text) || previous.text === '.')) return;
            const end = pathEnd(tokens, position);
            if (end === undefined) return;
            // in a declaration the parentheses hold bounds or parameters
            if (declares && end > position + 1) return;
            add(tokens.slice(position, end));
        });
    });
    return candidates;
}

/** Where team(i).at.x ends, given where it starts. Undefined if it's cut short. */
function pathEnd(tokens: Token[], position: number): number | undefined {
    let end = position + 1;
    // these take a parenthesis without being arrays
    if (/^(AND|OR|XOR|NOT|MOD|IF|ELSEIF|WHILE|UNTIL|PRINT|TO|STEP|CASE|THEN|ELSE|EQV|IMP)$/.test(plain(tokens[position].text))) {
        return undefined;
    }
    while (end < tokens.length) {
        if (tokens[end].text === '(') {
            let depth = 0;
            do {
                if (tokens[end].text === '(') depth++;
                if (tokens[end].text === ')') depth--;
                end++;
            } while (depth > 0 && end < tokens.length);
            if (depth > 0) return undefined;
        } else if (tokens[end].text === '.' && tokens[end + 1]?.kind === 'name') {
            end += 2;
        } else {
            break;
        }
    }
    return end;
}
