import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findCorrections, type Style } from '../src/format.ts';
import { ProgramNames } from '../src/names.ts';

function correct(text: string, style: Style = 'CamelCase', first = 0, last = Infinity): string {
    const lines = text.split('\n');
    for (const { line, start, end, text: word } of findCorrections(lines, first, last, { keywords: style }).reverse()) {
        lines[line] = lines[line].slice(0, start) + word + lines[line].slice(end);
    }
    return lines.join('\n');
}

// what "qb64pe -y" makes of these lines, but for spaces and what it does besides keywords
const FORMATTED = `
$Console:Only
Option _ExplicitArray
'$Dynamic
' $Dynamic
Rem $Static
$If WIN Then
$ElseIf LINUX Then
$End If
$Resize:Stretch
$VersionInfo:Comments=print this
Type t
    len As Long
    As Integer pos
    As Long values(0 To 1)
End Type
Dim free As Long, smooth As Long, library As Long, dynamic As Long
Declare Library
    Function sleep2& Alias "sleep" (ByVal n As _Offset)
End Declare
If a(1) = 3 _AndAlso Not a(2) Or a(3) Xor 1 Eqv 2 Then Print #1, _TRUE; _FALSE Else Print "print if"
Open "f" For Random Access Read Write Lock Write As #1 Len = 5
Data print,len,"if": Cls
_FullScreen _SquarePixels, _Smooth
_MapTriangle _Clockwise _Seamless(0, 0)-(1, 1)-(2, 2), 0 To(0, 0)-(1, 1)-(2, 2), 0, _SmoothShrunk
Shell _DontWait _Hide "x"
Line (1, 2)-(f(3, 4), 4), 5, BF
On Timer(5) GoSub lab: Timer(1) Free
Select EveryCase 5
    Case Is > 3, 4 To 5
    Case Else
End Select
ReDim _Preserve q(5) As _Unsigned _Integer64
x.len = _ShL(1, 2) + p(1).len + left + name$
Print _Pi; _RGB32(1); _D2R(1); Left$("a", 1); _MK$(Long, 5); _CWD$; EOF(1)
Call Absolute(1, 2)
Sub _gl
    _glBegin _GL_LINES
    _glTexImage2D 1, 2, 3, 4, 5, 6, 7, 8, 9
End Sub`;

/** In small letters, except for texts and what isn't a keyword. */
const plain = FORMATTED.toLowerCase().replace('if win', 'if WIN').replace('elseif linux', 'elseif LINUX').replace(':comments', ':Comments');

test('keywords are written like the IDE does', () => {
    assert.deepEqual(correct(plain).split('\n'), FORMATTED.split('\n'));
    assert.equal(correct(FORMATTED), FORMATTED);
});

test('other styles, which leave constants as they are', () => {
    assert.equal(correct('If x Then Print Left$(Name$, 2); _true', 'UPPERCASE'), 'IF x THEN PRINT LEFT$(Name$, 2); _TRUE');
    assert.equal(correct('IF x THEN PRINT LEFT$(Name$, 2); _TRUE', 'lowercase'), 'if x then print left$(Name$, 2); _TRUE');
});

test('texts, comments and names are left alone', () => {
    for (const text of ['x = "print" \' print', "' print", 'a$ = name$', 'free = smooth + only', 'hero.print = hero.at.if', 'printer = 1', '"cls']) {
        assert.equal(correct(text), text);
    }
    assert.equal(correct('cls: rem print'), 'Cls: Rem print');
    assert.equal(correct('print#1, a'), 'Print#1, a');
});

test('only the lines asked for, knowing what they continue', () => {
    assert.equal(correct('cls\ncls\ncls', 'CamelCase', 1, 1), 'cls\nCls\ncls');
    assert.equal(correct('data a, _\nprint, if', 'CamelCase', 1, 1), 'data a, _\nprint, if');
    assert.equal(correct('call _\nabsolute(1)', 'CamelCase', 1, 1), 'call _\nAbsolute(1)');
});

/** With spaces and names as well. */
function format(text: string, files: Record<string, string> = {}): string {
    const lines = text.split('\n');
    const names = new ProgramNames('/p/main.bas', text, (file) => files[file]);
    const corrections = findCorrections(lines, 0, Infinity, { keywords: 'CamelCase', spacing: true, names });
    for (const { line, start, end, text: word } of corrections.reverse()) {
        lines[line] = lines[line].slice(0, start) + word + lines[line].slice(end);
    }
    return lines.join('\n');
}

/** Formats to the expected text, which is left as it is if formatted again. */
function formats(cases: [string, string][]): void {
    for (const [text, expected] of cases) {
        assert.equal(format(text), expected);
        assert.equal(format(expected), expected);
    }
}

// the expected texts are what "qb64pe -y" writes, but for the case of numbers
test('spaces between words', () => {
    formats([
        ['x=4:y=-4 : z=x-1:z= - 1:z=(-1):z=x*-1:z=x^-2:z=x - - 1', 'x = 4: y = -4: z = x - 1: z = -1: z = (-1): z = x * -1: z = x ^ -2: z = x - -1'],
        ['z=x<=y:z=x<>y:z=x> =y:z=x\\2:z=not-1:z=not(x)', 'z = x <= y: z = x <> y: z = x >= y: z = x \\ 2: z = Not -1: z = Not (x)'],
        ['line(1,2)-(3,4),5,bf:line-(3,4),5:line -step(3,4):circle(1,2),5,,,,2', 'Line (1, 2)-(3, 4), 5, BF: Line -(3, 4), 5: Line -Step(3, 4): Circle (1, 2), 5, , , , 2'],
        ['locate,5:locate 1,,2:color 5,6:x=point(1,2)-(3)', 'Locate , 5: Locate 1, , 2: Color 5, 6: x = Point(1, 2) - (3)'],
        ['if(x=1)then print:end', 'If (x = 1) Then Print: End'],
        ['key(1)on:mid$(a$,1,1)="b":q (2)=3:for i=5 to-1 step-1:next i', 'Key(1) On: Mid$(a$, 1, 1) = "b": q(2) = 3: For i = 5 To -1 Step -1: Next i'],
        ['open "f" for input as#1:print#1,x;y,:?#1,x', 'Open "f" For Input As #1: Print #1, x; y,: Print #1, x'],
        ['line input;"a",f$:defint a - z:x=1e-5+&hff', 'Line Input ; "a", f$: DefInt a-z: x = 1e-5 + &hff'],
        ['  x=1    \' note', "  x = 1    ' note"],
        ["x=1' note", "x = 1 ' note"],
        ['10 x=1', '10 x = 1'],
        ['x=x _\n  +1', 'x = x _\n  + 1'],
    ]);
});

test('? becomes Print', () => {
    formats([['?x:?:? "a";:if x then ?"?"', 'Print x: Print: Print "a";: If x Then Print "?"']]);
});

test('what spaces matter in is left alone', () => {
    for (const text of ['Data 1,  a b,x=1', "$VersionInfo:Comments='a  b'", '$ExeIcon:\'./a.ico\'', '\' x=1', 'Print "x=1"', 'x = 5e']) {
        assert.equal(format(text), text);
    }
});

test('names are written as they were declared', () => {
    formats([
        [
            'dim shared Total as long, Scores(5) as long\nconst MaxItems=5\nTOTAL=SCORES(maxitems)+total&',
            'Dim Shared Total As Long, Scores(5) As Long\nConst MaxItems = 5\nTotal = Scores(MaxItems) + Total&',
        ],
        [
            'type Spot\nCol as long\nend type\ntype Player\nAt as SPOT\nend type\ndim Team(3) as PLAYER\nTEAM(1).at.COL=TEAM( 2 ).AT.col',
            'Type Spot\nCol As Long\nEnd Type\nType Player\nAt As Spot\nEnd Type\nDim Team(3) As Player\nTeam(1).At.Col = Team(2).At.Col',
        ],
        [
            'MOVE 1:call move(1):x=TWICE(1)\nsub Move(Steps)\nSTEPS=1\nend sub\nfunction Twice&(N)\ntwice&=n*2\nend function',
            'Move 1: Call Move(1): x = Twice(1)\nSub Move (Steps)\nSteps = 1\nEnd Sub\nFunction Twice& (N)\nTwice& = N * 2\nEnd Function',
        ],
    ]);
});

test('names of other variables are left alone', () => {
    formats([
        // a number, a text and an array are three variables
        ['Dim Shared E, T(5)\ne$ = "a": t = 1: e = t(1)', 'Dim Shared E, T(5)\ne$ = "a": t = 1: E = T(1)'],
        // each procedure has its own, but for the shared ones
        [
            'Dim Count, Shared2: Dim Shared All\nSub A\nDim COUNT\ncount = all\nEnd Sub\nSub B\ncount = 1\nEnd Sub\nSub C\nShared count\nCOUNT = 1\nEnd Sub',
            'Dim Count, Shared2: Dim Shared All\nSub A\nDim COUNT\nCOUNT = All\nEnd Sub\nSub B\ncount = 1\nEnd Sub\nSub C\nShared Count\nCount = 1\nEnd Sub',
        ],
        // members aren't variables
        ['Const ISARRAY = 1\nType T\nisarray As Long\nEnd Type\nDim v As T\nV.ISARRAY = isarray', 'Const ISARRAY = 1\nType T\nisarray As Long\nEnd Type\nDim v As T\nv.isarray = ISARRAY'],
        // labels, and names never declared
        ['Dim Total\ntotal:\nGoTo total\nOther = 1: other = 2', 'Dim Total\ntotal:\nGoTo total\nOther = 1: other = 2'],
    ]);
});

test('names from included files', () => {
    const files = { '/p/lib/a.bi': 'DIM SHARED FromLib AS LONG\nTYPE Thing\nSize AS LONG\nEND TYPE', '/p/b.bm': 'SUB DoIt (x)\nEND SUB' };
    const text = "'$Include:'lib/a.bi'\nDim t As thing\nFROMLIB = T.size\ndoit 1\n'$Include:'b.bm'";
    assert.equal(format(text, files), "'$Include:'lib/a.bi'\nDim t As Thing\nFromLib = t.Size\nDoIt 1\n'$Include:'b.bm'");
});
