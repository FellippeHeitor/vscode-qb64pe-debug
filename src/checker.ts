// Shows the compiler's errors and warnings in the editor, each time a program is opened or saved.

import * as path from 'node:path';
import * as vscode from 'vscode';
import { check } from './compiler.ts';
import { readFile } from './editor.ts';
import { ProgramNames } from './names.ts';
import { readReport, type Problem } from './report.ts';
import { plain, tokenize } from './tokens.ts';

const SETTINGS = 'qb64pe-debug';
const LANGUAGES = ['qb64', 'QB64', 'qb64pe', 'QB64PE'];

interface Checked {
    includes: ReadonlySet<string>;
    problems: Problem[];
}

export function registerChecker(): vscode.Disposable[] {
    const collection = vscode.languages.createDiagnosticCollection('qb64pe');
    /** By program. An included file can have problems from several. */
    const programs = new Map<string, Checked>();
    const running = new Map<string, AbortController>();

    const show = (files: Iterable<string>) => {
        for (const file of new Set(files)) {
            const found = new Map<string, vscode.Diagnostic>();
            for (const { problems } of programs.values()) {
                for (const problem of problems) {
                    if (problem.file === file) found.set(`${problem.line}:${problem.message}`, toDiagnostic(problem));
                }
            }
            collection.set(vscode.Uri.file(file), [...found.values()]);
        }
    };
    const store = (program: string, checked: Checked | undefined) => {
        const before = programs.get(program)?.problems ?? [];
        if (checked) programs.set(program, checked);
        else programs.delete(program);
        show([...before, ...(checked?.problems ?? [])].map(({ file }) => file));
    };
    const forget = (program: string) => {
        running.get(program)?.abort();
        store(program, undefined);
    };

    const run = async (program: string): Promise<void> => {
        const uri = vscode.Uri.file(program);
        const settings = vscode.workspace.getConfiguration(SETTINGS, uri);
        const compiler = settings.get<string>('compilerPath');
        if (!settings.get('checkOnSave') || !compiler) return forget(program);
        running.get(program)?.abort();
        const controller = new AbortController();
        running.set(program, controller);
        try {
            const includes = new ProgramNames(program, readFile(program) ?? '', readFile).includes;
            const log = await check(compiler, program, controller.signal);
            if (log !== undefined && !controller.signal.aborted) store(program, { includes, problems: readReport(log, program, includes) });
        } catch {
            // the compiler isn't there: debugging tells
        } finally {
            if (running.get(program) === controller) running.delete(program);
        }
    };

    const opened = (document: vscode.TextDocument) => {
        // a file with changes is checked once they're saved
        if (isProgram(document) && !document.isDirty) void run(document.fileName);
    };
    const checkOpen = () => vscode.window.visibleTextEditors.forEach(({ document }) => opened(document));
    checkOpen();

    return [
        collection,
        // not every document VS Code reads, such as those a search goes through
        vscode.window.onDidChangeVisibleTextEditors((editors) => {
            for (const { document } of editors) if (!programs.has(document.fileName) && !running.has(document.fileName)) opened(document);
        }),
        vscode.workspace.onDidSaveTextDocument((document) => {
            if (document.uri.scheme !== 'file') return;
            if (isProgram(document)) void run(document.fileName);
            for (const [program, { includes }] of programs) {
                if (includes.has(document.fileName)) void run(program);
            }
        }),
        vscode.workspace.onDidCloseTextDocument((document) => {
            if (document.uri.scheme === 'file') forget(document.fileName);
        }),
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (!event.affectsConfiguration(`${SETTINGS}.checkOnSave`) && !event.affectsConfiguration(`${SETTINGS}.compilerPath`)) return;
            [...programs.keys()].forEach(forget);
            checkOpen();
        }),
        { dispose: () => running.forEach((controller) => controller.abort()) },
    ];
}

/** Included files are checked with the program that includes them. */
function isProgram(document: vscode.TextDocument): boolean {
    return document.uri.scheme === 'file' && LANGUAGES.includes(document.languageId) && path.extname(document.fileName).toLowerCase() === '.bas';
}

function toDiagnostic({ file, line, message, severity, unused }: Problem): vscode.Diagnostic {
    const text = readFile(file)?.split(/\r\n|\r|\n/)[line - 1] ?? '';
    // the compiler gives a line, but an unused variable can be found in it
    const name = unused && tokenize(text).tokens.find((token) => token.kind === 'name' && plain(token.text) === plain(unused));
    const start = name ? name.start : text.length - text.trimStart().length;
    const end = name ? name.end : Math.max(start + 1, text.trimEnd().length);
    const diagnostic = new vscode.Diagnostic(
        new vscode.Range(line - 1, start, line - 1, end),
        message,
        severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
    );
    diagnostic.source = 'QB64pe';
    if (name) diagnostic.tags = [vscode.DiagnosticTag.Unnecessary];
    return diagnostic;
}
