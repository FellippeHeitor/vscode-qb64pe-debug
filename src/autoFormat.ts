// Corrects the keywords, names and spaces of a line once the cursor leaves it, and of a whole file with Format Document.

import * as vscode from 'vscode';
import { readFile } from './editor.ts';
import { findCorrections, type Style } from './format.ts';
import { ProgramNames } from './names.ts';

const SETTINGS = 'qb64pe-debug';
const LANGUAGES = ['qb64', 'QB64', 'qb64pe', 'QB64PE'];

export function registerAutoFormat(): vscode.Disposable[] {
    /** Lines changed by the user and not corrected yet. */
    const changed = new WeakMap<vscode.TextDocument, Set<number>>();

    const correct = async (editor: vscode.TextEditor): Promise<void> => {
        const { document } = editor;
        const lines = changed.get(document);
        if (!lines?.size) return;
        if (!vscode.workspace.getConfiguration(SETTINGS, document).get('correctWhileTyping')) return lines.clear();
        const inUse = new Set(editor.selections.map(({ active }) => active.line));
        const ready = [...lines].filter((line) => !inUse.has(line));
        if (ready.length === 0) return;
        ready.forEach((line) => lines.delete(line));
        const edits = corrections(document, ready.map((line) => [line, line]));
        if (edits.length === 0) return;
        // part of the same step as the typing, to be undone with it
        const options = { undoStopBefore: false, undoStopAfter: false };
        correcting = document;
        const done = await editor.edit((builder) => edits.forEach(({ range, newText }) => builder.replace(range, newText)), options);
        correcting = undefined;
        // something was typed in the meantime: the next move of the cursor tries again
        if (!done) ready.filter((line) => line < document.lineCount).forEach((line) => lines.add(line));
    };
    let correcting: vscode.TextDocument | undefined;

    return [
        vscode.languages.registerDocumentFormattingEditProvider(LANGUAGES, {
            provideDocumentFormattingEdits: (document) => corrections(document, [[0, document.lineCount - 1]]),
        }),
        vscode.languages.registerDocumentRangeFormattingEditProvider(LANGUAGES, {
            provideDocumentRangeFormattingEdits: (document, range) => corrections(document, [[range.start.line, range.end.line]]),
        }),
        vscode.workspace.onDidChangeTextDocument(({ document, contentChanges, reason }) => {
            if (contentChanges.length === 0 || !LANGUAGES.includes(document.languageId)) return;
            // not what others change, such as a file reloaded after a git checkout
            const byUser =
                reason === undefined && document.isDirty && document === vscode.window.activeTextEditor?.document && document !== correcting;
            let lines = changed.get(document) ?? new Set<number>();
            for (const change of contentChanges) lines = moveLines(lines, change, document, byUser);
            changed.set(document, lines);
        }),
        vscode.window.onDidChangeTextEditorSelection(({ textEditor }) => void correct(textEditor)),
    ];
}

/** Keeps the numbers of the lines right after a change, and adds the ones it changed. */
function moveLines(
    lines: Set<number>,
    { range, text }: vscode.TextDocumentContentChangeEvent,
    document: vscode.TextDocument,
    add: boolean,
): Set<number> {
    const { start, end } = range;
    const inserted = text.split(/\r\n|\r|\n/);
    const added = inserted.length - 1;
    const moved = new Set<number>();
    for (const line of lines) {
        if (line <= start.line) moved.add(line);
        else if (line > end.line) moved.add(line + added - (end.line - start.line));
        else moved.add(start.line + added);
    }
    // text that was after the cursor when Enter was pressed
    if (lines.has(start.line) && added > 0) moved.add(start.line + added);
    if (!add) return moved;
    for (const [index, part] of inserted.entries()) {
        const line = start.line + index;
        if (line >= document.lineCount) break;
        // a new line, or an indentation, doesn't change the text around it
        const indentation = document.lineAt(line).firstNonWhitespaceCharacterIndex;
        const blank = part.trim() === '' && (added > 0 || start.character + part.length <= indentation);
        if (!blank) moved.add(line);
    }
    return moved;
}

function corrections(document: vscode.TextDocument, ranges: [number, number][]): vscode.TextEdit[] {
    const settings = vscode.workspace.getConfiguration(SETTINGS, document);
    const text = document.getText();
    const lines = text.split(/\r\n|\r|\n/);
    const options = {
        keywords: settings.get<Style>('keywordCase', 'CamelCase'),
        spacing: settings.get('correctSpacing', true),
        names: settings.get('correctNames', true) ? new ProgramNames(document.fileName, text, readFile) : undefined,
    };
    return ranges
        .flatMap(([first, last]) => findCorrections(lines, first, last, options))
        .map(({ line, start, end, text }) => vscode.TextEdit.replace(new vscode.Range(line, start, line, end), text));
}
