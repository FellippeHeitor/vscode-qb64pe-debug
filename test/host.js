// Runs inside VS Code: debugs the sample through the real extension.
const assert = require('node:assert/strict');
const path = require('node:path');
const vscode = require('vscode');

exports.run = async () => {
    const file = path.join(__dirname, '../sample/demo.bas');
    const document = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(document);
    vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(document.uri, new vscode.Position(11, 0)))]);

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
    assert.equal(await top(), 'Main module:14');
    const session = vscode.debug.activeDebugSession;
    const { scopes } = await session.customRequest('scopes', { frameId: 1 });
    const { variables } = await session.customRequest('variables', scopes[0]);
    assert.deepEqual(variables.map((variable) => variable.name), ['total', 'i', 'who']);
    await vscode.commands.executeCommand('workbench.action.debug.stepOver');
    await next('stopped');
    await vscode.commands.executeCommand('workbench.action.debug.stepInto');
    await next('stopped');
    assert.match(await top(), /^SUB AddSquare:\d+ < Main module:15$/);
    await vscode.commands.executeCommand('workbench.action.debug.continue');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    vscode.window.activeTerminal.sendText('Ann');
    const error = await next('stopped');
    assert.equal(error.reason, 'exception');
    await vscode.commands.executeCommand('workbench.action.debug.continue');
    assert.equal((await next('exited')).exitCode, 0);
    console.log('VS CODE HOST TEST PASSED');
};
