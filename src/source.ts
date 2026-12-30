// What the adapter needs to know about the program's source text.

export interface Range {
    line: number;
    column: number;
    endLine: number;
    /** One past the last character. */
    endColumn: number;
}

/**
 * Finds the statement of a line that has the given number of separators (a
 * colon, THEN or ELSE) after its start. Port of FindStatement in QB64pe's
 * source/utilities/statement_position.bas. Returns 0-based [start, end).
 */
export function findStatement(text: string, separators: number): [number, number] | undefined {
    const found: { start: number; end: number; isThen: boolean }[] = [];
    let codeEnd = text.length;
    let previousWord = '';
    const token = /"[^"]*("|$)|'|:|[A-Za-z0-9_.$]+|[ \t]+|./gs;
    for (let match = token.exec(text); match; match = token.exec(text)) {
        const start = match.index;
        const part = match[0];
        if (part === "'") {
            codeEnd = start;
            break;
        }
        if (part === ':') {
            found.push({ start, end: start + 1, isThen: false });
            previousWord = '';
        } else if (/^[A-Za-z0-9_.$]/.test(part)) {
            const word = part.toUpperCase();
            if (word === 'REM') {
                codeEnd = start;
                break;
            }
            if (word === 'THEN' || (word === 'ELSE' && previousWord !== 'CASE')) {
                found.push({ start, end: start + part.length, isThen: word === 'THEN' });
            }
            previousWord = word;
        } else if (!/^[ \t]/.test(part)) {
            previousWord = '';
        }
    }

    // colons with nothing after them don't count
    for (;;) {
        codeEnd = text.slice(0, codeEnd).trimEnd().length;
        const last = found.at(-1);
        if (!last || text[last.start] !== ':' || last.end !== codeEnd) break;
        codeEnd--;
        found.pop();
    }

    const wanted = found.length - separators;
    if (wanted < 0 || separators < 0) return undefined;
    let start = wanted > 0 ? found[wanted - 1].end : 0;
    const next = found[wanted];
    let end = !next ? codeEnd : next.isThen ? next.end : next.start;
    while (start < end && /\s/.test(text[start])) start++;
    while (end > start && /\s/.test(text[end - 1])) end--;
    return end > start ? [start, end] : undefined;
}

export class ProgramSource {
    readonly lines: string[];
    /** Lines the compiler put a checkpoint on. Unknown until it has run. */
    stoppable?: Set<number>;
    private procedures: number[] = [];

    constructor(text: string) {
        this.lines = text.split(/\r\n|\r|\n/);
        let current = 0;
        let count = 0;
        let inLibrary = false;
        this.lines.forEach((line, index) => {
            if (/^\s*DECLARE\b.*\bLIBRARY\b/i.test(line)) inLibrary = true;
            else if (/^\s*END\s+DECLARE\b/i.test(line)) inLibrary = false;
            else if (!inLibrary && /^\s*(SUB|FUNCTION)\s+\w/i.test(line)) current = ++count;
            this.procedures[index] = current;
            if (/^\s*END\s+(SUB|FUNCTION)\b/i.test(line)) current = 0;
        });
    }

    get usesDebug(): boolean {
        return this.lines.some((line) => /^\s*\$DEBUG\b/i.test(line));
    }

    get usesConsole(): boolean {
        return this.lines.some((line) => /^\s*\$CONSOLE\b/i.test(line));
    }

    /** First physical line of the statement line that ends at this one. */
    firstLine(line: number): number {
        while (line > 1 && this.continues(line - 1)) line--;
        return line;
    }

    /** The compiler numbers a continued line by its last physical line. */
    lastLine(line: number): number {
        while (line < this.lines.length && this.continues(line)) line++;
        return line;
    }

    sameProcedure(a: number, b: number): boolean {
        return this.procedures[a - 1] === this.procedures[b - 1];
    }

    inProcedure(line: number): boolean {
        return (this.procedures[line - 1] ?? 0) > 0;
    }

    /** Variables a procedure gets from the main module with SHARED, in capitals. */
    sharedNames(line: number): Set<string> {
        const names = new Set<string>();
        this.lines.forEach((text, index) => {
            const shared = /^\s*SHARED\s+(?:AS\s+(?:_UNSIGNED\s+)?\w+\s+)?([^':]*)/i.exec(text);
            if (!shared || !this.sameProcedure(index + 1, line)) return;
            for (const part of shared[1].replace(/\([^)]*\)/g, '').split(',')) {
                const name = /^\s*([\w.]+)/.exec(part);
                if (name) names.add(name[1].toUpperCase());
            }
        });
        return names;
    }

    /**
     * Where a breakpoint asked for at this line stops, in the compiler's
     * numbering: the line itself, or the next one that has code.
     */
    stoppableLine(line: number): number | undefined {
        for (let candidate = this.lastLine(line); candidate <= this.lines.length; candidate++) {
            if (!this.stoppable || this.stoppable.has(candidate)) return candidate;
        }
        return undefined;
    }

    /** Where to show a pause at this line. */
    locate(line: number, separators?: number): Range {
        const first = this.firstLine(line);
        // join the physical lines, remembering where each one starts
        const starts: number[] = [];
        let whole = '';
        for (let number = first; number <= line; number++) {
            const text = this.lines[number - 1] ?? '';
            starts.push(whole.length);
            whole += number < line ? text.replace(/_\s*$/, '') : text;
        }
        const position = (offset: number): [number, number] => {
            let index = starts.length - 1;
            while (index > 0 && starts[index] > offset) index--;
            return [first + index, offset - starts[index] + 1];
        };
        const range = (separators !== undefined && findStatement(whole, separators)) || wholeLine(whole);
        const [startLine, column] = position(range[0]);
        const [endLine, lastColumn] = position(Math.max(range[0], range[1] - 1));
        return { line: startLine, column, endLine, endColumn: range[1] > range[0] ? lastColumn + 1 : column };
    }

    private continues(line: number): boolean {
        return /(^|\s)_\s*$/.test(this.lines[line - 1] ?? '');
    }
}

function wholeLine(text: string): [number, number] {
    const end = text.trimEnd().length;
    return [Math.min(text.length - text.trimStart().length, end), end];
}
