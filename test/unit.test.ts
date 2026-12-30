import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildFrames, Decoder, encode, int32 } from '../src/protocol.ts';
import { findStatement, ProgramSource } from '../src/source.ts';
import { decode, encode as toBytes, type FloatFormat } from '../src/values.ts';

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

test('values survive the trip to bytes and back', () => {
    const cases: [string, string, string?][] = [
        ['_BYTE', '-128'],
        ['_UNSIGNED _BYTE', '255'],
        ['INTEGER', '&HFF', '255'],
        ['LONG', '-2147483648'],
        ['_UNSIGNED LONG', '4294967295'],
        ['_INTEGER64', '9223372036854775807'],
        ['_UNSIGNED _OFFSET', '18446744073709551615'],
        ['_BIT', '-1'],
        ['_UNSIGNED _BIT * 40', '1099511627775'],
        ['SINGLE', '.1', '0.1'],
        ['SINGLE', '16777216'],
        ['DOUBLE', '1D-3', '0.001'],
        ['DOUBLE', '1.5E+300'],
        ['STRING', '"a" + CHR$(34) + "b"'],
        ['STRING', 'no quotes', '"no quotes"'],
        ['STRING', '""'],
        ['STRING * 4', '"ab"', '"ab  "'],
        ['STRING', '"ação"'],
    ];
    for (const [type, text, shown = text] of cases) {
        assert.equal(decode(type, toBytes(type, text, 8, 'x87'), 8, 'x87'), shown, `${type} ${text}`);
    }
    for (const float of ['double', 'x87', 'quad'] as FloatFormat[]) {
        for (const text of ['0', '-2.25', '0.1', '1E-300', '1.7976931348623157E+308']) {
            assert.equal(decode('_FLOAT', toBytes('_FLOAT', text, 8, float), 8, float), text, `${float} ${text}`);
        }
    }
    // 1 as an x87 processor stores it
    assert.equal(decode('_FLOAT', Buffer.from('0000000000000080ff3f000000000000', 'hex'), 8, 'x87'), '1');
});

test('values that do not fit are refused', () => {
    const refuse = (type: string, text: string, reason: RegExp) => assert.throws(() => toBytes(type, text, 8, 'x87'), reason);
    refuse('_BYTE', '128', /-128 to 127/);
    refuse('_UNSIGNED INTEGER', '-1', /0 to 65535/);
    refuse('LONG', '1.5', /whole number/);
    refuse('LONG', '&B12', /whole number/);
    refuse('DOUBLE', 'x', /not a number/);
    refuse('STRING * 2', '"abc"', /can't hold/);
    refuse('STRING', '"abc', /in quotes/);
});

test('names in SHARED statements are found', () => {
    const source = new ProgramSource('SUB a\nSHARED x, list() AS LONG, y$\nSHARED AS LONG z\nEND SUB\nSUB b\nEND SUB');
    assert.deepEqual([...source.sharedNames(1)], ['X', 'LIST', 'Y', 'Z']);
    assert.equal(source.sharedNames(5).size, 0);
});
