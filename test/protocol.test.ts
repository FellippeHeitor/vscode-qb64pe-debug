// Talks to a program directly, for what the adapter never asks.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { compile } from '../src/compiler.ts';
import { ProgramLink, type Place, type Stop } from '../src/protocol.ts';
import { startCaptured } from '../src/target.ts';
import { compiler, programs } from './client.ts';

test('the program says why it refuses a request', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'qb64pe-debug-refused-'));
    const output = path.join(folder, 'basic');
    const built = await compile({ compiler, program: path.join(programs, 'basic.bas'), output, args: [] }, new AbortController().signal);
    assert.ok(built.ok, built.log);
    const link = new ProgramLink();
    const port = await link.listen();
    const accepted = link.accept(20_000);
    const target = startCaptured(output, [], { QB64DEBUGPORT: String(port) }, () => undefined);
    try {
        await accepted;
        const stopped = new Promise<Stop>((resolve) => link.once('stop', resolve));
        link.handshake({ lineCount: 100, breakpoints: [], paused: true });
        await stopped;
        const place: Place = { scope: '', slot: 0, indexes: [], elementSize: 0, member: false, offset: 0, size: 4, type: 'LONG' };
        const started = Date.now();
        await assert.rejects(link.read({ ...place, scope: 'SUB_OTHER' }), { message: "(the variable isn't in the current procedure)" });
        await assert.rejects(link.read({ ...place, size: 0 }), { message: '(the value has no size)' });
        await assert.rejects(link.bounds('SUB_OTHER', 0, 1), { message: "(the variable isn't in the current procedure)" });
        assert.ok(Date.now() - started < 1500, 'it waited for the timeout');
        assert.equal((await link.read(place)).length, 4);
    } finally {
        target.kill();
        link.dispose();
        await target.exited;
        fs.rmSync(folder, { recursive: true, force: true });
    }
});
