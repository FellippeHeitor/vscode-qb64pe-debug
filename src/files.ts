// The files a program is made of. The compiler numbers the lines of $INCLUDE
// files after those of the main file, with other numbers each time that a file
// is included. This turns those numbers into files and lines, and back.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { ProgramSource, type Range } from './source.ts';
import type { IncludedFile, Symbols } from './symbols.ts';

export interface Location {
    file: string;
    source: ProgramSource;
    line: number;
    /** Which time the file is included, or undefined in the main file. */
    copy?: IncludedFile;
}

export class ProgramFiles {
    private readonly copies: IncludedFile[];
    private readonly sources = new Map<string, ProgramSource>();
    /** False if the compiler is too old to stop in $INCLUDE files. */
    readonly includes: boolean;
    private readonly stoppable?: Set<number>;

    constructor(
        readonly program: string,
        readonly main: ProgramSource,
        symbols?: Symbols,
    ) {
        this.copies = symbols?.files ?? [];
        this.includes = symbols?.files !== undefined;
        if (!symbols) return;
        this.stoppable = new Set(symbols.lines);
        main.stoppable = this.stoppable;
        for (const copy of this.copies) {
            const source = this.sourceOf(copy);
            source.stoppable ??= new Set();
            for (let line = 1; line <= copy.lineCount; line++) {
                if (this.stoppable.has(copy.firstLine + line - 1)) source.stoppable.add(line);
            }
        }
    }

    /** What to tell the program, which doesn't stop at higher numbers. */
    get lineCount(): number {
        const last = this.copies.at(-1);
        // with some room, as older programs don't check line numbers against it
        return last ? last.firstLine + last.lineCount - 1 : this.main.lines.length + 10;
    }

    /** The source of a file, if it's part of the program. */
    source(file: string | undefined): ProgramSource | undefined {
        if (samePath(file, this.program)) return this.main;
        const copy = this.copies.find((candidate) => samePath(file, candidate.path));
        return copy && this.sourceOf(copy);
    }

    /** All the numbers of a line that the program can stop at. */
    numbers(file: string, line: number): number[] {
        if (samePath(file, this.program)) return [line];
        return this.copies
            .filter((copy) => line <= copy.lineCount && samePath(file, copy.path))
            .map((copy) => copy.firstLine + line - 1)
            .filter((number) => this.stoppable?.has(number));
    }

    find(number: number): Location {
        const copy = this.copies.find(({ firstLine, lineCount }) => number >= firstLine && number < firstLine + lineCount);
        if (!copy) return { file: this.program, source: this.main, line: number };
        return { file: copy.path, source: this.sourceOf(copy), line: number - copy.firstLine + 1, copy };
    }

    /** Where to show a pause at this number. */
    locate(number: number, separators?: number): Range & { file: string } {
        const { file, source, line } = this.find(number);
        return { file, ...source.locate(line, separators) };
    }

    /** Variables that the procedure with this line gets from the main module with SHARED, in capitals. */
    sharedNames(number: number): Set<string> {
        const names = new Set<string>();
        for (;;) {
            const { source, line, copy } = this.find(number);
            for (const name of source.sharedNames(line)) names.add(name);
            // code included in the middle of a procedure belongs to it
            if (!copy || source.inProcedure(line)) return names;
            number = copy.includedAt;
        }
    }

    private sourceOf(copy: IncludedFile): ProgramSource {
        let source = this.sources.get(copy.path);
        if (!source) {
            let text = '';
            try {
                text = fs.readFileSync(copy.path, 'utf8');
            } catch {
                // deleted meanwhile
            }
            source = new ProgramSource(text);
            this.sources.set(copy.path, source);
        }
        return source;
    }
}

export function samePath(a: string | undefined, b: string): boolean {
    return a !== undefined && a !== '' && pathKey(a) === pathKey(b);
}

/** The same for all the ways of writing a file's path. */
export function pathKey(file: string): string {
    try {
        file = fs.realpathSync.native(file);
    } catch {
        file = path.resolve(file);
    }
    return process.platform === 'linux' ? file : file.toLowerCase();
}
