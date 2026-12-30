// What the extension adds to the editor: values while paused, and help with calls.

import * as fs from 'node:fs';
import * as vscode from 'vscode';
import { findProcedures } from './declarations.ts';
import { findCandidates } from './inlineValues.ts';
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
