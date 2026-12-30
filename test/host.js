// Runs inside VS Code: debugs the sample through the real extension.
const assert = require('node:assert/strict');
const path = require('node:path');
const vscode = require('vscode');

exports.run = async () => {
    const file = path.join(__dirname, '../sample/demo.bas');
    const document = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(document);
    vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(document.uri, new vscode.Position(13, 0)))]);

    // opening the file activates the extension, but it takes a moment
    const extension = vscode.extensions.getExtension('fellippeheitor.qb64pe-debug');
    for (let i = 0; i < 100 && !extension.isActive; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(extension.isActive);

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
    console.log('VS CODE HOST TEST PASSED');
};
