// Writes syntaxes/qb64.tmLanguage.json and src/keywords.ts from the keywords in QB64pe's source.
// Usage: node scripts/grammar.mjs [QB64pe folder]
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const root = process.argv[2] ?? path.join(os.homedir(), 'git/QB64pe');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/);

const keywords = new Set(['_FREEFILE']); // missing from the compiler's list
for (const line of read('source/subs_functions/syntax_highlighter_list.bas')) {
    const names = /^"([^"]*)"/.exec(line)?.[1] ?? '';
    for (const name of names.split('@')) if (/^[$\w]/.test(name)) keywords.add(name);
}

const constants = new Set();
for (const line of read('internal/support/include/beforefirstline.bi')) {
    if (!/^\s*CONST\s/i.test(line)) continue;
    for (const [, name] of line.replace(/"[^"]*"/g, '""').matchAll(/(?:CONST|,)\s+(_\w+)\s*=/gi)) constants.add(name.toUpperCase());
}

// How the IDE capitalizes them, wherever its source has them written that way.
const spelling = new Map();
const spell = (word) => {
    if (keywords.has(word.toUpperCase())) spelling.set(word.toUpperCase(), word);
};
const mixed = ['_AndAlso', '_OrElse', '_ExplicitArray', 'EndIf', '$EndIf', '_NumLock', '_ScrollLock', 'InterruptX', 'ErDev', 'ErDev$', 'UEvent',
    'CDecl', 'CustomType', '$NoPrefix', '$MidiSoundFont'];
const sources = ['subs_functions/subs_functions.bas', 'qb64pe.bas', 'ide/ide_methods.bas'].map((file) => read(`source/${file}`).join('\n'));
for (const [, texts] of sources.join('\n').matchAll(/(?:SCase2?\$ ?\(|id\.(?:specialformat|secondarg\w+|hr_syntax) = )"([^"]*)"/gi)) {
    for (const [word] of texts.matchAll(/(?:^|(?<=[^\w$]))[$_]?[A-Z]\w*\$?/g)) if (word !== word.toUpperCase()) spell(word);
}
for (const [, name] of sources[0].matchAll(/id\.n = "(\w+)"/g)) for (const word of [name, `${name}$`]) spell(word);
for (const [, names] of read('source/ide/ide_export.bas').join('\n').matchAll(/gl\$ = "([^"]*)"/g)) names.split('@').forEach(spell);
for (const file of fs.readdirSync(path.join(root, 'internal/support/include'))) {
    for (const [, name] of read(`internal/support/include/${file}`).join('\n').matchAll(/_IKW(_\w+\$?)/g)) spell(name);
}
mixed.forEach(spell);
// the IDE does the same with the rest
const camelCase = [...keywords].map(
    (word) => spelling.get(word) ?? word.toLowerCase().replace(/^[$_]*[a-z]/, (start) => start.toUpperCase()),
);

const words = (text) => text.trim().split(/\s+/);
/** Takes these out of the keywords, so that what's left are the commands. */
const take = (text) => {
    const list = words(text);
    for (const word of list) if (!keywords.delete(word)) throw new Error(`${word} isn't a keyword`);
    return list;
};

const metacommands = [...keywords].filter((word) => word.startsWith('$'));
metacommands.forEach((word) => keywords.delete(word));
const allWords = [...keywords];

const control = take(`CALL CALLS CASE CHAIN DO ELSE ELSEIF END ENDIF EXIT FOR GOSUB GOTO IF LOOP NEXT ON RESUME RETURN RUN SELECT EVERYCASE
    STEP STOP SYSTEM THEN TO UNTIL WEND WHILE _CONTINUE _EXIT`);
const operators = take('AND EQV IMP IS MOD NOT OR XOR _ANDALSO _NEGATE _ORELSE');
const types = take('DOUBLE INTEGER LONG SINGLE STRING _BIT _BYTE _FLOAT _INTEGER64 _MEM _OFFSET _UNSIGNED');
const declarations = take(`ALIAS ANY AS BASE BYVAL CDECL COMMON CONST CUSTOMTYPE DATA DECLARE DEF DEFDBL DEFINT DEFLNG DEFSNG DEFSTR DIM DYNAMIC
    FN FUNCTION LET LIBRARY OPTION REDIM SHARED STATIC SUB TYPE _DEFINE _DYNAMIC _EXPLICIT _EXPLICITARRAY _PRESERVE _RETAIN _STATIC`);
const options = take(`ABSOLUTE ACCESS APPEND BINARY OFF ONLY OUTPUT RANDOM SEG SIGNAL SMOOTH STRETCH USING _ALL _ANTICLOCKWISE _AUTO _BEHIND
    _CLEAR _CLIP _CLOCKWISE _DISABLE _DONTWAIT _FILLBACKGROUND _HARDWARE _HARDWARE1 _HIDE _KEEPBACKGROUND _MIDDLE _NONE _OFF _ONLY
    _ONLYBACKGROUND _ONTOP _SEAMLESS _SHOW _SMOOTH _SMOOTHSHRUNK _SMOOTHSTRETCHED _SOFTWARE _SQUAREPIXELS _STRETCH _TOGGLE`);
take('REM');

/** Any of the words. They share their beginnings, which is many times faster than a list. */
function any(list) {
    const root = {};
    for (const word of list) {
        let node = root;
        for (const letter of word) node = node[letter] ??= {};
        node.end = true;
    }
    const write = (node) => {
        const branches = Object.keys(node)
            .filter((key) => key !== 'end')
            .sort()
            .map((letter) => (letter === '$' ? '\\$' : letter) + write(node[letter]));
        if (branches.length === 0) return '';
        if (branches.length === 1 && !node.end) return branches[0];
        return `(?:${branches.join('|')})${node.end ? '?' : ''}`;
    };
    return `(?:${write(root)})`;
}
// \b comes first because it's much faster than looking behind at every character;
// a name with a suffix, as in name$, or with periods isn't the keyword; PRINT#1 is
const whole = (pattern) => `(?i)\\b(?<![.$])${pattern}(?![\\w.$%&!~\`]|#(?!\\d))`;
const NAME = '[A-Za-z_][\\w.]*';
const SUFFIX = '(?:[~%&!#$`]+\\d*)?';

const grammar = {
    information_for_contributors: ["Generated by scripts/grammar.mjs from QB64pe's source. Don't edit."],
    name: 'QB64',
    scopeName: 'source.qb64',
    patterns: [{ include: '#line-start' }, { include: '#code' }],
    repository: {
        'line-start': {
            patterns: [
                { match: '^\\s*(\\d+)\\b(?!\\s*[.])', captures: { 1: { name: 'entity.name.label.qb64' } } },
                {
                    match: `(?i)^\\s*(?!${any(allWords)}\\s*:)(${NAME})\\s*(:)`,
                    captures: { 1: { name: 'entity.name.label.qb64' }, 2: { name: 'punctuation.separator.qb64' } },
                },
            ],
        },
        code: {
            patterns: [
                'comments', 'metacommands', 'strings', 'data', 'procedures', 'types', 'files', 'jumps', 'numbers', 'members', 'words', 'operators',
            ].map((name) => ({ include: `#${name}` })),
        },
        comments: {
            patterns: [
                {
                    // these work inside of a comment too
                    match: `(?i)('|\\b(?<![.$])REM\\b)\\s*(\\$(?:INCLUDE|DYNAMIC|STATIC|FORMAT))\\b(?:\\s*(:)\\s*('[^']*'?))?(.*)$`,
                    captures: {
                        1: { name: 'punctuation.definition.comment.qb64' },
                        2: { name: 'keyword.control.directive.qb64' },
                        3: { name: 'punctuation.separator.qb64' },
                        4: { name: 'string.quoted.single.include.qb64' },
                        5: { name: 'comment.line.qb64' },
                    },
                },
                { match: "'.*$", name: 'comment.line.apostrophe.qb64' },
                { match: '(?i)\\b(?<![.$])REM(?![\\w.$%&!#~`]).*$', name: 'comment.line.rem.qb64' },
            ],
        },
        metacommands: {
            patterns: [
                {
                    match: "(?i)(\\$INCLUDE)\\s*(:)\\s*('[^']*'?)",
                    captures: {
                        1: { name: 'keyword.control.directive.qb64' },
                        2: { name: 'punctuation.separator.qb64' },
                        3: { name: 'string.quoted.single.include.qb64' },
                    },
                },
                { match: `(?i)(?<![\\w$])(?:\\$END\\s+IF|${any(metacommands)})\\b`, name: 'keyword.control.directive.qb64' },
            ],
        },
        strings: {
            patterns: [
                {
                    begin: '"',
                    end: '"|$',
                    beginCaptures: { 0: { name: 'punctuation.definition.string.begin.qb64' } },
                    endCaptures: { 0: { name: 'punctuation.definition.string.end.qb64' } },
                    name: 'string.quoted.double.qb64',
                },
            ],
        },
        data: {
            begin: whole('DATA'),
            end: '(?=:)|$',
            beginCaptures: { 0: { name: 'keyword.other.declaration.qb64' } },
            patterns: [
                { include: '#strings' },
                { match: '(?<=[\\s,])[+-]?(?=[\\d.&])[\\w.&+-]+(?=\\s*(?:[,:]|$))', name: 'constant.numeric.qb64' },
                { match: ',', name: 'punctuation.separator.qb64' },
                { match: '[^\\s,:"][^,:"]*', name: 'string.unquoted.qb64' },
            ],
        },
        procedures: {
            patterns: [
                { match: '(?i)\\b(?<![.$])(END|EXIT)\\s+(SUB|FUNCTION|TYPE|DECLARE)\\b', captures: { 1: { name: 'keyword.control.qb64' }, 2: { name: 'keyword.other.declaration.qb64' } } },
                {
                    match: `(?i)\\b(?<![.$])(SUB|FUNCTION)\\s+(${NAME}${SUFFIX})`,
                    captures: { 1: { name: 'keyword.other.declaration.qb64' }, 2: { name: 'entity.name.function.qb64' } },
                },
                {
                    match: `(?i)\\b(?<![.$])(CALL)\\s+(${NAME})`,
                    captures: { 1: { name: 'keyword.control.qb64' }, 2: { name: 'entity.name.function.qb64' } },
                },
            ],
        },
        types: {
            patterns: [
                // a member of a TYPE
                { match: `(?i)^\\s*(?!${any(declarations)}\\b)${NAME}(?=\\s+AS\\s)`, name: 'variable.other.qb64' },
                {
                    match: `(?i)^\\s*(TYPE)\\s+(${NAME})`,
                    captures: { 1: { name: 'keyword.other.declaration.qb64' }, 2: { name: 'entity.name.type.qb64' } },
                },
                // AS Player, but not AS LONG, AS #1 or AS name$
                {
                    match: `(?i)\\b(?<![.$])(AS)\\s+(?!${any([...types, ...declarations, ...options])}\\b)(${NAME})(?![\\w.$%&!#~\`])`,
                    captures: { 1: { name: 'keyword.other.declaration.qb64' }, 2: { name: 'entity.name.type.qb64' } },
                },
            ],
        },
        files: {
            // OPEN ... AS f: what follows isn't a type
            begin: whole('OPEN'),
            end: "(?=[:'])|$",
            beginCaptures: { 0: { name: 'support.function.qb64' } },
            patterns: ['strings', 'numbers', 'members', 'words', 'operators'].map((name) => ({ include: `#${name}` })),
        },
        jumps: {
            match: `(?i)\\b(?<![.$])(GOTO|GOSUB|RESTORE|RESUME(?!\\s+NEXT\\b))\\s+(${NAME}|\\d+)(?![\\w.])`,
            captures: { 1: { name: 'keyword.control.qb64' }, 2: { name: 'entity.name.label.qb64' } },
        },
        numbers: {
            patterns: [
                { match: '(?i)&(?:H[0-9A-F]+|O[0-7]+|B[01]+)(?:~?(?:%%|&&|%&|[%&]))?', name: 'constant.numeric.qb64' },
                { match: '(?i)\\b(?<!\\.)\\d+\\.?\\d*(?:[EDF][+-]?\\d+)?(?:~?(?:%%|&&|%&|[%&])|##?|!)?(?![\\w.])', name: 'constant.numeric.qb64' },
                { match: '(?i)\\.(?<![\\w.]\\.)\\d+(?:[EDF][+-]?\\d+)?(?:~?(?:%%|&&|%&|[%&])|##?|!)?(?![\\w.])', name: 'constant.numeric.qb64' },
            ],
        },
        // the members of a TYPE and names with periods can be like keywords
        members: {
            patterns: [`\\.(?<=[\\w)$]\\.)${NAME}`, `\\b${NAME}\\.[\\w.]+`].map((match) => ({ match, name: 'variable.other.qb64' })),
        },
        words: {
            patterns: [
                { match: whole(any(control)), name: 'keyword.control.qb64' },
                { match: whole(any(operators)), name: 'keyword.operator.word.qb64' },
                // _OFFSET and _MEM are functions as well
                { match: whole('(?:_OFFSET|_MEM)(?=\\s*\\()'), name: 'support.function.qb64' },
                { match: whole(any(types)), name: 'storage.type.qb64' },
                { match: whole(any(declarations)), name: 'keyword.other.declaration.qb64' },
                { match: whole(any(options)), name: 'keyword.other.option.qb64' },
                { match: whole(`(?:_GL_\\w+|${any(constants)})`), name: 'constant.language.qb64' },
                { match: whole(any(keywords)), name: 'support.function.qb64' },
                { match: '\\?', name: 'support.function.qb64' },
                // so that the end of a name isn't taken for something else
                { match: `${NAME}${SUFFIX}`, name: 'variable.other.qb64' },
            ],
        },
        operators: {
            patterns: [
                { match: '<>|<=|>=|=<|=>|><|[-+*/\\\\^=<>]', name: 'keyword.operator.qb64' },
                { match: '[,;:]', name: 'punctuation.separator.qb64' },
            ],
        },
    },
};

fs.writeFileSync(new URL('../syntaxes/qb64.tmLanguage.json', import.meta.url), JSON.stringify(grammar, null, 2) + '\n');
const list = (names) => `[\n${names.map((name) => `    ${JSON.stringify(name)},\n`).join('')}]`.replace(/"/g, "'");
fs.writeFileSync(
    new URL('../src/keywords.ts', import.meta.url),
    `// Generated by scripts/grammar.mjs from QB64pe's source. Don't edit.\n\n` +
        `export const keywords = ${list(camelCase)};\n\nexport const constants = ${list([...constants])};\n`,
);
console.log(`${allWords.length} keywords, ${metacommands.length} metacommands, ${constants.size} constants`);
