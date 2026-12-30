import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findSuggestions } from '../src/completion.ts';
import { ProgramNames } from '../src/names.ts';
import { builtinSyntax, commentOf, describe, findTarget, labelAt, wikiPage } from '../src/navigation.ts';

const FILES: Record<string, string> = {
    '/p/lib/a.bi': "' How far it goes\nConst LIMIT = 10, OTHER = 2\nType Point\n    x As Long ' across\n    As Single y, z\nEnd Type\n",
    '/p/main.bas': `'$Include:'lib/a.bi'
Type Player
    name As String * 5
    at As Point
End Type
Dim Shared team(1 To 5) As Player, _
    count As Long
Dim local As Long, count$
start:
count = LIMIT: loose = 1
team(1).at.x = count
Print loose; count$; Left$("a", 1)
GoTo start
10 Move 1, 2
If count Then 10
Declare Library "x"
    Function outside& (ByVal a As Long)
End Declare

' Moves it.
' Twice.
Sub Move (n As Long, p As Point)
    Shared local
    start:
    p.y = n + local
    count = Twice&(n): Print outside&(1)
    GoSub start
    team(n).at.z = 1
End Sub
Function Twice& (n As Long)
    Dim here As Point
    Twice& = n * 2
End Function`,
};
const MAIN = '/p/main.bas';
const readFile = (file: string) => FILES[file];
const lines = FILES[MAIN].split('\n');
const names = new ProgramNames(MAIN, FILES[MAIN], readFile);

/** What's under the | of a line: its place, 1-based. */
function find(marked: string): string | undefined {
    const column = marked.indexOf('|');
    const text = marked.replace('|', '');
    const line = lines.findIndex((line) => line.includes(text));
    assert.ok(line >= 0, marked);
    const target = findTarget(MAIN, lines, line, lines[line].indexOf(text) + column, names);
    if (!target) return undefined;
    if (target.kind === 'file') return `file ${target.file}`;
    if (target.kind === 'keyword') return `keyword ${target.word}`;
    const { file, line: at, start, end } = target.kind === 'name' ? target.name.place : target.kind === 'label' ? target.label.place : target.place;
    const word = FILES[file].split('\n')[at].slice(start, end);
    return `${file.replace('/p/', '')}:${at + 1} ${word}`;
}

test('declarations are found', () => {
    const cases: [string, string | undefined][] = [
        ['co|unt = LIMIT', 'main.bas:7 count'],
        ['count = LI|MIT', 'lib/a.bi:2 LIMIT'],
        ['te|am(1).at.x', 'main.bas:6 team'],
        ['team(1).a|t.x', 'main.bas:4 at'],
        ['team(1).at.x|', 'lib/a.bi:4 x'],
        ['team(n).at.z|', 'lib/a.bi:5 z'],
        ['Print loose; cou|nt$', 'main.bas:8 count$'],
        ['Print lo|ose', 'main.bas:10 loose'],
        ['10 Mo|ve', 'main.bas:22 Move'],
        ['Then 1|0', 'main.bas:14 10'],
        ['As Pla|yer, _', 'main.bas:2 Player'],
        ['at As Poi|nt', 'lib/a.bi:3 Point'],
        ['|p.y = n', 'main.bas:22 p'],
        ['p.|y = n', 'lib/a.bi:5 y'],
        ['p.y = n| +', 'main.bas:22 n'],
        ['p.y = n + lo|cal', 'main.bas:8 local'],
        ['count = Tw|ice&', 'main.bas:30 Twice&'],
        ['out|side&(1)', 'main.bas:17 outside&'],
        ['Twice& = n|', 'main.bas:30 n'],
        ['GoTo sta|rt', 'main.bas:9 start'],
        ['GoSub sta|rt', 'main.bas:24 start'],
        ['Le|ft$("a"', 'keyword Left$'],
        ['Left$("|a"', undefined],
        ["'$Include:'lib|/a.bi", 'file lib/a.bi'],
        ["' Mov|es", undefined],
    ];
    for (const [text, expected] of cases) assert.equal(find(text), expected, text);
});

test('declarations are described with their comments', () => {
    const target = (line: number, column: number) => {
        const found = findTarget(MAIN, lines, line - 1, column, names);
        assert.ok(found?.kind === 'name');
        return [describe(found.name), commentOf(found.name.place, readFile)];
    };
    assert.deepEqual(target(10, 1), ['Dim Shared count As Long', undefined]);
    assert.deepEqual(target(10, 9), ['Const LIMIT = 10', 'How far it goes']);
    assert.deepEqual(target(11, 11), ["x As Long ' member", 'across']);
    assert.deepEqual(target(28, 15), ["z As Single ' member", undefined]);
    assert.deepEqual(target(14, 4), ['Sub Move (n As Long, p As Point)', 'Moves it.\nTwice.']);
    assert.deepEqual(builtinSyntax('left$'), ['LEFT$(stringValue$, numberOfCharacters%)']);
    assert.equal(wikiPage('_PutImage'), 'https://qb64phoenix.com/qb64wiki/index.php/PUTIMAGE');
});

test('the outline has what the file declares, and where it ends', () => {
    const outline = names.outline.map(({ name, lastLine, members }) => [name.text, name.place.line + 1, lastLine + 1, members.map(({ text }) => text).join()]);
    assert.deepEqual(outline, [
        ['Player', 2, 5, 'name,at'],
        ['team', 6, 6, ''],
        ['count', 7, 7, ''],
        ['outside', 17, 17, ''],
        ['Move', 22, 29, ''],
        ['Twice', 30, 33, ''],
    ]);
    assert.deepEqual([...names.includes], ['/p/lib/a.bi']);
    assert.deepEqual(lines.flatMap((_, line) => labelAt(MAIN, lines, line, names)?.text ?? []), ['start', '10', 'start']);
});

/** What's suggested at the end of a line put before another of the program, 1-based. */
function suggest(text: string, before: number): string[] | undefined {
    const changed = [...lines.slice(0, before - 1), text, ...lines.slice(before - 1)];
    const names = new ProgramNames(MAIN, changed.join('\n'), readFile);
    return findSuggestions(MAIN, changed, before - 1, text.length, names, 'CamelCase')?.items.map(({ text }) => text);
}

test('members are suggested after a period', () => {
    assert.deepEqual(suggest('team(1).', 10), ['name', 'at']);
    assert.deepEqual(suggest('team(count + 1).at.', 10), ['x', 'y', 'z']);
    assert.deepEqual(suggest('x = p.', 26), ['x', 'y', 'z']);
    assert.deepEqual(suggest('x = p.y', 26), ['x', 'y', 'z']);
    assert.equal(suggest('x = p.', 10), undefined);
    assert.equal(suggest('x = 3.', 10), undefined);
});

test('names of the procedure and the shared ones are suggested, before keywords', () => {
    const inMain = suggest('x = ', 10)!;
    for (const name of ['team', 'count', 'count$', 'local', 'loose', 'LIMIT', 'Twice&', 'Left$', 'outside&']) assert.ok(inMain.includes(name), name);
    for (const name of ['n', 'here', '$Debug', 'Player']) assert.ok(!inMain.includes(name), name);
    const inMove = suggest('x = ', 26)!;
    for (const name of ['n', 'p', 'local', 'team']) assert.ok(inMove.includes(name), name);
    for (const name of ['count$', 'loose', 'here']) assert.ok(!inMove.includes(name), name);
    assert.equal(new Set(inMain).size, inMain.length);
    assert.ok(!suggest('unfin', 10)!.includes('unfin'));
});

test('what is suggested depends on what comes before', () => {
    const types = suggest('Dim a As ', 10)!;
    assert.deepEqual(types.slice(0, 3), ['Point', 'Player', '_Bit']);
    assert.deepEqual(suggest('GoTo ', 10), ['start', '10']);
    assert.deepEqual(suggest('GoSub st', 26), ['start']);
    assert.deepEqual(suggest('Dim ', 10), ['Shared', '_Preserve', 'As']);
    assert.deepEqual(suggest('Dim a, ', 10), []);
    assert.ok(suggest('Dim a(', 10)!.includes('LIMIT'));
    assert.ok(suggest('$', 1)!.includes('$Debug'));
    assert.deepEqual(suggest('Shared ', 26), ['team', 'count', 'count$', 'local', 'As']);
});

test('nothing is suggested where names are not used', () => {
    for (const text of ["x = 1 ' co", 'x = "co', 'Rem co', 'x = 5', 'x = &HF', 'x = &H', 'a$', 'Data co', 'Sub ', 'Sub co', '$Resize:']) {
        assert.equal(suggest(text, 10), undefined, text);
    }
    assert.ok(suggest('x = "a" + co', 10)!.includes('count'));
});
