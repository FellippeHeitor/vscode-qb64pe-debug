import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, test } from 'node:test';
import type { DebugProtocol } from '@vscode/debugprotocol';
import { Client, compiler, programs, sleep, text } from './client.ts';

let client: Client;
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'qb64pe-debug-'));
process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true }));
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

test('shows the variables of each scope', async () => {
    const c = open('variables.bas');
    await c.launch({}, [31, 44]);
    await c.stop();
    const main = await c.variables(1);
    assert.deepEqual(Object.keys(main), ['Main module']);
    const values = Object.fromEntries(main['Main module'].map((v) => [v.name, v.value]));
    assert.deepEqual(values, {
        total: '0',
        names: 'STRING(1 TO 3)',
        hero: 'Player',
        crowd: 'Player(0 TO 2)',
        b: '-5',
        ub: '250',
        i: '-1234',
        big: '9007199254740993',
        s: '1.5',
        d: '0.1',
        f: '2.25',
        bits: '-7',
        text: '"say " + CHR$(34) + "hi" + CHR$(34) + CHR$(10) + "bye"',
        fixed: '"abc  "',
        count: '7',
        implied: '3.5',
        grid: 'LONG(-1 TO 1, 5 TO 8)',
        flags: '_UNSIGNED _BIT * 3(0 TO 20)',
        later: '0',
    });

    await c.request('continue', { threadId: 1 });
    await c.stop();
    const inside = await c.variables(1);
    assert.deepEqual(inside['Locals'].map((v) => `${v.name}=${v.value}`), [
        'p=Player', 'g=LONG(-1 TO 1, 5 TO 8)', 'amount=5', 'calls=1', 'total2=10', 'inner=SINGLE(0 TO 3)',
    ]);
    assert.deepEqual(inside['Shared'].map((v) => v.name), ['total', 'names']);
    // the caller's variables can be read from inside
    assert.equal(await c.evaluate('text', 2), values.text);
    await assert.rejects(c.evaluate('text', 1), /no variable text/);
    assert.equal(await c.evaluate('g(1, 8)', 1), '14');
    assert.equal(await c.evaluate('p.title', 1), '"Sir"');
});

test('opens arrays and TYPEs, and evaluates expressions', async () => {
    const c = open('variables.bas');
    await c.launch({}, [31]);
    await c.stop();
    const [scope] = (await c.request('scopes', { frameId: 1 })).scopes;
    const children = async (parent: any, page = {}) =>
        (await c.request('variables', { variablesReference: parent.variablesReference, ...page })).variables as any[];
    const main = await children(scope);
    const find = (list: any[], name: string) => list.find((v) => v.name === name);
    const text = (list: any[]) => list.map((v) => `${v.name}=${v.value}`).join(' ');

    assert.equal(text(await children(find(main, 'names'))), '(1)="Ann" (2)="" (3)="Zed"');
    const grid = await children(find(main, 'grid'));
    assert.equal(text(grid), '(-1)=LONG(5 TO 8) (0)=LONG(5 TO 8) (1)=LONG(5 TO 8)');
    const row = await children(grid[2]);
    assert.equal(text(row), '(5)=12 (6)=0 (7)=0 (8)=14');
    assert.equal(row[3].evaluateName, 'grid(1, 8)');
    assert.equal(text(await children(find(main, 'flags'), { start: 19, count: 2 })), '(19)=0 (20)=6');
    const hero = await children(find(main, 'hero'));
    assert.equal(text(hero), 'label="hero  " title="Sir" at=Point score=INTEGER(1 TO 3) speed=2.5');
    assert.equal(text(await children(find(hero, 'at'))), 'x=3 y=70000');
    assert.equal(text(await children(find(hero, 'score'))), '(1)=10 (2)=0 (3)=30');
    const crowd = await children(find(main, 'crowd'));
    assert.equal(text(await children(crowd[2])), 'label="hero  " title="Lady" at=Point score=INTEGER(1 TO 3) speed=2.5');

    for (const [expression, value] of [
        ['CROWD(2).at.y', '80000'],
        ['crowd(2).title', '"Lady"'],
        ['crowd(count% - 5).score(3)', '30'],
        ['names$(3)', '"Zed"'],
        ['grid(-1, 6)', '13'],
        ['flags(0)', '5'],
    ]) {
        assert.equal(await c.evaluate(expression), value, expression);
    }
    await assert.rejects(c.evaluate('grid(2, 5)'), /out of bounds/);
    await assert.rejects(c.evaluate('hero.nothing'), /no member/);
    await assert.rejects(c.evaluate('count + 1'), /Only variables/);

    await c.setBreakpoints([35]);
    await c.do('continue');
    assert.equal(await c.evaluate('grid'), 'LONG(1 TO 2, 1 TO 2)');
});

test('changes variables', async () => {
    const c = open('variables.bas');
    await c.launch({}, [31]);
    await c.stop();
    for (const [expression, value, shown = value] of [
        ['total', '&H10', '16'],
        ['b', '-1'],
        ['d', '1.25'],
        ['f', '-0.5'],
        ['bits', '15'],
        ['implied', '9.5'],
        ['big', '-9007199254740993'],
        ['text', '"a much longer text than there was before, to be sure"'],
        ['fixed', '"xy"', '"xy   "'],
        ['names(2)', '"Bob"'],
        ['grid(1, 8)', '99'],
        ['flags(20)', '1'],
        ['hero.label', '"ab"', '"ab    "'],
        ['hero.title', '"Dame"'],
        ['hero.at.y', '5'],
        ['hero.score(2)', '-20'],
        ['crowd(2).title', '"Queen"'],
        ['crowd(1).speed', '0.125'],
        ['crowd(2).score(3)', '33'],
    ]) {
        assert.equal((await c.request('setExpression', { expression, value, frameId: 1 })).value, shown, expression);
    }
    // the neighbours are as they were
    for (const [expression, value] of [
        ['hero.at.x', '3'], ['hero.score(1)', '10'], ['hero.score(3)', '30'], ['hero.speed', '2.5'], ['crowd(2).label', '"hero  "'],
        ['flags(19)', '0'], ['ub', '250'], ['names(1)', '"Ann"'], ['names(3)', '"Zed"'],
    ]) {
        assert.equal(await c.evaluate(expression), value, expression);
    }
    const [scope] = (await c.request('scopes', { frameId: 1 })).scopes;
    const { variables } = await c.request('variables', scope);
    const grid = variables.find((v: any) => v.name === 'grid');
    const row = (await c.request('variables', grid)).variables[2];
    const set = { variablesReference: row.variablesReference, name: '(5)', value: '55' };
    assert.equal((await c.request('setVariable', set)).value, '55');
    await assert.rejects(c.request('setVariable', { ...set, value: 'x' }), /whole number/);

    await c.request('continue', { threadId: 1 });
    await c.event('terminated');
    assert.match(c.output('stdout'), /to be sureDame 5 +99 Bob-1 +1\.25 xy   \| 9\.5/);
});

test('arrays are not read before they exist, and variables can be read after an error', async () => {
    const c = open('variables.bas');
    await c.launch({ stopOnEntry: true });
    await c.stop();
    assert.equal(await c.evaluate('grid'), '(not dimensioned yet)');
    await assert.rejects(c.evaluate('grid(1, 5)'), /not dimensioned/);
    await client.close();
    const d = open('unhandled.bas');
    await d.launch();
    await d.stop();
    assert.equal(await d.evaluate('lv'), '50');
    assert.equal(await d.evaluate('a(2)'), '42');
});

/** Puts data breakpoints, replacing the ones there were. */
async function watch(c: Client, ...names: string[]): Promise<DebugProtocol.Breakpoint[]> {
    const breakpoints = [];
    for (const name of names) {
        const { dataId } = await c.request('dataBreakpointInfo', { name, frameId: 1 });
        breakpoints.push({ dataId, accessType: 'write' });
    }
    return (await c.request('setDataBreakpoints', { breakpoints })).breakpoints;
}

/** Goes on until the program ends, and tells where it paused and why. */
async function hits(c: Client, last = Infinity): Promise<string[]> {
    const seen: string[] = [];
    for (;;) {
        await c.request('continue', { threadId: 1 });
        const next = await c.event('stopped', 'terminated');
        if (next.event === 'terminated') return seen;
        const { event, frames } = await c.stop(Promise.resolve(next));
        if (event.body.reason !== 'data breakpoint') return [...seen, `${event.body.reason} ${frames[0].line}`];
        seen.push(`${frames[0].line}: ${event.body.description}`);
        if (seen.length >= last) return seen;
    }
}

test('pauses when a value of any type changes', async () => {
    const c = open('watch.bas');
    await c.launch({}, [13, 35]);
    await c.stop();
    const set = await watch(c, 'text', 'd', 's', 'big', 'f', 'bag(-1).size', 'bag(0).title', 'bag(0).label', 'flags(9)', 'floats(1)');
    assert.ok(set.every(({ verified }) => verified));
    assert.deepEqual(await hits(c), [
        `16: text changed from "it's " + CHR$(34) + "quoted" + CHR$(34) to "it's " + CHR$(34) + "quoted" + CHR$(34) + CHR$(10)`,
        '17: d changed from 0.1 to 0.10000000000000002',
        '18: d changed from 0.10000000000000002 to 0.30000000000000004',
        '19: s changed from 0.1 to 0.33333334',
        '20: big changed from 9007199254740993 to 9007199254740994',
        '21: f changed from 0.1 to 0.03333333333333333',
        '23: bag(-1).size changed from 0 to 2.5',
        '24: bag(0).title changed from "" to "new"',
        '25: bag(0).label changed from ' + (await c.evaluate('bag(1).label')) + ' to "ab  "',
        '27: flags(9) changed from 0 to -2',
        '29: floats(1) changed from 0 to 2.5',
        'breakpoint 35',
    ]);
});

test('watched values: several at once, erased arrays, edits, and removal', async () => {
    const c = open('watch.bas');
    await c.launch({}, [13]);
    await c.stop();
    assert.equal((await c.request('dataBreakpointInfo', { name: 'grid', frameId: 1 })).dataId, null);
    const [total, other] = await watch(c, 'total', 'other', 'grid(0)');
    await c.request('setExpression', { expression: 'other', value: '50', frameId: 1 });
    assert.deepEqual(await hits(c, 2), ['14: other changed from 50 to 1', '15: other changed from 1 to 2']);
    await c.request('continue', { threadId: 1 });
    const both = await c.stop();
    assert.deepEqual(both.event.body.hitBreakpointIds, [total.id, other.id]);
    assert.equal(both.event.body.description, 'total changed from 0 to 1, other changed from 2 to 3');
    // the one that stays keeps its number
    assert.deepEqual((await watch(c, 'total')).map(({ id }) => id), [total.id]);
    const [, grid] = await watch(c, 'total', 'grid(0)');
    assert.ok(grid.verified);
    assert.deepEqual(await hits(c, 3), [
        '31: grid(0) changed from 5 to 6',
        '36: grid(0) changed from 0 to 7',
        '50: total changed from 1 to 2',
    ]);
    await watch(c);
    await c.request('continue', { threadId: 1 });
    await c.event('terminated');
});

test('watched local variables, in each call of their procedure', async () => {
    const c = open('watch.bas');
    await c.launch({}, [46]);
    await c.stop();
    await c.setBreakpoints([]);
    const [scope] = (await c.request('scopes', { frameId: 1 })).scopes;
    const info = await c.request('dataBreakpointInfo', { name: 'steps', variablesReference: scope.variablesReference });
    assert.equal(info.description, 'steps in SUB Count');
    await c.request('setDataBreakpoints', { breakpoints: [{ dataId: info.dataId }] });
    assert.deepEqual(await hits(c), [
        '47: steps changed from 0 to 20',
        '47: steps changed from 0 to 10',
        '49: steps changed from 10 to 11',
        // back in the first call
        '49: steps changed from 20 to 21',
        '47: steps changed from 0 to 10',
        '49: steps changed from 10 to 11',
    ]);
});

test('data breakpoints can be changed while the program runs, and hold long texts', async () => {
    const c = open('watch.bas');
    await c.launch({}, [39]);
    await c.stop();
    await watch(c, 'text');
    const [first, second] = await hits(c, 2);
    assert.match(first, /^40: text changed from .* to "x{59}…$/);
    assert.match(second, /^41: text changed from "x{59}… to "x{59}…$/);
    await client.close();

    const d = open('multiline.bas');
    await d.launch({}, [6]);
    await d.stop();
    const { dataId } = await d.request('dataBreakpointInfo', { name: 'n', frameId: 1 });
    await d.setBreakpoints([]);
    await d.request('continue', { threadId: 1 });
    await d.request('setDataBreakpoints', { breakpoints: [{ dataId }] });
    const { at, event } = await d.stop();
    assert.equal(at, 'data breakpoint 7');
    const [from, to] = /from (\d+) to (\d+)$/.exec(event.body.description!)!.slice(1).map(Number);
    assert.equal(to, from + 1);
    // removed while paused, then the program goes on
    await d.request('setDataBreakpoints', { breakpoints: [] });
    await d.request('continue', { threadId: 1 });
    assert.equal((await d.event('stopped', 'terminated')).event, 'terminated');
});

const includes = { add: path.join(programs, 'includes_add.bi'), subs: path.join(programs, 'lib/includes_subs.bm') };
const places = (frames: DebugProtocol.StackFrame[]) => frames.map(({ name, source, line }) => `${name} ${source!.name}:${line}`);

test('steps into $INCLUDE files, over and out of them', async () => {
    const c = open('includes.bas');
    await c.launch({ stopOnEntry: true });
    await c.stop();
    const go = async (command: string) => {
        await c.request(command, { threadId: 1 });
        return places((await c.stop()).frames);
    };
    assert.deepEqual(await go('next'), ['Main module includes.bas:4']);
    assert.match(text(await c.request('stepOut', { threadId: 1 }, true)), /main module/);
    assert.deepEqual(await go('stepIn'), ['Main module includes_add.bi:2']);
    assert.deepEqual(await go('next'), ['Main module includes_add.bi:3']);
    assert.equal(await c.evaluate('added'), '10');
    assert.deepEqual(await go('stepOut'), ['Main module includes.bas:6']);
    assert.deepEqual(await go('next'), ['Main module includes.bas:7']);
    assert.deepEqual(await go('stepIn'), ['SUB Twice includes_subs.bm:2', 'Main module includes.bas:7']);
    assert.deepEqual(await go('next'), ['SUB Twice includes_subs.bm:3', 'Main module includes.bas:7']);
    assert.deepEqual(await go('next'), ['SUB Twice includes_subs.bm:4', 'Main module includes.bas:7']);
    assert.equal(await c.evaluate('inner'), '6');
    assert.deepEqual(await go('stepOut'), ['Main module includes.bas:8']);
    assert.deepEqual(await go('stepIn'), ['SUB Host includes.bas:13', 'Main module includes.bas:8']);
    assert.deepEqual(await go('next'), ['SUB Host includes.bas:14', 'Main module includes.bas:8']);
    // the code included in Host is run as one step
    assert.deepEqual(await go('next'), ['SUB Host includes.bas:16', 'Main module includes.bas:8']);
});

test('breakpoints in $INCLUDE files stop in each place that includes them', async () => {
    const c = open('includes.bas');
    await c.request('initialize', { adapterID: 'qb64pe', linesStartAt1: true, columnsStartAt1: true, pathFormat: 'path' });
    const launched = c.request('launch', { program: c.program, compiler, output: path.join(folder, 'includes'), console: 'internalConsole' });
    await c.event('initialized');
    await c.setBreakpoints([1], includes.add);
    await c.setBreakpoints([3], includes.subs);
    await c.request('configurationDone');
    await launched;
    const first = await c.stop();
    assert.deepEqual([first.event.body.reason, ...places(first.frames)], ['breakpoint', 'Main module includes_add.bi:2']);
    // the first line of the statement is what's shown, but another file's lines aren't offered
    const targets = async (line: number, file: string) => (await c.request('gotoTargets', { source: { path: file }, line })).targets;
    assert.deepEqual((await targets(3, includes.add)).map(({ line }: { line: number }) => line), [3]);
    assert.deepEqual(await targets(6, c.program), []);
    await c.request('continue', { threadId: 1 });
    assert.deepEqual(places((await c.stop()).frames), ['SUB Twice includes_subs.bm:3', 'Main module includes.bas:7']);
    const [last] = await c.setBreakpoints([4], includes.subs);
    assert.equal(last.verified, true);
    await c.request('continue', { threadId: 1 });
    assert.deepEqual(places((await c.stop()).frames), ['SUB Twice includes_subs.bm:4', 'Main module includes.bas:7']);
    await c.request('continue', { threadId: 1 });
    const second = await c.stop();
    assert.deepEqual(places(second.frames), ['SUB Host includes_add.bi:2', 'Main module includes.bas:8']);
    const { Shared } = await c.variables(second.frames[0].id);
    assert.ok(Shared.some(({ name }) => name.startsWith('seen')));
    const [other] = await c.setBreakpoints([1], path.join(programs, 'inc.bi'));
    assert.match(other.message!, /doesn't include/);
    await c.setBreakpoints([], includes.add);
    await c.request('continue', { threadId: 1 });
    await c.event('terminated');
    assert.match(c.output('stdout'), /total 28/);
});
