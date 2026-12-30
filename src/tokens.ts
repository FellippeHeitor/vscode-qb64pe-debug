// Splits a line of QB64 into words, numbers, texts and symbols.

export interface Token {
    kind: 'name' | 'number' | 'string' | 'symbol';
    text: string;
    start: number;
    end: number;
}

const PATTERN = /\s+|("[^"]*"?)|(&[HOB][0-9A-F]*|\.?\d[\w.]*)|(\$?[A-Z_][\w.]*(?:[~%&!#$`]+\d*)?)|./gis;

/** Stops at a comment, and says whether there was one. */
export function tokenize(text: string): { tokens: Token[]; comment: boolean } {
    const tokens: Token[] = [];
    for (const match of text.matchAll(PATTERN)) {
        const [part, string, number, name] = match;
        if (part === "'" || /^REM$/i.test(part)) return { tokens, comment: true };
        if (/^\s/.test(part)) continue;
        const kind = string ? 'string' : number ? 'number' : name ? 'name' : 'symbol';
        tokens.push({ kind, text: part, start: match.index, end: match.index + part.length });
    }
    return { tokens, comment: false };
}

/** In capitals, without the type suffix. */
export const plain = (name: string) => name.replace(/[~%&!#$`]+\d*$/, '').toUpperCase();
