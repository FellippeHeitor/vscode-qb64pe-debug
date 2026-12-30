import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildFrames, Decoder, encode, int32 } from '../src/protocol.ts';
import { findStatement, ProgramSource, readStoppableLines } from '../src/source.ts';

const statement = (text: string, separators: number) => {
    const found = findStatement(text, separators);
    return found && text.slice(...found);
};

test('messages survive being split anywhere', () => {
    const bytes = Buffer.concat([encode('line number', int32(0x3a3a)), encode('leave input')]);
    const decoder = new Decoder();
    const messages = [...bytes].flatMap((byte) => decoder.push(Buffer.from([byte])));
    assert.deepEqual(messages.map((m) => m.command), ['line number', 'leave input']);
    assert.equal(messages[0].value.readInt32LE(0), 0x3a3a);
});

test('each frame gets the line its callee was called from', () => {
    assert.deepEqual(buildFrames('Outer, line 7\0Inner, line 20', 31), [
        { name: 'Inner', line: 31 },
        { name: 'Outer', line: 20 },
        { name: '', line: 7 },
    ]);
    assert.deepEqual(buildFrames('', 3), [{ name: '', line: 3 }]);
});

test('statements are found by the separators after them', () => {
    const line = 'a = 1: IF b THEN c = ":" ELSE d = 2: \' x: y';
    assert.equal(statement(line, 3), 'a = 1');
    assert.equal(statement(line, 2), 'IF b THEN');
    assert.equal(statement(line, 1), 'c = ":"');
    assert.equal(statement(line, 0), 'd = 2');
    assert.equal(statement(line, 4), undefined);
    assert.equal(statement('CASE ELSE: x = 1 REM a: b', 1), 'CASE ELSE');
    assert.equal(statement('\tx = 1', 0), 'x = 1');
});

test('continued lines count as their last line', () => {
    const source = new ProgramSource('x = 1\ny = 2 + _\n  3: z = 4\n');
    assert.equal(source.lastLine(2), 3);
    assert.equal(source.firstLine(3), 2);
    assert.deepEqual(source.locate(3, 1), { line: 2, column: 1, endLine: 3, endColumn: 4 });
    assert.deepEqual(source.locate(3, 0), { line: 3, column: 6, endLine: 3, endColumn: 11 });
    assert.deepEqual(source.locate(99), { line: 99, column: 1, endLine: 99, endColumn: 1 });
});

test('procedures are told apart, declarations are not procedures', () => {
    const source = new ProgramSource('DECLARE LIBRARY\nSUB a\nEND DECLARE\nx = 1\nSUB b\ny = 1\nEND SUB\nz = 1');
    assert.ok(source.sameProcedure(4, 1));
    assert.ok(source.sameProcedure(4, 8));
    assert.ok(!source.sameProcedure(4, 6));
    assert.ok(source.sameProcedure(5, 7));
});

test('checkpoints are read from the generated code', () => {
    const code = '*__LONG_VWATCH_LINENUMBER= 5; x\n*__LONG_VWATCH_LINENUMBER= 0; *__LONG_VWATCH_LINENUMBER= -4; *__LONG_VWATCH_LINENUMBER=-2;';
    assert.deepEqual([...readStoppableLines(code)!], [5]);
    assert.equal(readStoppableLines('nothing'), undefined);
});
