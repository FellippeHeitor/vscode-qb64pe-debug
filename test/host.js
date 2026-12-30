// Runs inside VS Code: debugs a program through the real extension.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');

exports.run = async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'qb64pe-'));
    const file = path.join(folder, 'host.bas');
    fs.copyFileSync(path.join(__dirname, 'programs/host.bas'), file);
    const document = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(document);
    vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(document.uri, new vscode.Position(13, 0)))]);

    // opening the file activates the extension, but it takes a moment
    const extension = vscode.extensions.getExtension('fellippeheitor.qb64pe-debug');
    for (let i = 0; i < 100 && !extension.isActive; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(extension.isActive);
    assert.equal(document.languageId, 'qb64');

    // help while typing a call, for the program's own procedures and QB64's
    const help = async (line, column) => {
        const position = new vscode.Position(line - 1, column);
        const found = await vscode.commands.executeCommand('vscode.executeSignatureHelpProvider', document.uri, position, ' ');
        return found && [found.signatures[found.activeSignature].label, found.activeParameter];
    };
    assert.deepEqual(await help(16, 14), ['SUB AddSquare (n AS LONG)', 0]);
    assert.deepEqual(await help(23, 6), ['ERROR codeNumber%', 0]);
    assert.equal(await help(17, 5), undefined);
    const inlineValues = async (line) => {
        const stopped = new vscode.Range(line - 1, 0, line - 1, 1);
        const values = await vscode.commands.executeCommand(
            'vscode.executeInlineValueProvider', document.uri, new vscode.Range(0, 0, 40, 0), { frameId: 1, stoppedLocation: stopped });
        return values.map(({ range, text }) => `${range.start.line + 1}: ${text}`);
    };

    await autoFormat();
    await navigation();
    await vscode.window.showTextDocument(document);

    const messages = [];
    let wake = () => undefined;
    vscode.debug.registerDebugAdapterTrackerFactory('qb64pe', {
        createDebugAdapterTracker: () => ({ onDidSendMessage: (message) => { messages.push(message); wake(); } }),
    });
    const next = async (event) => {
        const deadline = Date.now() + 20000;
        for (;;) {
            const index = messages.findIndex((message) => message.event === event);
            if (index >= 0) return messages.splice(index, 1)[0].body;
            if (Date.now() > deadline) throw new Error('no ' + event + ': ' + JSON.stringify(messages.slice(-5)));
            await new Promise((resolve) => { wake = resolve; setTimeout(resolve, 200); });
        }
    };
    const top = async () => {
        const { stackFrames } = await vscode.debug.activeDebugSession.customRequest('stackTrace', { threadId: 1 });
        return stackFrames.map((frame) => `${frame.name}:${frame.line}`).join(' < ');
    };

    // an empty configuration is what F5 sends when there is no launch.json
    assert.ok(await vscode.debug.startDebugging(undefined, process.env.EMPTY_CONFIG ? {} : { type: 'qb64pe', request: 'launch', name: 'demo', program: file }));
    assert.equal((await next('stopped')).reason, 'breakpoint');
    assert.equal(await top(), 'Main module:15');
    // the whole array has no value, and AddSquare's lines are another procedure's
    assert.deepEqual(await inlineValues(15), ['9: total = 0', '10: i = 0', '15: i = 0']);
    const session = vscode.debug.activeDebugSession;
    const { scopes } = await session.customRequest('scopes', { frameId: 1 });
    const { variables } = await session.customRequest('variables', scopes[0]);
    assert.deepEqual(variables.map((variable) => variable.name), ['total', 'i', 'Result', 'who']);
    await vscode.commands.executeCommand('workbench.action.debug.stepOver');
    await next('stopped');
    await vscode.commands.executeCommand('workbench.action.debug.stepInto');
    await next('stopped');
    assert.match(await top(), /^SUB AddSquare:\d+ < Main module:16$/);
    const stoppedLine = Number(/:(\d+)/.exec(await top())[1]);
    assert.deepEqual(await inlineValues(stoppedLine), ['27: n = 1', '28: square = 0']);
    const { dataId } = await session.customRequest('dataBreakpointInfo', { name: 'total', frameId: 1 });
    await session.customRequest('setDataBreakpoints', { breakpoints: [{ dataId }] });
    await vscode.commands.executeCommand('workbench.action.debug.continue');
    const change = await next('stopped');
    assert.equal(change.reason, 'data breakpoint');
    assert.equal(change.description, 'total changed from 0 to 1');
    assert.deepEqual((await inlineValues(31)).slice(2), ['29: square = 1', '29: n = 1', '30: total = 1', '30: square = 1', '31: n = 1', '31: square = 1']);
    await session.customRequest('setDataBreakpoints', { breakpoints: [] });
    await vscode.commands.executeCommand('workbench.action.debug.continue');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    vscode.window.activeTerminal.sendText('Ann');
    const error = await next('stopped');
    assert.equal(error.reason, 'exception');
    // Result(4) doesn't exist
    assert.deepEqual((await inlineValues(23)).slice(-3), ['19: total = 10', '21: who$ = "Ann"', '22: who$ = "Ann"']);
    const element = await vscode.commands.executeCommand('vscode.executeInlineValueProvider', document.uri, new vscode.Range(16, 0, 16, 30),
        { frameId: 1, stoppedLocation: new vscode.Range(22, 0, 22, 1) });
    assert.deepEqual(element.map(({ text }) => text), ['i = 4', 'total = 10']);
    await vscode.commands.executeCommand('workbench.action.debug.continue');
    assert.equal((await next('exited')).exitCode, 0);
    fs.rmSync(folder, { recursive: true });
    console.log('VS CODE HOST TEST PASSED');
};

/** The lines the user changes are corrected, and no others. */
async function autoFormat() {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'qb64pe-'));
    const file = path.join(folder, 'case.bas');
    const original = 'print 1\nprint 2\nprint 3\nprint 4\n';
    fs.writeFileSync(file, original);
    const document = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(document);
    const pause = () => new Promise((resolve) => setTimeout(resolve, 150));
    const type = async (text) => {
        // typing goes to whatever has the focus
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        for (const letter of text) await vscode.commands.executeCommand('type', { text: letter });
        await vscode.commands.executeCommand('hideSuggestWidget');
        await pause();
    };
    const move = async (line, character = 99) => {
        const position = document.validatePosition(new vscode.Position(line, character));
        editor.selection = new vscode.Selection(position, position);
        await pause();
    };
    const lines = () => document.getText().split('\n').slice(0, -1);

    // looking around changes nothing
    for (const line of [1, 2, 0]) await move(line);
    assert.equal(document.getText(), original);
    // Enter, and a line left with the arrows
    await type('\nif x then cls');
    assert.deepEqual(lines(), ['print 1', 'if x then cls', 'print 2', 'print 3', 'print 4']);
    await type('\n');
    assert.deepEqual(lines(), ['print 1', 'If x Then Cls', '', 'print 2', 'print 3', 'print 4']);
    await type('end');
    await move(4);
    assert.deepEqual(lines(), ['print 1', 'If x Then Cls', 'End', 'print 2', 'print 3', 'print 4']);
    // a correction that is undone stays undone
    await vscode.commands.executeCommand('undo');
    const undone = document.getText();
    await move(0);
    await move(4);
    assert.equal(document.getText(), undone);
    assert.ok(!/End/.test(undone));
    // a change made by another program, with the file open
    await document.save();
    fs.writeFileSync(file, 'cls\nprint 5\nprint 6\n');
    for (let i = 0; i < 100 && !/5/.test(document.getText()); i++) await pause();
    await move(1);
    await move(0);
    assert.equal(document.getText(), 'cls\nprint 5\nprint 6\n');
    // the whole file, on request only
    const configuration = vscode.workspace.getConfiguration();
    await configuration.update('editor.formatOnSave', true, vscode.ConfigurationTarget.Global);
    await move(0);
    await type(' ');
    await document.save();
    assert.equal(document.getText(), 'cls \nprint 5\nprint 6\n');
    await configuration.update('editor.formatOnSave', undefined, vscode.ConfigurationTarget.Global);
    // even if another extension is the formatter for everything
    await configuration.update('editor.defaultFormatter', 'esbenp.prettier-vscode', vscode.ConfigurationTarget.Global);
    assert.equal(vscode.workspace.getConfiguration('editor', document).get('defaultFormatter'), 'fellippeheitor.qb64pe-debug');
    await vscode.commands.executeCommand('editor.action.formatDocument');
    assert.equal(document.getText(), 'Cls \nPrint 5\nPrint 6\n');
    await configuration.update('qb64pe-debug.keywordCase', 'UPPERCASE', vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('editor.action.formatDocument');
    assert.equal(document.getText(), 'CLS \nPRINT 5\nPRINT 6\n');
    await configuration.update('qb64pe-debug.keywordCase', undefined, vscode.ConfigurationTarget.Global);
    // turned off
    await configuration.update('qb64pe-debug.correctWhileTyping', false, vscode.ConfigurationTarget.Global);
    await move(0);
    await type(': beep\n');
    assert.equal(lines()[0], 'CLS : beep');
    await configuration.update('qb64pe-debug.correctWhileTyping', undefined, vscode.ConfigurationTarget.Global);
    // spaces, ? and names, all at once
    await move(document.lineCount - 1);
    await type('dim Total as long\nTOTAL=4:?total\n');
    assert.deepEqual(lines().slice(-2), ['Dim Total As Long', 'Total = 4: Print Total']);
    await document.save();
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    fs.rmSync(folder, { recursive: true });
}

/** Definitions, hover, outline, suggestions and the compiler's errors. */
async function navigation() {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'qb64pe-'));
    const file = path.join(folder, 'main.bas');
    const inner = path.join(folder, 'Inner.bi');
    fs.writeFileSync(inner, 'Type Point\n    x As Long\nEnd Type\n');
    fs.writeFileSync(file, "'$Include:'Inner.bi'\nDim p As Point, unused As Long\np.x = 1\nMove 2\n' Goes there.\nSub Move (n As Long)\nEnd Sub\n");
    const document = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(document);
    const at = (command, line, column, ...more) =>
        vscode.commands.executeCommand(`vscode.execute${command}Provider`, document.uri, new vscode.Position(line - 1, column), ...more);
    const place = ([link]) => `${path.basename((link.targetUri ?? link.uri).fsPath)}:${(link.targetRange ?? link.range).start.line + 1}`;
    assert.equal(place(await at('Definition', 4, 1)), 'main.bas:6');
    assert.equal(place(await at('Definition', 3, 2)), 'Inner.bi:2');
    assert.equal(place(await at('Definition', 1, 14)), 'Inner.bi:1');
    const [hover] = await at('Hover', 4, 1);
    assert.match(hover.contents[0].value, /Sub Move \(n As Long\)[^]*Goes/);
    const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', document.uri);
    assert.deepEqual(symbols.map(({ name, range }) => [name, range.start.line, range.end.line]), [['Move', 5, 6]]);
    const members = await at('CompletionItem', 3, 2, '.');
    assert.deepEqual(members.items.map(({ label }) => label), ['x']);

    // errors go to their own file, and away once they're corrected
    const problems = async (uri, count) => {
        const found = () => vscode.languages.getDiagnostics(uri).filter(({ source }) => source === 'QB64pe');
        for (let i = 0; i < 200 && found().length !== count; i++) await new Promise((resolve) => setTimeout(resolve, 50));
        return found().map(({ message, range }) => `${range.start.line + 1}: ${message}`);
    };
    // (n isn't used either)
    const warnings = await problems(document.uri, 2);
    assert.equal(warnings[0], '2: Unused variable: unused& LONG');
    const included = await vscode.workspace.openTextDocument(inner);
    const change = async (range, text) => {
        const edit = new vscode.WorkspaceEdit();
        edit.replace(included.uri, range, text);
        await vscode.workspace.applyEdit(edit);
        await included.save();
    };
    await change(new vscode.Range(3, 0, 3, 0), 'y = = 2\n');
    assert.match((await problems(included.uri, 1))[0], /^4: /);
    await change(new vscode.Range(3, 0, 4, 0), '');
    assert.deepEqual(await problems(included.uri, 0), []);

    // Enter ends the line, it doesn't take the suggestion
    editor.selection = new vscode.Selection(3, 6, 3, 6);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    for (const letter of '\nPrint i') await vscode.commands.executeCommand('type', { text: letter });
    await new Promise((resolve) => setTimeout(resolve, 400));
    await vscode.commands.executeCommand('type', { text: '\n' });
    assert.equal(document.lineAt(4).text, 'Print i');
    await document.save();
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    fs.rmSync(folder, { recursive: true });
}
