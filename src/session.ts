// The debug adapter. It doesn't depend on VS Code, so it can be tested alone.

import {
    BreakpointEvent,
    DebugSession,
    ExitedEvent,
    InitializedEvent,
    OutputEvent,
    Source,
    StoppedEvent,
    TerminatedEvent,
    Thread,
} from '@vscode/debugadapter';
import type { DebugProtocol } from '@vscode/debugprotocol';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { compile } from './compiler.ts';
import { ProgramLink, type Stop } from './protocol.ts';
import { ProgramSource } from './source.ts';
import { startCaptured, startInTerminal, type Env, type Target } from './target.ts';

export interface LaunchArguments extends DebugProtocol.LaunchRequestArguments {
    program: string;
    compiler?: string;
    compilerArgs?: string[];
    output?: string;
    args?: string[];
    env?: Env;
    stopOnEntry?: boolean;
    console?: 'auto' | 'internalConsole' | 'integratedTerminal' | 'externalTerminal';
}

interface Breakpoint {
    id: number;
    /** Where the user put it. */
    requested: number;
    /** Where the program stops, or undefined if it never will. */
    line?: number;
}

const THREAD = 1;
/** The program itself gives up connecting after 10 seconds. */
const CONNECT_TIMEOUT = 30_000;

type Expected = 'entry' | 'step' | 'pause' | 'goto' | 'run';

/** An error whose message is meant for the user. */
class UserError extends Error {}

export class QB64Session extends DebugSession {
    private readonly launcher: string;
    private program = '';
    private source?: ProgramSource;
    private breakpoints: Breakpoint[] = [];
    private nextBreakpointId = 1;
    private compiled = false;

    private readonly cancel = new AbortController();
    private configured!: () => void;
    private readonly configurationDone = new Promise<void>((resolve) => (this.configured = resolve));

    private link?: ProgramLink;
    private target?: Target;
    private pausedAt?: Stop;
    private expected: Expected = 'run';
    private waitingForInput = false;
    private connected = false;
    private ended = false;

    /** launcher is the path of the built launcher.js */
    constructor(launcher: string) {
        super();
        this.launcher = launcher;
        this.setDebuggerLinesStartAt1(true);
        this.setDebuggerColumnsStartAt1(true);
    }

    protected override initializeRequest(response: DebugProtocol.InitializeResponse): void {
        response.body = {
            supportsConfigurationDoneRequest: true,
            supportsGotoTargetsRequest: true,
            supportsExceptionInfoRequest: true,
            supportTerminateDebuggee: true,
        };
        this.sendResponse(response);
    }

    // ---- starting

    protected override async launchRequest(response: DebugProtocol.LaunchResponse, args: LaunchArguments): Promise<void> {
        try {
            await this.launch(args, () => this.sendResponse(response));
        } catch (error) {
            this.target?.kill();
            this.link?.dispose();
            if (this.cancel.signal.aborted) {
                this.sendResponse(response);
                return;
            }
            const message = error instanceof Error ? error.message : String(error);
            this.sendErrorResponse(response, { id: 1, format: '{text}', variables: { text: message }, showUser: true });
            this.finish();
        }
    }

    private async launch(args: LaunchArguments, respond: () => void): Promise<void> {
        if (!args.program) throw new UserError('No program to debug: set "program" in launch.json.');
        this.program = path.resolve(args.program);
        if (!isFile(this.program)) throw new UserError(`${this.program} doesn't exist.`);
        const source = new ProgramSource(fs.readFileSync(this.program, 'utf8'));
        this.source = source;
        this.sendEvent(new InitializedEvent());

        const debug = !args.noDebug;
        if (debug && !source.usesDebug) {
            throw new UserError(
                `${path.basename(this.program)} has no $DEBUG line. Add $DEBUG at the top to debug it, or use Run Without Debugging.`,
            );
        }
        if (!args.compiler) {
            throw new UserError('Set the path of the QB64pe compiler in the qb64pe-debug.compilerPath setting.');
        }
        const compiler = path.resolve(args.compiler);
        if (!isFile(compiler)) throw new UserError(`The compiler ${compiler} doesn't exist.`);

        const output = await this.build(args, compiler, source);
        await this.configurationDone;
        if (this.cancel.signal.aborted) throw new UserError('Cancelled.');
        await this.startProgram(args, output, debug, source);
        respond();
    }

    private async build(args: LaunchArguments, compiler: string, source: ProgramSource): Promise<string> {
        const { dir, name } = path.parse(this.program);
        const output = path.resolve(args.output ?? path.join(dir, name + (process.platform === 'win32' ? '.exe' : '')));
        if (output === this.program) throw new UserError('"output" would overwrite the program\'s source.');

        this.print(`Compiling ${path.basename(this.program)}...\n`);
        const result = await compile(
            { compiler, program: this.program, output, args: args.compilerArgs ?? [] },
            this.cancel.signal,
        );
        if (!result.ok) {
            const event: DebugProtocol.OutputEvent = new OutputEvent(result.log + '\n', 'stderr');
            if (result.errorLine) {
                event.body.source = this.programSource();
                event.body.line = this.convertDebuggerLineToClient(result.errorLine);
            }
            this.sendEvent(event);
            const [summary] = result.log.split(/\r?\n/);
            throw new UserError(
                `Compilation failed${result.errorLine ? ` at line ${result.errorLine}` : ''}: ${summary || 'no message'}`,
            );
        }
        if (result.log) this.print(result.log + '\n');

        source.stoppable = result.stoppable;
        this.compiled = true;
        for (const breakpoint of this.breakpoints) {
            breakpoint.line = source.stoppableLine(breakpoint.requested);
            this.sendEvent(new BreakpointEvent('changed', this.describe(breakpoint)));
        }
        return output;
    }

    private async startProgram(args: LaunchArguments, output: string, debug: boolean, source: ProgramSource): Promise<void> {
        const env: Env = { ...args.env };
        const link = debug ? new ProgramLink() : undefined;
        let accepted: Promise<void> | undefined;
        if (link) {
            this.link = link;
            this.listenTo(link);
            env.QB64DEBUGPORT = String(await link.listen());
            // after an unhandled error the program would ask whether to go on,
            // but the user has already answered that by continuing
            env.QB64PE_NOPROMPT ??= 'continue';
            accepted = link.accept(CONNECT_TIMEOUT);
            accepted.catch(() => undefined);
        }

        let where = args.console ?? 'auto';
        if (where === 'auto') where = source.usesConsole ? 'integratedTerminal' : 'internalConsole';
        const target =
            where === 'internalConsole'
                ? startCaptured(output, args.args ?? [], env, (text, category) => this.sendEvent(new OutputEvent(text, category)))
                : await startInTerminal(output, args.args ?? [], env, this.launcher, (command, environment, cwd) =>
                      this.runInTerminal(where === 'externalTerminal' ? 'external' : 'integrated', command, environment, cwd),
                  );
        this.target = target;
        // stopped while it was being started
        if (this.cancel.signal.aborted) throw new UserError('Cancelled.');

        const exited = target.exited.then((code) => {
            this.ended = true;
            return code;
        });
        exited.then(
            (code) => {
                // the last messages may still be on their way
                if (this.connected || !debug) setTimeout(() => this.finish(code), 50);
            },
            (error: Error) => {
                if (debug) return; // reported below
                this.print(`Couldn't start the program: ${error.message}\n`);
                this.finish();
            },
        );

        if (!link || !accepted) return;
        const outcome = await Promise.race([
            accepted.then(
                () => 'connected' as const,
                () => 'timeout' as const,
            ),
            exited.then(() => 'exited' as const),
        ]);
        if (outcome === 'exited') throw new UserError('The program ended before the debugger could connect to it.');
        if (outcome === 'timeout') {
            throw new UserError("The program didn't connect to the debugger. Check that its $DEBUG line isn't inside an $IF block that is left out.");
        }
        this.connected = true;
        this.expected = args.stopOnEntry ? 'entry' : 'run';
        link.handshake({
            // with some room, as the program doesn't check line numbers against it
            lineCount: source.lines.length + 10,
            breakpoints: [...this.activeLines()],
            paused: args.stopOnEntry ?? false,
        });
    }

    private runInTerminal(kind: 'integrated' | 'external', args: string[], env: Env, cwd: string): Promise<void> {
        return new Promise((resolve, reject) => {
            const title = path.basename(this.program);
            this.runInTerminalRequest({ kind, title, cwd, args, env }, 20_000, (response) => {
                if (response.success) resolve();
                else reject(new UserError(`Couldn't start the program in a terminal: ${response.message}`));
            });
        });
    }

    protected override configurationDoneRequest(response: DebugProtocol.ConfigurationDoneResponse): void {
        this.configured();
        this.sendResponse(response);
    }

    // ---- what the program reports

    private listenTo(link: ProgramLink): void {
        link.on('stop', (stop: Stop) => this.stopped(stop));
        link.on('input', (waiting: boolean) => (this.waitingForInput = waiting));
        link.on('close', () => {
            this.pausedAt = undefined;
            // it may be showing "Press any key to continue", or its last screen
            setTimeout(() => {
                if (!this.ended && !this.cancel.signal.aborted) {
                    this.print('The program is no longer being debugged. If it has finished, close it or press Stop to end the session.\n');
                }
            }, 1000).unref();
        });
    }

    private stopped(stop: Stop): void {
        const expected = this.expected;
        this.pausedAt = stop;
        this.expected = 'run';

        let reason: string;
        let description: string | undefined;
        if (stop.kind === 'error') {
            reason = 'exception';
            description = 'Unhandled error';
        } else if (stop.kind === 'watchpoint') {
            reason = 'data breakpoint';
        } else if (expected !== 'run' && expected !== 'pause') {
            reason = expected;
        } else if (stop.kind === 'breakpoint') {
            reason = 'breakpoint';
        } else {
            reason = 'pause';
            if (expected === 'run') description = 'Paused on STOP';
        }
        const event: DebugProtocol.StoppedEvent = new StoppedEvent(reason, THREAD, stop.errorText);
        event.body.allThreadsStopped = true;
        if (description) event.body.description = description;
        this.sendEvent(event);
    }

    private finish(exitCode?: number): void {
        this.link?.dispose();
        this.pausedAt = undefined;
        if (exitCode !== undefined) this.sendEvent(new ExitedEvent(exitCode));
        this.sendEvent(new TerminatedEvent());
    }

    // ---- breakpoints

    protected override setBreakPointsRequest(
        response: DebugProtocol.SetBreakpointsResponse,
        args: DebugProtocol.SetBreakpointsArguments,
    ): void {
        const requested = args.breakpoints ?? [];
        if (!this.source || !samePath(args.source.path, this.program)) {
            response.body = {
                breakpoints: requested.map(({ line }) => ({
                    id: this.nextBreakpointId++,
                    verified: false,
                    line,
                    message: 'QB64pe can only stop in the main file, not in $INCLUDE files.',
                })),
            };
            this.sendResponse(response);
            return;
        }

        const before = this.activeLines();
        const source = this.source;
        this.breakpoints = requested.map(({ line }) => {
            const number = this.convertClientLineToDebugger(line);
            return {
                id: this.nextBreakpointId++,
                requested: number,
                line: this.compiled ? source.stoppableLine(number) : undefined,
            };
        });
        const after = this.activeLines();
        if (this.connected) {
            for (const line of before) if (!after.has(line)) this.link?.send('clear breakpoint', line);
            for (const line of after) if (!before.has(line)) this.link?.send('set breakpoint', line);
        }
        response.body = { breakpoints: this.breakpoints.map((breakpoint) => this.describe(breakpoint)) };
        this.sendResponse(response);
    }

    private activeLines(): Set<number> {
        return new Set(this.breakpoints.flatMap(({ line }) => (line === undefined ? [] : [line])));
    }

    private describe(breakpoint: Breakpoint): DebugProtocol.Breakpoint {
        const { id, requested, line } = breakpoint;
        const result: DebugProtocol.Breakpoint = {
            id,
            verified: line !== undefined,
            source: this.programSource(),
            line: this.convertDebuggerLineToClient(requested),
        };
        if (line === undefined) {
            result.message = this.compiled ? 'There is no code to stop at from here on.' : 'Waiting for the program to be compiled.';
        } else if (this.source!.firstLine(line) > requested) {
            result.line = this.convertDebuggerLineToClient(this.source!.firstLine(line));
        }
        return result;
    }

    // ---- running

    /** Resumes the program, or tells the user why it can't be done. */
    private resume(response: DebugProtocol.Response, expected: Expected, command: string, value?: number): void {
        if (!this.pausedAt) {
            this.refuse(response, 'The program is not paused.');
            return;
        }
        this.pausedAt = undefined;
        this.expected = expected;
        this.sendResponse(response);
        this.link?.send(command, value);
    }

    private refuse(response: DebugProtocol.Response, message: string): void {
        this.sendErrorResponse(response, { id: 2, format: '{text}', variables: { text: message }, showUser: true });
    }

    protected override continueRequest(response: DebugProtocol.ContinueResponse): void {
        response.body = { allThreadsContinued: true };
        this.resume(response, 'run', 'run');
    }

    protected override nextRequest(response: DebugProtocol.NextResponse): void {
        this.resume(response, 'step', 'step over');
    }

    protected override stepInRequest(response: DebugProtocol.StepInResponse): void {
        this.resume(response, 'step', 'step');
    }

    protected override stepOutRequest(response: DebugProtocol.StepOutResponse): void {
        if (this.pausedAt && this.pausedAt.sub === '') {
            this.refuse(response, "This is the main module: there's nothing to step out of.");
            return;
        }
        this.resume(response, 'step', 'step out');
    }

    protected override pauseRequest(response: DebugProtocol.PauseResponse): void {
        this.sendResponse(response);
        if (this.pausedAt) return;
        this.expected = 'pause';
        this.link?.send('break');
        if (this.waitingForInput) this.print('The program is waiting for input. It will pause once it gets it.\n');
    }

    protected override gotoTargetsRequest(
        response: DebugProtocol.GotoTargetsResponse,
        args: DebugProtocol.GotoTargetsArguments,
    ): void {
        const source = this.source;
        const targets: DebugProtocol.GotoTarget[] = [];
        if (source && this.pausedAt && samePath(args.source.path, this.program)) {
            const line = source.stoppableLine(this.convertClientLineToDebugger(args.line));
            if (line !== undefined && source.sameProcedure(line, this.pausedAt.line)) {
                targets.push({ id: line, label: `Line ${line}`, line: this.convertDebuggerLineToClient(source.firstLine(line)) });
            }
        }
        response.body = { targets };
        this.sendResponse(response);
    }

    protected override gotoRequest(response: DebugProtocol.GotoResponse, args: DebugProtocol.GotoArguments): void {
        if (this.pausedAt?.kind === 'error') {
            this.refuse(response, "The program can't jump to another line after an error.");
            return;
        }
        this.resume(response, 'goto', 'set next line', args.targetId);
    }

    protected override async disconnectRequest(
        response: DebugProtocol.DisconnectResponse,
        args: DebugProtocol.DisconnectArguments,
    ): Promise<void> {
        this.cancel.abort();
        this.configured();
        if (args.terminateDebuggee === false) {
            this.link?.detach();
        } else {
            this.target?.kill();
            this.link?.dispose();
        }
        this.sendResponse(response);
    }

    // ---- looking around

    protected override threadsRequest(response: DebugProtocol.ThreadsResponse): void {
        response.body = { threads: [new Thread(THREAD, 'Main')] };
        this.sendResponse(response);
    }

    protected override stackTraceRequest(response: DebugProtocol.StackTraceResponse): void {
        const { pausedAt: stop, source } = this;
        const stackFrames =
            stop && source
                ? stop.frames.map((frame, index): DebugProtocol.StackFrame => {
                      const range = source.locate(frame.line, index === 0 ? stop.statement : undefined);
                      return {
                          id: index + 1,
                          name: frame.name || 'Main module',
                          source: this.programSource(),
                          line: this.convertDebuggerLineToClient(range.line),
                          column: this.convertDebuggerColumnToClient(range.column),
                          endLine: this.convertDebuggerLineToClient(range.endLine),
                          endColumn: this.convertDebuggerColumnToClient(range.endColumn),
                      };
                  })
                : [];
        response.body = { stackFrames, totalFrames: stackFrames.length };
        this.sendResponse(response);
    }

    protected override scopesRequest(response: DebugProtocol.ScopesResponse): void {
        response.body = { scopes: [] };
        this.sendResponse(response);
    }

    protected override exceptionInfoRequest(response: DebugProtocol.ExceptionInfoResponse): void {
        const text = this.pausedAt?.errorText ?? 'Unhandled error';
        response.body = { exceptionId: text, breakMode: 'unhandled' };
        this.sendResponse(response);
    }

    private programSource(): Source {
        return new Source(path.basename(this.program), this.convertDebuggerPathToClient(this.program));
    }

    private print(text: string): void {
        this.sendEvent(new OutputEvent(text, 'console'));
    }
}

function isFile(file: string): boolean {
    return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
}

function samePath(a: string | undefined, b: string): boolean {
    if (!a) return false;
    const normal = (file: string) => {
        try {
            file = fs.realpathSync.native(file);
        } catch {
            file = path.resolve(file);
        }
        return process.platform === 'linux' ? file : file.toLowerCase();
    };
    return normal(a) === normal(b);
}
