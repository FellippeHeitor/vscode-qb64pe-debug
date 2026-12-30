import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as builtins from '../src/builtins.ts';
import { findProcedures } from '../src/declarations.ts';
import { findCandidates } from '../src/inlineValues.ts';
import { findHelp, textBefore } from '../src/signatures.ts';
import { Template } from '../src/template.ts';

const PROGRAM = `
DECLARE LIBRARY "x"
    FUNCTION outside& ALIAS "c_name" (BYVAL a AS _OFFSET, b$)
END DECLARE
SUB AddSquare (n AS LONG, list() AS _UNSIGNED LONG, _
               who$, plain)
END SUB
FUNCTION Twice& (n AS LONG)
END FUNCTION
SUB Nothing
END SUB
DEFLNG A-C
_DEFINE X AS _INTEGER64
SUB Typed (a, x, z)
END SUB
`;
const procedures = findProcedures('/p/main.bas', PROGRAM, () => undefined);

/** The signature, with the active parameter between < and >. */
function help(text: string, noPrefix = false): string | undefined {
    const found = findHelp(text, procedures, noPrefix);
    if (!found) return undefined;
    const { label, parameters } = found.signatures[found.active];
    const [start, end] = parameters[found.parameter] ?? [label.length, label.length];
    return start === end ? label : `${label.slice(0, start)}<${label.slice(start, end)}>${label.slice(end)}`;
}

/** Keywords are left out: they're found too, but the program has no variables by that name. */
const expressions = (text: string, paused: number, first = 1, last = 999) =>
    findCandidates(text, first, last, paused)
        .filter(({ expression }) => !/^(DIM|AS|SUB)$/.test(expression))
        .map(({ line, expression }) => `${line}:${expression}`);

test('procedures are read with their types', () => {
    assert.deepEqual(procedures.get('OUTSIDE')!.parameters, ['BYVAL a AS _OFFSET', 'b$']);
    assert.deepEqual(procedures.get('ADDSQUARE')!.parameters, ['n AS LONG', 'list() AS _UNSIGNED LONG', 'who$', 'plain AS SINGLE']);
    assert.deepEqual(procedures.get('TYPED')!.parameters, ['a AS LONG', 'x AS _INTEGER64', 'z AS SINGLE']);
    assert.equal(procedures.get('TWICE')!.name, 'Twice&');
});

test('procedures are found in included files, even if they include each other', () => {
    const files: Record<string, string> = {
        '/p/lib/a.bi': "DEFSTR S\n'$INCLUDE:'b.bi'\n",
        '/p/lib/b.bi': "$INCLUDE: 'a.bi'\nSUB FromB (s)\nEND SUB",
        '/p/c.bm': 'FUNCTION FromC (x%)\nEND FUNCTION',
    };
    const found = findProcedures('/p/main.bas', "'$INCLUDE:'lib\\a.bi'\nREM $INCLUDE:'c.bm'\n'$INCLUDE:'missing.bi'", (file) => files[file]);
    assert.deepEqual([...found.keys()], ['FROMB', 'FROMC']);
    assert.deepEqual(found.get('FROMB')!.parameters, ['s AS STRING']);
});

test("calls to the program's own procedures", () => {
    const sub = (active: string) => 'SUB AddSquare (n AS LONG, list() AS _UNSIGNED LONG, who$, plain AS SINGLE)'.replace(active, `<${active}>`);
    assert.equal(help('AddSquare '), sub('n AS LONG'));
    assert.equal(help('  addsquare (1 + 2) * f(1, 2), '), sub('list() AS _UNSIGNED LONG'));
    assert.equal(help('IF a THEN x = 1: AddSquare 1, b(), "a, b'), sub('who$'));
    assert.equal(help('IF a THEN AddSquare 1, b(), "a", '), sub('plain AS SINGLE'));
    assert.equal(help('CALL AddSquare(1, '), sub('list() AS _UNSIGNED LONG'));
    assert.equal(help('AddSquare 1, 2, 3, 4, 5'), sub('nothing'));
    assert.equal(help('PRINT Twice('), 'FUNCTION Twice& (<n AS LONG>)');
    assert.equal(help('AddSquare Twice&('), 'FUNCTION Twice& (<n AS LONG>)');
    assert.equal(help('AddSquare Twice(1), '), sub('list() AS _UNSIGNED LONG'));
    assert.equal(help('AddSquare 1, someArray(2, '), sub('list() AS _UNSIGNED LONG'));
});

test('nothing is shown outside of calls', () => {
    for (const text of [
        '', 'AddSquare', 'Nothing ', 'x = ', 'x = Twice(1) ', "AddSquare 1 ' note, ", 'REM AddSquare ', 'SUB AddSquare (n AS LONG, ',
        'FUNCTION Twice& (', 'PRINT a; ', 'LINE INPUT "Name", ', 'DATA Twice(', 'someArray(1, ', 'AddSquare 1: ', 'Twice ', 'CALL ', 'Title ',
    ]) {
        assert.equal(help(text), undefined, text);
    }
});

test("calls to QB64's own commands", () => {
    const cases: [string, string][] = [
        ['x = LEFT$(', 'LEFT$(<stringValue$>, numberOfCharacters%)'],
        ['x = LEFT$(a$ + "b", ', 'LEFT$(stringValue$, <numberOfCharacters%>)'],
        ['x = INSTR(a$, ', 'INSTR([start%,] baseString$, <searchString$>)'],
        ['x = INSTR(2, ', 'INSTR([start%,] <baseString$>, searchString$)'],
        ['x = INSTR(p, a$, ', 'INSTR([start%,] baseString$, <searchString$>)'],
        ['LOCATE ', 'LOCATE [<row%>][, column%] [, cursor%][, cursorStart%, cursorStop%]'],
        ['LOCATE , ', 'LOCATE [row%][, <column%>] [, cursor%][, cursorStart%, cursorStop%]'],
        ['LOCATE 1, , ', 'LOCATE [row%][, column%] [, <cursor%>][, cursorStart%, cursorStop%]'],
        ['_PRINTSTRING (', '_PRINTSTRING(<x>, y), text$[, imageHandle&]'],
        ['_PRINTSTRING (1, 2), ', '_PRINTSTRING(x, y), <text$>[, imageHandle&]'],
        ['LINE (1, 2)-(3, ', 'LINE [STEP] [(column1, row1)]-[STEP] (column2, <row2>), color[, [{B|BF|_SEAMLESS}], style%]'],
        ['LINE -STEP(3, 4), 5, ', 'LINE [STEP] [(column1, row1)]-[STEP] (column2, row2), color[, [<{B|BF|_SEAMLESS}>], style%]'],
        ['LINE (1, 2)-(3, 4), _RGB32(', '_RGB32(<red&>, green&, blue&[, alpha&])'],
        ['c = _RGB32(1, 2, 3, ', '_RGB32(red&, green&, blue&[, <alpha&>])'],
        ['OPEN "f" FOR INPUT AS #', 'OPEN fileName$ [FOR mode] [ACCESS {READ|WRITE|READ WRITE}] [{SHARED|LOCK READ|LOCK WRITE|LOCK READ WRITE}] AS [#]<fileNumber&> [LEN = recordLength]'],
        ['GET #1, , ', 'GET #fileNumber&, [position][, <{targetVariable|targetArray()}>]'],
        ['_FONT ', '_FONT <fontHandle&>[, imageHandle&]'],
        ['f = _FONT(', '_FONT[(<imageHandle&>)]'],
        ['_FULLSCREEN _OFF, ', '_FULLSCREEN [{_Off|_Stretch|_SquarePixels|Off}][,<{_Smooth}>]'],
        ['_MAPUNICODE 1 TO ', '_MAPUNICODE unicode& TO <asciiCode%>'],
        ['10 SCREEN ', 'SCREEN <{mode%|imagehandle&}> [, , active_page, visual_page]'],
    ];
    for (const [text, expected] of cases) assert.equal(help(text), expected, text);
    assert.equal(help('Title ', true), '_TITLE <text$>');
});

test('every built-in reference can be read and starts at its first parameter', () => {
    for (const label of [...builtins.functions, ...builtins.statements]) {
        const template = new Template(label);
        const { parameters } = template;
        for (const [start, end] of parameters) assert.ok(end > start && end <= label.length, label);
        if (parameters.length > 0) assert.notEqual(template.match([]), undefined, label);
    }
});

test('a long call that does not fit is given up on quickly', () => {
    const start = Date.now();
    help(`_PUTIMAGE ${'(1, 2)-(3, 4), '.repeat(50)}`);
    help(`_MAPTRIANGLE ${'((((1 + 2) * 3) + 4) * 5), '.repeat(50)}`);
    assert.ok(Date.now() - start < 500);
});

test('continued lines are joined', () => {
    const lines = ['x = 1', 'AddSquare 1, _', '  2, _'];
    assert.equal(textBefore('  3', (back) => lines[lines.length - back]), 'AddSquare 1,   2,   3');
});

test('values are looked for in the paused procedure, up to the paused line', () => {
    const text = [
        'TYPE Point', 'x AS LONG', 'END TYPE', 'DIM i AS LONG, list(1 TO n) AS LONG', "list(i) = 2 ' note",
        'SUB Other (p AS Point, q())', 'p.x = "text" + a$: _', 'END SUB', 'team(i + 1).at.x = i * &HFF', 'after = 1',
    ].join('\n');
    assert.deepEqual(expressions(text, 9), ['4:i', '4:n', '5:list(i)', '5:i', '9:team(i + 1).at.x', '9:i']);
    assert.deepEqual(expressions(text, 7), ['6:p', '7:p.x', '7:a$']);
    assert.deepEqual(expressions(text, 9, 5, 5), ['5:list(i)', '5:i']);
    assert.deepEqual(findCandidates('  a = 1', 1, 1, 1), [{ line: 1, column: 3, endColumn: 4, expression: 'a' }]);
});
