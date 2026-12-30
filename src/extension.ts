import * as path from 'node:path';
import * as vscode from 'vscode';
import { registerAutoFormat } from './autoFormat.ts';
import { registerChecker } from './checker.ts';
import { registerEditorFeatures } from './editor.ts';
import { QB64Session } from './session.ts';

const TYPE = 'qb64pe';
const SETTING = 'qb64pe-debug.compilerPath';

export function activate(context: vscode.ExtensionContext): void {
    const launcher = path.join(context.extensionPath, 'dist', 'launcher.js');
    context.subscriptions.push(
        ...registerEditorFeatures(TYPE),
        ...registerAutoFormat(),
        ...registerChecker(),
        vscode.debug.registerDebugConfigurationProvider(TYPE, { resolveDebugConfiguration, resolveDebugConfigurationWithSubstitutedVariables }),
        vscode.debug.registerDebugConfigurationProvider(
            TYPE,
            { provideDebugConfigurations: () => [defaultConfiguration()] },
            vscode.DebugConfigurationProviderTriggerKind.Dynamic,
        ),
        vscode.debug.registerDebugAdapterDescriptorFactory(TYPE, {
            createDebugAdapterDescriptor: () => new vscode.DebugAdapterInlineImplementation(new QB64Session(launcher)),
        }),
    );
}

function defaultConfiguration(): vscode.DebugConfiguration {
    return { type: TYPE, request: 'launch', name: 'Debug QB64pe program', program: '${file}' };
}

/** With no launch.json the configuration comes empty: debug the open file. */
function resolveDebugConfiguration(
    _folder: vscode.WorkspaceFolder | undefined,
    config: vscode.DebugConfiguration,
): vscode.DebugConfiguration | undefined {
    if (config.type || config.request || config.name) return config;
    const file = vscode.window.activeTextEditor?.document.fileName ?? '';
    if (!/\.bas$/i.test(file)) {
        void vscode.window.showErrorMessage('Open the .bas file to debug first.');
        return undefined;
    }
    return { ...config, ...defaultConfiguration() };
}

async function resolveDebugConfigurationWithSubstitutedVariables(
    folder: vscode.WorkspaceFolder | undefined,
    config: vscode.DebugConfiguration,
): Promise<vscode.DebugConfiguration | undefined> {
    config.compiler ||= vscode.workspace.getConfiguration(undefined, folder).get<string>(SETTING);
    if (config.compiler) return config;
    const open = 'Open Settings';
    const choice = await vscode.window.showErrorMessage('Set the path of the QB64pe compiler first.', open);
    if (choice === open) await vscode.commands.executeCommand('workbench.action.openSettings', SETTING);
    return undefined;
}
