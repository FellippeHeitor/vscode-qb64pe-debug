// What can be typed at a position: the program's names, and QB64's keywords.

import { isInType, spell, type Style } from './format.ts';
import { keywords } from './keywords.ts';
import type { Kind, Name, ProgramNames } from './names.ts';
import { builtinSyntax, labelsAround, scopeOf, usedNames } from './navigation.ts';
import { tokenize } from './tokens.ts';

export interface Suggestion {
    text: string;
    kind: Kind | 'label' | 'keyword';
    detail?: string;
    /** To show its comment. */
    name?: Name;
}

export interface Suggestions {
    /** Where the word being typed starts. */
    start: number;
    items: Suggestion[];
}

const TYPES = ['_Bit', '_Byte', 'Integer', 'Long', '_Integer64', '_Offset', '_Unsigned', 'Single', 'Double', '_Float', 'String', '_MEM'];
const DECLARATIONS = /^(DIM|REDIM|STATIC|COMMON|CONST)$/;

export function findSuggestions(
    file: string,
    lines: readonly string[],
    line: number,
    column: number,
    names: ProgramNames,
    style: Style,
): Suggestions | undefined {
    const before = (lines[line] ?? '').slice(0, column);
    const start = column - /(?:(?<![\w$])\$)?\w*$/.exec(before)![0].length;
    const typed = before.slice(start);
    const { tokens, comment } = tokenize(before.slice(0, start));
    const last = tokens[tokens.length - 1];
    if (comment || (last?.kind === 'string' && !/^".*"$/s.test(last.text))) return undefined;
    // 5x, &HFF and a suffix, as in name$
    if (/^\d/.test(typed) || /&$/.test(before.slice(0, start)) || (typed === '' && /[$%&!#~`]$/.test(before))) return undefined;

    const word = (text: string): Suggestion => ({ text: spell(text, style), kind: 'keyword', detail: builtinSyntax(text)[0] });
    const own = (name: Name): Suggestion => ({ text: name.text + name.suffix, kind: name.kind, detail: name.code, name });
    const answer = (items: Suggestion[]): Suggestions => ({ start, items });
    const scope = scopeOf(lines, line, names);

    if (before[start - 1] === '.') {
        // looked up with a name nobody uses in the place of the one being typed
        const { tokens } = tokenize(`${before.slice(0, start)}zz__`);
        const parts = names.lookup(tokens, scope).get(tokens[tokens.length - 1]);
        const owner = parts?.[parts.length - 1].owner;
        return owner === undefined ? undefined : answer(names.membersOf(owner).map(own));
    }

    if (typed.startsWith('$')) {
        return tokens.length > 0 ? undefined : answer(keywords.filter((text) => text.startsWith('$')).map(word));
    }
    // since the last colon, THEN or ELSE
    let begin = tokens.length;
    while (begin > 0 && !/^(:|THEN|ELSE)$/i.test(tokens[begin - 1].text)) begin--;
    const statement = tokens.slice(begin).map((token) => token.text.toUpperCase());
    const [first] = statement;
    const previous = statement[statement.length - 1];
    if (first === 'DATA' || tokens[0]?.text.startsWith('$')) return undefined;

    if (previous === 'AS' || previous === '_UNSIGNED') {
        if (/^(OPEN|NAME)$/.test(first)) return undefined;
        const types = previous === 'AS' ? TYPES : TYPES.filter((type) => /^(_Bit|_Byte|Integer|Long|_Integer64|_Offset)$/.test(type));
        return answer([...(previous === 'AS' ? names.typeNames.map(own) : []), ...types.map(word)]);
    }
    if (isInType(lines, line)) return answer(['As', 'End', 'Type', 'String'].map(word));
    if (/^(SUB|FUNCTION|TYPE)$/.test(first ?? '')) return statement.length > 2 ? answer(['As'].map(word)) : undefined;
    if (/^(GOTO|GOSUB|RESTORE|RESUME)$/.test(previous ?? '')) {
        const labels = labelsAround(file, lines, line, names).map(({ text }): Suggestion => ({ text, kind: 'label' }));
        return answer(previous === 'RESUME' ? [...labels, word('Next')] : labels);
    }
    if (first === 'SHARED') return answer([...names.mainVariables.map(own), word('As')]);
    if (DECLARATIONS.test(first ?? '')) {
        // a new name goes here, except that REDIM can take an old one
        const depth = statement.filter((text) => text === '(').length - statement.filter((text) => text === ')').length;
        const isNew = /^(DIM|REDIM|STATIC|COMMON|CONST|SHARED|_PRESERVE|_RETAIN|,)$/.test(previous) && depth === 0;
        if (isNew) {
            const arrays = first === 'REDIM' ? names.visible(scope).filter((name) => name.array).map(own) : [];
            return answer([...arrays, ...(previous === ',' || first === 'CONST' ? [] : ['Shared', '_Preserve', 'As'].map(word))]);
        }
    }

    const known = names.visible(scope).map(own);
    const taken = new Set(known.map(({ text }) => text.toUpperCase()));
    const used = [...usedNames(file, lines, line, names).values()]
        // not the one being typed
        .filter(({ text, place }) => !taken.has(text.toUpperCase()) && !(place.line === line && place.start === start))
        .map(({ text }): Suggestion => ({ text, kind: 'variable' }));
    const ownNames = [...known, ...used];
    const all = new Set(ownNames.map(({ text }) => text.toUpperCase()));
    return answer([...ownNames, ...keywords.filter((text) => !text.startsWith('$') && !all.has(text.toUpperCase())).map(word)]);
}
