import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { check, compile } from '../src/compiler.ts';
import { readReport } from '../src/report.ts';

const compiler = process.env.QB64PE ?? path.join(os.homedir(), 'git/QB64pe/qb64pe_includes');
const PROGRAM = '/P/Main.bas';
const read = (log: string) =>
    readReport(log, PROGRAM, ['/P/Lib/Inner.bi']).map(({ file, line, severity, message, unused }) => [file, line, severity, message, unused]);

test('errors are placed in the file they are in', () => {
    const error = (message: string, line: number) => `\n${message}\nCaused by (or after):X = = 2\nLINE ${line}:x = = 2\n`;
    assert.deepEqual(read(error('Syntax error', 2)), [[PROGRAM, 2, 'error', 'Syntax error', undefined]]);
    assert.deepEqual(read(error('Bad in line 3 of /p/lib/inner.bi included', 2)), [['/P/Lib/Inner.bi', 3, 'error', 'Bad', undefined]]);
    assert.deepEqual(read(error('Bad in line 3 of /p/lib/inner.bi included (through /p/lib/outer.bi)', 2)), [['/P/Lib/Inner.bi', 3, 'error', 'Bad', undefined]]);
    assert.deepEqual(read(error('IF without END IF in line 3 of internal\\support\\vwatch\\vwatch.bm auto-included', 4)), [
        [PROGRAM, 4, 'error', 'IF without END IF', undefined],
    ]);
});

test('warnings are read, but not the one about the IDE', () => {
    const log = 'Main.bas:2: warning: $DEBUG features only work from the IDE\nMain.bas:4: warning: Unused variable\n    two$       STRING\ninner.bi:1: warning: Unused variable\n    list&()   LONG\n';
    assert.deepEqual(read(log), [
        [PROGRAM, 4, 'warning', 'Unused variable: two$ STRING', 'two$'],
        ['/P/Lib/Inner.bi', 1, 'warning', 'Unused variable: list&() LONG', 'list&'],
    ]);
    assert.deepEqual(read(''), []);
});

test('a program is checked without building it, and a build goes first', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'qb64pe-'));
    try {
        fs.mkdirSync(path.join(folder, 'Lib'));
        const inner = path.join(folder, 'Lib/Inner.bi');
        const program = path.join(folder, 'main.bas');
        const good = path.join(folder, 'good.bas');
        fs.writeFileSync(inner, 'Print 1\n\ny = = 3\n');
        fs.writeFileSync(program, "Print 1\n'$Include:'Lib/Inner.bi'\n");
        fs.writeFileSync(good, 'Dim unused As Long\nSystem\n');
        const signal = new AbortController().signal;
        const problems = async (file: string) =>
            readReport((await check(compiler, file, signal))!, file, [inner]).map(({ file, line, severity }) => [file, line, severity]);
        assert.deepEqual(await problems(program), [[inner, 3, 'error']]);
        const before = fs.readdirSync(path.dirname(compiler)).sort();
        const checked = problems(good);
        const cancelled = check(compiler, good, AbortSignal.abort());
        await new Promise((resolve) => setTimeout(resolve, 50));
        const output = path.join(folder, 'good');
        const built = await compile({ compiler, program: good, output, args: [] }, signal);
        assert.ok(built.ok, built.log);
        assert.deepEqual(await checked, [[good, 1, 'warning']]);
        assert.equal(await cancelled, undefined);
        assert.deepEqual(fs.readdirSync(path.dirname(compiler)).sort(), before);
    } finally {
        fs.rmSync(folder, { recursive: true });
    }
});
