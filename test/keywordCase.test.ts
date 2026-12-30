import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findCorrections, type Style } from '../src/keywordCase.ts';

function correct(text: string, style: Style = 'CamelCase', first = 0, last = Infinity): string {
    const lines = text.split('\n');
    for (const { line, start, end, text: word } of findCorrections(lines, first, last, style).reverse()) {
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
