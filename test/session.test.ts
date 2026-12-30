import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, test } from 'node:test';
import { Client, programs, sleep, text } from './client.ts';

let client: Client;
const open = (file: string) => (client = new Client(file));
afterEach(() => client.close());

test('steps in, over and out, with the call stack', async () => {
    const c = open('basic.bas');
    assert.equal((await c.launch({ stopOnEntry: true })).success, true);
    assert.equal((await c.stop()).at, 'entry 3');
    assert.equal(await c.do('next'), 'step 4');
    assert.equal(await c.do('next'), 'step 5');
    const refused = await c.request('stepOut', { threadId: 1 }, true);
    assert.match(text(refused), /main module/);
    assert.equal(await c.do('next'), 'step 6');
    assert.equal(await c.do('stepIn'), 'step 7');
    await c.request('stepIn', { threadId: 1 });
    const inside = await c.stop();
    assert.deepEqual(inside.frames.map((f) => `${f.name} ${f.line}`), ['SUB DoIt 14', 'Main module 7']);
    assert.equal(await c.do('stepOut'), 'step 8');
    await c.request('continue', { threadId: 1 });
    assert.equal((await c.event('exited')).body.exitCode, 0);
    await c.event('terminated');
    assert.match(c.output('stdout'), /end 4 b/);
});

test('breakpoints before, while running and while paused', async () => {
    const c = open('multiline.bas');
    await c.launch();
    await sleep(500);
    await c.setBreakpoints([6]);
    assert.equal((await c.stop()).at, 'breakpoint 6');
    await c.setBreakpoints([7]);
    assert.equal(await c.do('continue'), 'breakpoint 7');
    await c.setBreakpoints([]);
    await c.request('continue', { threadId: 1 });
    await sleep(300);
    assert.equal(c.events.some((e) => e.event === 'stopped'), false);
    assert.match(await c.do('pause'), /^pause [678]$/);
});

test('breakpoints move to code, or are marked as unusable', async () => {
    // the second time, the compiler finds its generated code up to date
    await open('statements.bas').launch({ stopOnEntry: true });
    await client.close();
    const c = open('statements.bas');
    await c.launch({}, [3, 7, 13]);
    const changed = [];
    for (let i = 0; i < 3; i++) changed.push((await c.event('breakpoint')).body.breakpoint);
    assert.deepEqual(changed.map((b) => [b.verified, b.line]), [[true, 4], [true, 7], [false, 13]]);
    assert.equal((await c.stop()).at, 'breakpoint 4');
    assert.equal(await c.do('continue'), 'breakpoint 7');
    const [included] = await c.setBreakpoints([1], path.join(programs, 'inc.bi'));
    assert.equal(included.verified, false);
});

test('statements of a line are highlighted one by one, and STOP pauses', async () => {
    const c = open('statements.bas');
    await c.launch({}, [6]);
    const seen = [];
    let { frames } = await c.stop();
    for (let i = 0; i < 5; i++) {
        seen.push(`${frames[0].line}:${frames[0].column}-${frames[0].endLine}:${frames[0].endColumn}`);
        await c.request('stepIn', { threadId: 1 });
        ({ frames } = await c.stop());
    }
    assert.deepEqual(seen, ['6:1-6:6', '6:8-6:13', '6:15-6:28', '6:29-6:34', '7:1-9:6']);
    await c.request('continue', { threadId: 1 });
    const stop = await c.stop();
    assert.equal(stop.event.body.description, 'Paused on STOP');
});

test('jumps to another line of the same procedure', async () => {
    const c = open('basic.bas');
    await c.launch({}, [9]);
    await c.stop();
    const targets = async (line: number) => (await c.request('gotoTargets', { source: { path: c.program }, line })).targets;
    assert.deepEqual(await targets(15), []);
    const [target] = await targets(5);
    assert.equal(await c.do('goto', { targetId: target.id }), 'goto 5');
    assert.equal(await c.do('next'), 'step 6');
});

test('an unhandled error pauses with its text, then the program goes on', async () => {
    const c = open('unhandled.bas');
    await c.launch();
    const stop = await c.stop();
    assert.equal(stop.at, 'exception 17');
    assert.deepEqual(stop.frames.map((f) => f.name), ['SUB Bad', 'Main module']);
    const info = await c.request('exceptionInfo', { threadId: 1 });
    assert.match(info.exceptionId, /Illegal function call/i);
    assert.match(text(await c.request('goto', { threadId: 1, targetId: 18 }, true)), /after an error/);
    assert.equal(await c.do('continue'), 'exception 9');
    await c.request('continue', { threadId: 1 });
    await c.event('terminated');
    assert.match(c.output('stdout'), /end 9/);
});

test('errors handled by the program do not pause it', async () => {
    const c = open('handled.bas');
    await c.launch();
    await c.event('terminated');
    assert.match(c.output('stdout'), /survived 2/);
});

test('compiler errors are reported at their line', async () => {
    const c = open('broken.bas');
    const response = await c.launch();
    assert.equal(response.success, false);
    assert.match(text(response), /line 4: Expected variable/);
    assert.ok(c.events.some((e) => e.event === 'output' && e.body.line === 4));
    await c.event('terminated');
});

test('a program without $DEBUG only runs without debugging', async () => {
    assert.match(text(await open('nodebug.bas').launch()), /no \$DEBUG/);
    await client.close();
    const c = open('nodebug.bas');
    await c.launch({ noDebug: true, args: ['two words'] });
    assert.equal((await c.event('exited')).body.exitCode, 3);
    assert.match(c.output('stdout'), /ran.*two words/);
});

test('runs in a terminal, with input', async () => {
    const c = open('input.bas');
    await c.launch({ console: 'auto' }, [4]);
    await sleep(500);
    await c.request('pause', { threadId: 1 });
    c.terminal!.stdin!.write('Ann\n');
    assert.match((await c.stop()).at, / 4$/);
    assert.match(c.output('console'), /waiting for input/);
    await c.request('continue', { threadId: 1 });
    assert.equal((await c.event('exited')).body.exitCode, 0);
    assert.match(c.terminalOutput, /hello Ann/);
});

test('stopping kills the program in a terminal', async () => {
    const c = open('multiline.bas');
    await c.launch({ console: 'integratedTerminal' }, [6]);
    await c.stop();
    const ended = new Promise((resolve) => c.terminal!.on('exit', resolve));
    await c.request('disconnect', { terminateDebuggee: true });
    await ended;
    assert.doesNotMatch(c.terminalOutput, /done/);
});

test('disconnecting lets the program finish by itself', async () => {
    const c = open('multiline.bas');
    await c.launch({ console: 'integratedTerminal' }, [6]);
    await c.stop();
    const ended = new Promise((resolve) => c.terminal!.on('exit', resolve));
    await c.request('disconnect', { terminateDebuggee: false });
    assert.equal(await ended, 0);
    assert.match(c.terminalOutput, /done/);
});

test('leaves nothing but the executable behind', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'qb64pe out '));
    const c = open('nodebug.bas');
    await c.launch({ noDebug: true, output: path.join(folder, 'my program') });
    await c.event('terminated');
    assert.deepEqual(fs.readdirSync(folder), ['my program']);
    fs.rmSync(folder, { recursive: true });
});
