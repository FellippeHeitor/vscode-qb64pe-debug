import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { before, test } from 'node:test';
import * as oniguruma from 'vscode-oniguruma';
import * as textmate from 'vscode-textmate';

let grammar: textmate.IGrammar;

before(async () => {
    await oniguruma.loadWASM(fs.readFileSync('node_modules/vscode-oniguruma/release/onig.wasm'));
    const registry = new textmate.Registry({
        onigLib: Promise.resolve({
            createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns),
            createOnigString: (text) => new oniguruma.OnigString(text),
        }),
        loadGrammar: async () => textmate.parseRawGrammar(fs.readFileSync('syntaxes/qb64.tmLanguage.json', 'utf8'), 'qb64.json'),
    });
    grammar = (await registry.loadGrammar('source.qb64'))!;
});

const SHORT: [RegExp, string][] = [
    [/^comment/, 'comment'], [/directive/, 'meta'], [/^string/, 'string'], [/^constant.numeric/, 'number'], [/^constant/, 'constant'],
    [/name.label/, 'label'], [/name.function/, 'procedure'], [/name.type/, 'type'], [/^storage/, 'type'], [/^keyword.control/, 'control'],
    [/^keyword.operator.word/, 'operator'], [/declaration$/, 'declare'], [/option$/, 'option'], [/^support/, 'command'],
];

/** The colored parts of a line, as "text kind". Names and symbols are left out. */
function colors(text: string): string[] {
    const parts: [string, string][] = [];
    let state: textmate.StateStack = textmate.INITIAL;
    for (const line of text.split('\n')) {
        const result = grammar.tokenizeLine(line, state);
        state = result.ruleStack;
        for (const { startIndex, endIndex, scopes } of result.tokens) {
            const names = scopes.map((scope) => scope.replace(/\.qb64$/, ''));
            const kind = SHORT.find(([pattern]) => names.some((name) => pattern.test(name)))?.[1];
            const part = line.slice(startIndex, endIndex);
            if (!kind || !part) continue;
            const last = parts[parts.length - 1];
            if (last?.[1] === kind && /^(string|comment)$/.test(kind)) last[0] += part;
            else parts.push([part.trim(), kind]);
        }
    }
    return parts.map(([part, kind]) => `${part} ${kind}`);
}

const cases: [string, string[]][] = [
    ['IF a THEN PRINT "x: y" ELSE END', ['IF control', 'THEN control', 'PRINT command', '"x: y" string', 'ELSE control', 'END control']],
    ['PRINT "open\nCLS', ['PRINT command', '"open string', 'CLS command']],
    ["x = 1 ' note IF", ['1 number', "' note IF comment"]],
    ['CLS: REM note', ['CLS command', 'REM note comment']],
    ['remark = 1: rem$ = "a"', ['1 number', '"a" string']],
    ['dim shared p as Player, n as _unsigned long', ['dim declare', 'shared declare', 'as declare', 'Player type', 'as declare', '_unsigned type', 'long type']],
    ['DIM s AS STRING * 5', ['DIM declare', 'AS declare', 'STRING type', '5 number']],
    ['TYPE Player', ['TYPE declare', 'Player type']],
    ['len AS LONG', ['AS declare', 'LONG type']],
    ['STATIC AS LONG n', ['STATIC declare', 'AS declare', 'LONG type']],
    ['END TYPE', ['END control', 'TYPE declare']],
    ['FUNCTION Twice& (n AS LONG)', ['FUNCTION declare', 'Twice& procedure', 'AS declare', 'LONG type']],
    ['EXIT FUNCTION', ['EXIT control', 'FUNCTION declare']],
    // these look like keywords
    ['name$ = p.len + p(1).left + time.step', ['1 number']],
    ['prints = _TRUE AND lenx', ['_TRUE constant', 'AND operator']],
    ['x = LEFT$(a$, 2) + left', ['LEFT$ command', '2 number']],
    ['PRINT#1, a; USING "#"; b', ['PRINT command', '1 number', 'USING option', '"#" string']],
    ['? 5', ['? command', '5 number']],
    ['x = &HFF& + 1.5E-3 + .5 - 2## + a1', ['&HFF& number', '1.5E-3 number', '.5 number', '2## number']],
    ['again: x = 1: GOTO again', ['again label', '1 number', 'GOTO control', 'again label']],
    ['CLS: BEEP', ['CLS command', 'BEEP command']],
    ['10 GOSUB 200', ['10 label', 'GOSUB control', '200 label']],
    ['ON ERROR RESUME NEXT', ['ON control', 'ERROR command', 'RESUME control', 'NEXT control']],
    ['OPEN f$ FOR INPUT AS f: x = 1', ['OPEN command', 'FOR control', 'INPUT command', 'AS declare', '1 number']],
    ['DATA two words,-2.5,"three, 3": CLS', ['DATA declare', 'two words string', '-2.5 number', '"three, 3" string', 'CLS command']],
    ["'$INCLUDE:'lib/a.bi'", ['$INCLUDE meta', "'lib/a.bi' string"]],
    ["$INCLUDE: 'a.bi'", ['$INCLUDE meta', "'a.bi' string"]],
    ['$CONSOLE:ONLY', ['$CONSOLE meta', 'ONLY option']],
    ['$IF WIN THEN', ['$IF meta', 'THEN control']],
    ['m = _MEM(x): o = _OFFSET(x)', ['_MEM command', '_OFFSET command']],
    ['_glBegin _GL_LINES', ['_glBegin command', '_GL_LINES constant']],
    ['CALL Foo(1)', ['CALL control', 'Foo procedure', '1 number']],
];

for (const [text, expected] of cases) test(`colors ${JSON.stringify(text)}`, () => assert.deepEqual(colors(text), expected));
