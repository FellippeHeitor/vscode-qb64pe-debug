// What the extension adds to the editor: values while paused, and help with calls.

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { findSuggestions, type Suggestion } from './completion.ts';
import { findProcedures } from './declarations.ts';
import { spell, type Style } from './format.ts';
import { findCandidates } from './inlineValues.ts';
import { ProgramNames, type Kind, type Name, type Place } from './names.ts';
import { builtinSyntax, commentOf, describe, findTarget, labelAt, wikiPage } from './navigation.ts';
import { findHelp, textBefore } from './signatures.ts';

/** Longer values are cut, to leave room for the others in the line. */
const MAX_VALUE = 40;

// by name too, for .bas files set to be another language, such as Visual Basic
const FILES: vscode.DocumentSelector = [
    { pattern: '**/*.{[bB][aA][sS],[bB][iI],[bB][mM]}' },
    ...['qb64', 'QB64', 'qb64pe', 'QB64PE'].map((language) => ({ language })),
];

export function registerEditorFeatures(debugType: string): vscode.Disposable[] {
    return [
        vscode.languages.registerInlineValuesProvider(FILES, {
            provideInlineValues: (document, range, context, token) =>
                provideInlineValues(debugType, document, range, context, token),
        }),
        vscode.languages.registerSignatureHelpProvider(FILES, { provideSignatureHelp }, '(', ',', ' '),
        vscode.languages.registerDefinitionProvider(FILES, { provideDefinition }),
        vscode.languages.registerHoverProvider(FILES, { provideHover }),
        vscode.languages.registerDocumentSymbolProvider(FILES, { provideDocumentSymbols }, { label: 'QB64' }),
        vscode.languages.registerCompletionItemProvider(FILES, { provideCompletionItems, resolveCompletionItem }, '.', '$'),
    ];
}

async function provideInlineValues(
    debugType: string,
    document: vscode.TextDocument,
    range: vscode.Range,
    context: vscode.InlineValueContext,
    token: vscode.CancellationToken,
): Promise<vscode.InlineValue[]> {
    const session = vscode.debug.activeDebugSession;
    if (session?.type !== debugType) return [];
    const paused = context.stoppedLocation.end.line + 1;
    const candidates = findCandidates(document.getText(), range.start.line + 1, range.end.line + 1, paused);

    const values = new Map<string, Promise<string | undefined>>();
    const evaluate = async (expression: string): Promise<string | undefined> => {
        try {
            const answer = await session.customRequest('evaluate', { expression, frameId: context.frameId, context: 'watch' });
            // whole arrays and TYPEs have no value to show
            if (answer.variablesReference || answer.presentationHint?.attributes?.includes('readOnly')) return undefined;
            const value: string = answer.result;
            return value.length > MAX_VALUE ? `${value.slice(0, MAX_VALUE)}…` : value;
        } catch {
            return undefined; // not a variable
        }
    };
    const shown = await Promise.all(
        candidates.map(async ({ line, column, endColumn, expression }) => {
            const key = expression.toUpperCase();
            if (!values.has(key)) values.set(key, evaluate(expression));
            const value = await values.get(key);
            if (value === undefined) return [];
            const place = new vscode.Range(line - 1, column - 1, line - 1, endColumn - 1);
            return [new vscode.InlineValueText(place, `${expression} = ${value}`)];
        }),
    );
    return token.isCancellationRequested ? [] : shown.flat();
}

function provideSignatureHelp(document: vscode.TextDocument, position: vscode.Position): vscode.SignatureHelp | undefined {
    const line = document.lineAt(position.line).text.slice(0, position.character);
    const before = textBefore(line, (back) => (back <= position.line ? document.lineAt(position.line - back).text : undefined));
    const text = document.getText();
    const found = findHelp(before, findProcedures(document.fileName, text, readFile), /^\s*\$NOPREFIX\b/im.test(text));
    if (!found) return undefined;

    const help = new vscode.SignatureHelp();
    help.signatures = found.signatures.map(({ label, parameters }) => {
        const signature = new vscode.SignatureInformation(label);
        signature.parameters = parameters.map((range) => new vscode.ParameterInformation(range));
        return signature;
    });
    help.activeSignature = found.active;
    help.activeParameter = found.parameter;
    return help;
}

/** Of the latest text asked about, since several features ask about the same one. */
let latest: { document: vscode.TextDocument; version: number; time: number; lines: string[]; names: ProgramNames } | undefined;

function read(document: vscode.TextDocument): { lines: string[]; names: ProgramNames } {
    const { version } = document;
    // included files can change too, so it isn't kept for long
    if (latest?.document === document && latest.version === version && Date.now() - latest.time < 1000) return latest;
    const text = document.getText();
    latest = {
        document,
        version,
        time: Date.now(),
        lines: text.split(/\r\n|\r|\n/),
        names: new ProgramNames(document.fileName, text, readFile),
    };
    return latest;
}

const toRange = ({ line, start, end }: Place) => new vscode.Range(line, start, line, end);

/** The document itself may not be a file yet. */
const toUri = (file: string, document: vscode.TextDocument) => (file === document.fileName ? document.uri : vscode.Uri.file(file));

function provideDefinition(document: vscode.TextDocument, position: vscode.Position): vscode.LocationLink[] {
    const { lines, names } = read(document);
    const target = findTarget(document.fileName, lines, position.line, position.character, names);
    if (!target || target.kind === 'keyword') return [];
    const originSelectionRange = new vscode.Range(position.line, target.start, position.line, target.end);
    if (target.kind === 'file') {
        const file = path.resolve(path.dirname(document.fileName), target.file);
        if (readFile(file) === undefined) return [];
        return [{ originSelectionRange, targetUri: toUri(file, document), targetRange: new vscode.Range(0, 0, 0, 0) }];
    }
    const place = target.kind === 'name' ? target.name.place : target.kind === 'label' ? target.label.place : target.place;
    return [{ originSelectionRange, targetUri: toUri(place.file, document), targetRange: toRange(place) }];
}

function provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
    const { lines, names } = read(document);
    const target = findTarget(document.fileName, lines, position.line, position.character, names);
    if (!target) return undefined;
    const text = new vscode.MarkdownString();
    if (target.kind === 'name') {
        text.appendCodeblock(describe(target.name), 'qb64');
        addComment(text, target.name, document);
    } else if (target.kind === 'keyword') {
        const style = vscode.workspace.getConfiguration('qb64pe-debug', document).get<Style>('keywordCase', 'CamelCase');
        const syntax = builtinSyntax(target.word);
        text.appendCodeblock(syntax.length > 0 ? syntax.join('\n') : spell(target.word, style), 'qb64');
        text.appendMarkdown(`[QB64pe wiki](${wikiPage(target.word)})`);
    } else return undefined;
    return new vscode.Hover(text, new vscode.Range(position.line, target.start, position.line, target.end));
}

function addComment(text: vscode.MarkdownString, name: Name, document: vscode.TextDocument): void {
    const comment = commentOf(name.place, (file) => (file === document.fileName ? document.getText() : readFile(file)));
    if (comment) text.appendText(comment);
}

const SYMBOLS: Record<Kind, vscode.SymbolKind> = {
    variable: vscode.SymbolKind.Variable,
    parameter: vscode.SymbolKind.Variable,
    constant: vscode.SymbolKind.Constant,
    member: vscode.SymbolKind.Field,
    sub: vscode.SymbolKind.Method,
    function: vscode.SymbolKind.Function,
    type: vscode.SymbolKind.Struct,
};

function provideDocumentSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] {
    const { lines, names } = read(document);
    const symbol = (name: Name, lastLine: number) => {
        const range = new vscode.Range(name.place.line, 0, lastLine, lines[lastLine]?.length ?? 0);
        // the name can be in a line that continues the first
        return new vscode.DocumentSymbol(name.text + name.suffix, '', SYMBOLS[name.kind], range.union(toRange(name.place)), toRange(name.place));
    };
    const symbols = names.outline.map(({ name, lastLine, members }) => {
        const found = symbol(name, lastLine);
        found.children = members.map((member) => symbol(member, member.place.line));
        return found;
    });
    lines.forEach((_, line) => {
        const label = labelAt(document.fileName, lines, line, names);
        // not numbered lines, which could be all of them
        if (!label || /^\d/.test(label.text)) return;
        const range = toRange(label.place);
        const inside = symbols.find((symbol) => symbol.range.start.line < line && symbol.range.end.line > line);
        (inside?.children ?? symbols).push(new vscode.DocumentSymbol(label.text, 'label', vscode.SymbolKind.Key, range, range));
    });
    return symbols;
}

const ITEMS: Record<Suggestion['kind'], vscode.CompletionItemKind> = {
    variable: vscode.CompletionItemKind.Variable,
    parameter: vscode.CompletionItemKind.Variable,
    constant: vscode.CompletionItemKind.Constant,
    member: vscode.CompletionItemKind.Field,
    sub: vscode.CompletionItemKind.Method,
    function: vscode.CompletionItemKind.Function,
    type: vscode.CompletionItemKind.Struct,
    label: vscode.CompletionItemKind.Reference,
    keyword: vscode.CompletionItemKind.Keyword,
};

const suggested = new WeakMap<vscode.CompletionItem, { suggestion: Suggestion; document: vscode.TextDocument }>();

function provideCompletionItems(document: vscode.TextDocument, position: vscode.Position): vscode.CompletionItem[] {
    const { lines, names } = read(document);
    const style = vscode.workspace.getConfiguration('qb64pe-debug', document).get<Style>('keywordCase', 'CamelCase');
    const found = findSuggestions(document.fileName, lines, position.line, position.character, names, style);
    if (!found) return [];
    const range = new vscode.Range(position.line, found.start, position.line, position.character);
    return found.items.map((suggestion) => {
        const { text, kind } = suggestion;
        const item = new vscode.CompletionItem(text, ITEMS[kind]);
        item.range = range;
        // the program's own first, and OpenGL's last
        item.sortText = `${kind !== 'keyword' ? 0 : /^_gl/i.test(text) ? 2 : 1}${text}`;
        suggested.set(item, { suggestion, document });
        return item;
    });
}

function resolveCompletionItem(item: vscode.CompletionItem): vscode.CompletionItem {
    const known = suggested.get(item);
    if (!known) return item;
    const { suggestion, document } = known;
    item.detail = suggestion.detail;
    const text = new vscode.MarkdownString();
    if (suggestion.name) addComment(text, suggestion.name, document);
    else if (suggestion.kind === 'keyword') text.appendMarkdown(`[QB64pe wiki](${wikiPage(suggestion.text)})`);
    if (text.value) item.documentation = text;
    return item;
}

const files = new Map<string, { modified: number; text: string }>();

/** An $INCLUDE file, with the changes not saved yet if it's open. */
export function readFile(file: string): string | undefined {
    const open = vscode.workspace.textDocuments.find((document) => document.uri.scheme === 'file' && document.fileName === file);
    if (open) return open.getText();
    try {
        const modified = fs.statSync(file).mtimeMs;
        const known = files.get(file);
        if (known?.modified === modified) return known.text;
        const text = fs.readFileSync(file, 'utf8');
        files.set(file, { modified, text });
        return text;
    } catch {
        return undefined;
    }
}
