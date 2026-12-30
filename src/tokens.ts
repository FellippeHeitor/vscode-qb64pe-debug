// Splits a line of QB64 into words, numbers, texts and symbols.

export interface Token {
    kind: 'name' | 'number' | 'string' | 'symbol';
    text: string;
    start: number;
    end: number;
}

const NUMBER_SUFFIX = String.raw`(?:~?(?:%%|&&|%&|[%&])|##?|!)?`;
const PATTERN = new RegExp(
    [
        String.raw`\s+`,
        String.raw`("[^"]*"?)`,
        String.raw`((?:&H[0-9A-F]+|&O[0-7]+|&B[01]+)(?:~?(?:%%|&&|%&|[%&]))?|(?:\d+\.?\d*|\.\d+)(?:[EDF][+-]?\d+)?${NUMBER_SUFFIX})`,
        String.raw`(\$?[A-Z_][\w.]*(?:[~%&!#$\x60]+\d*)?)`,
        '.',
    ].join('|'),
    'gis',
);

/** Stops at a comment, and says whether there was one. */
export function tokenize(text: string): { tokens: Token[]; comment: boolean } {
    const tokens: Token[] = [];
    for (const match of text.matchAll(PATTERN)) {
        const [part, string, number, name] = match;
        const start = match.index;
        if (part === "'" || /^REM$/i.test(part)) return { tokens, comment: true };
        if (/^\s/.test(part)) continue;
        // PRINT#1 isn't a name with a suffix
        const file = name && /^(PRINT|INPUT|WRITE|GET|PUT|SEEK|CLOSE|AS)(#)(\d*)$/i.exec(name);
        if (file) {
            const symbol = start + file[1].length;
            tokens.push({ kind: 'name', text: file[1], start, end: symbol }, { kind: 'symbol', text: '#', start: symbol, end: symbol + 1 });
            if (file[3]) tokens.push({ kind: 'number', text: file[3], start: symbol + 1, end: start + part.length });
            continue;
        }
        const kind = string ? 'string' : number ? 'number' : name ? 'name' : 'symbol';
        tokens.push({ kind, text: part, start, end: start + part.length });
    }
    return { tokens, comment: false };
}

/** In capitals, without the type suffix. */
export const plain = (name: string) => name.replace(/[~%&!#$`]+\d*$/, '').toUpperCase();
