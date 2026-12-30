// Reads what the compiler prints about a program: the error it stopped at, and its warnings.

import * as path from 'node:path';

export interface Problem {
    file: string;
    /** 1-based. */
    line: number;
    message: string;
    severity: 'error' | 'warning';
    /** The name an unused variable has in the program, with its suffix. */
    unused?: string;
}

/** The compiler writes paths in small letters on Windows and macOS, and only the name of the file in warnings. */
export function readReport(log: string, program: string, includes: Iterable<string>): Problem[] {
    const files = [program, ...includes];
    const byPath = (name: string) => {
        const full = path.resolve(path.dirname(program), name.replace(/\\/g, path.sep));
        return files.find((file) => file === full) ?? files.find((file) => file.toLowerCase() === full.toLowerCase()) ?? full;
    };
    const byName = (name: string) => files.find((file) => path.basename(file).toLowerCase() === path.basename(name).toLowerCase()) ?? program;

    const problems: Problem[] = [];
    const lines = log.replace(/\x1b\[[\d;]*m/g, '').split(/\r?\n/);
    lines.forEach((text, index) => {
        const warning = /^(.+?):(\d+): warning: (.*)$/.exec(text);
        if (warning) {
            const [, name, line, message] = warning;
            // only true in the compiler's own IDE
            if (/^\$DEBUG features only work/i.test(message)) return;
            const detail = /^\s+(\S.*)$/.exec(lines[index + 1] ?? '')?.[1].trim().replace(/\s+/g, ' ');
            const unused = /^unused variable/i.test(message) ? /^[^\s(]+/.exec(detail ?? '')?.[0] : undefined;
            problems.push({
                file: byName(name),
                line: Math.max(1, Number(line)),
                message: detail ? `${message}: ${detail}` : message,
                severity: 'warning',
                unused,
            });
            return;
        }
        const error = /^LINE (\d+):/.exec(text);
        if (!error) return;
        let cause = index;
        while (cause > 0 && !lines[cause].startsWith('Caused by (or after):')) cause--;
        const message = (cause > 0 ? lines[cause - 1] : '').replace(/\x01/g, '').trim();
        const place = /^(.*?) in line (\d+) of (.+?) (auto-)?included( \(through .*\))?$/.exec(message);
        // QB64pe's own files come last: what's found there began at the line of the program
        const inProgram = !place || place[4] !== undefined;
        problems.push({
            file: inProgram ? program : byPath(place[3]),
            line: Math.max(1, Number(inProgram ? error[1] : place[2])),
            message: (place ? place[1] : message) || 'The compiler stopped here.',
            severity: 'error',
        });
    });
    return problems;
}
