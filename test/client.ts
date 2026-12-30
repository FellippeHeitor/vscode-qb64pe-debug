// A small DAP client that runs the adapter as a process of its own.
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DebugProtocol } from '@vscode/debugprotocol';

const root = path.resolve(__dirname, '../..');
export const programs = path.join(root, 'test/programs');
export const compiler = process.env.QB64PE ?? path.join(os.homedir(), 'git/QB64pe/qb64pe_includes');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'qb64pe-debug-'));
process.on('exit', () => fs.rmSync(out, { recursive: true, force: true }));

export class Client {
    readonly events: DebugProtocol.Event[] = [];
    terminal?: ChildProcess;
    terminalOutput = '';
    private adapter = spawn(process.execPath, [path.join(root, 'dist/adapterMain.js')], { stdio: ['pipe', 'pipe', 'inherit'] });
    private buffer = Buffer.alloc(0);
    private seq = 1;
    private replies = new Map<number, (response: DebugProtocol.Response) => void>();
    private waiting: (() => void)[] = [];

    constructor(readonly file: string) {
        this.adapter.stdout!.on('data', (data: Buffer) => this.receive(data));
    }

    get program(): string {
        return path.join(programs, this.file);
    }

    /** Sends a request; fails if it's refused, unless told not to. */
    async request(command: string, args: object = {}, mayFail = false): Promise<any> {
        const seq = this.seq++;
        const reply = new Promise<DebugProtocol.Response>((resolve) => this.replies.set(seq, resolve));
        this.write({ seq, type: 'request', command, arguments: args });
        const response = await within(reply, command);
        if (mayFail) return response;
        if (!response.success) throw new Error(`${command}: ${text(response)}`);
        return response.body;
    }

    /** Goes through the whole start. Returns the launch response. */
    async launch(options: object = {}, breakpoints: number[] = []): Promise<DebugProtocol.Response> {
        await this.request('initialize', { adapterID: 'qb64pe', linesStartAt1: true, columnsStartAt1: true, pathFormat: 'path' });
        const launched = this.request(
            'launch',
            { program: this.program, compiler, output: path.join(out, path.parse(this.file).name), console: 'internalConsole', ...options },
            true,
        );
        const ready = await Promise.race([this.event('initialized'), launched]);
        if ('success' in ready) return launched;
        if (breakpoints.length > 0) await this.setBreakpoints(breakpoints);
        await this.request('configurationDone');
        return launched;
    }

    async setBreakpoints(lines: number[], file = this.program): Promise<DebugProtocol.Breakpoint[]> {
        const body = await this.request('setBreakpoints', { source: { path: file }, breakpoints: lines.map((line) => ({ line })) });
        return body.breakpoints;
    }

    /** Takes the next event of any of these kinds, waiting for it if needed. */
    async event(...names: string[]): Promise<DebugProtocol.Event> {
        const take = async () => {
            for (;;) {
                const index = this.events.findIndex(({ event }) => names.includes(event));
                if (index >= 0) return this.events.splice(index, 1)[0];
                await new Promise<void>((resolve) => this.waiting.push(resolve));
            }
        };
        return within(take(), names.join());
    }

    /** Waits for the next pause: "reason line", and the top frame. */
    async stop(stopped = this.event('stopped')): Promise<{ at: string; frames: DebugProtocol.StackFrame[]; event: DebugProtocol.StoppedEvent }> {
        const event = (await stopped) as DebugProtocol.StoppedEvent;
        const { stackFrames } = await this.request('stackTrace', { threadId: 1 });
        return { at: `${event.body.reason} ${stackFrames[0].line}`, frames: stackFrames, event };
    }

    async do(command: string, args: object = {}): Promise<string> {
        await this.request(command, { threadId: 1, ...args });
        return (await this.stop()).at;
    }

    async evaluate(expression: string, frameId = 1): Promise<string> {
        return (await this.request('evaluate', { expression, frameId, context: 'watch' })).result;
    }

    /** The variables in each scope of a frame. */
    async variables(frameId: number): Promise<Record<string, DebugProtocol.Variable[]>> {
        const result: Record<string, DebugProtocol.Variable[]> = {};
        for (const scope of (await this.request('scopes', { frameId })).scopes) {
            result[scope.name] = (await this.request('variables', { variablesReference: scope.variablesReference })).variables;
        }
        return result;
    }

    output(category?: string): string {
        return this.events
            .filter((event) => event.event === 'output' && (!category || event.body.category === category))
            .map((event) => event.body.output)
            .join('');
    }

    async close(): Promise<void> {
        await this.request('disconnect', { terminateDebuggee: true });
        this.adapter.kill('SIGKILL');
        this.terminal?.kill('SIGKILL');
    }

    /** What a DAP client does for runInTerminal, minus the terminal. */
    private runInTerminal(request: DebugProtocol.RunInTerminalRequest): void {
        const { args, cwd, env } = request.arguments;
        this.terminal = spawn(args[0], args.slice(1), { cwd, env: { ...process.env, ...(env as object) }, stdio: ['pipe', 'pipe', 'pipe'] });
        this.terminal.stdout!.on('data', (data) => (this.terminalOutput += data));
        this.terminal.stderr!.on('data', (data) => (this.terminalOutput += data));
        this.write({ seq: this.seq++, type: 'response', request_seq: request.seq, command: request.command, success: true, body: {} });
    }

    private write(message: object): void {
        const body = Buffer.from(JSON.stringify(message));
        this.adapter.stdin!.write(`Content-Length: ${body.length}\r\n\r\n`);
        this.adapter.stdin!.write(body);
    }

    private receive(data: Buffer): void {
        this.buffer = Buffer.concat([this.buffer, data]);
        for (;;) {
            const end = this.buffer.indexOf('\r\n\r\n');
            if (end < 0) return;
            const length = Number(/Content-Length: (\d+)/.exec(this.buffer.toString('latin1', 0, end))![1]);
            if (this.buffer.length < end + 4 + length) return;
            const message = JSON.parse(this.buffer.toString('utf8', end + 4, end + 4 + length));
            this.buffer = this.buffer.subarray(end + 4 + length);
            if (message.type === 'response') this.replies.get(message.request_seq)?.(message);
            else if (message.type === 'request') this.runInTerminal(message);
            else {
                this.events.push(message);
                for (const wake of this.waiting.splice(0)) wake();
            }
        }
    }
}

/** The message of a refused request, as VS Code would show it. */
export function text(response: DebugProtocol.Response): string {
    const error = response.body?.error;
    return error ? error.format.replace(/\{(\w+)\}/g, (_: string, name: string) => error.variables[name]) : (response.message ?? '');
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function within<T>(promise: Promise<T>, what: string): Promise<T> {
    let timer: NodeJS.Timeout;
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`No answer: ${what}`)), 30_000)));
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
