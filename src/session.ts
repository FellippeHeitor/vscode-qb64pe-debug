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
import { Inspector, type Item, type Scope as VariableScope } from './inspector.ts';
import { ProgramLink, type Place, type Stop } from './protocol.ts';
import { ProgramSource } from './source.ts';
import type { Symbols } from './symbols.ts';
import { startCaptured, startInTerminal, type Env, type Target } from './target.ts';
import { hostFloatFormat } from './values.ts';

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

/** A value that pauses the program when it changes. */
interface Watch {
    /** Also its number in the program. */
    id: number;
    item: Item;
    place: Place;
}

type Container = { scope: VariableScope; shared: boolean } | Item;

const THREAD = 1;
/** The program itself gives up connecting after 10 seconds. */
const CONNECT_TIMEOUT = 30_000;
/** Longer texts are cut when listed. Copying a value gets all of it. */
const MAX_TEXT = 2000;
/** The same, for the values in the reason for a pause. */
const MAX_REASON_TEXT = 60;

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
    /** What each dataId given to the client means. */
    private readonly watchable = new Map<string, Omit<Watch, 'id'>>();
    /** The ones in use, by their dataId. */
    private watches = new Map<string, Watch>();

    private readonly cancel = new AbortController();
    private configured!: () => void;
    private readonly configurationDone = new Promise<void>((resolve) => (this.configured = resolve));

    private link?: ProgramLink;
    private target?: Target;
    private pausedAt?: Stop;
    private expected: Expected = 'run';
    private waitingForInput = false;
    private connected = false;
    private symbols?: Symbols;
    private inspector?: Inspector;
    /** What each variablesReference given since the last pause opens. */
    private containers: Container[] = [];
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
            supportsEvaluateForHovers: true,
            supportsSetVariable: true,
            supportsSetExpression: true,
            supportsDataBreakpoints: true,
            supportsClipboardContext: true,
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

        this.symbols = result.symbols;
        source.stoppable = result.symbols && new Set(result.symbols.lines);
        if (!args.noDebug && !result.symbolSupport) {
            this.print("This version of QB64pe can't write debug symbols, so variables aren't available.\n");
        }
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
        if (this.symbols) this.inspector = new Inspector(link, this.symbols, hostFloatFormat());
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
        this.containers = [];
        this.expected = 'run';

        let reason: string;
        let description: string | undefined;
        let hitBreakpointIds: number[] | undefined;
        if (stop.kind === 'error') {
            reason = 'exception';
            description = 'Unhandled error';
        } else if (stop.kind === 'watchpoint') {
            reason = 'data breakpoint';
            hitBreakpointIds = stop.changes.map(({ id }) => id);
            description = this.describeChanges(stop) || undefined;
            if (description) this.print(description + '\n');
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
        if (hitBreakpointIds) event.body.hitBreakpointIds = hitBreakpointIds;
        this.sendEvent(event);
    }

    private describeChanges(stop: Stop): string {
        const watches = [...this.watches.values()];
        return stop.changes
            .flatMap(({ id, before, after }) => {
                const item = watches.find((watch) => watch.id === id)?.item;
                if (!item || !this.inspector) return [];
                const [from, to] = [before, after].map((bytes) => shorten(this.inspector!.text(item, bytes), MAX_REASON_TEXT));
                return `${item.path} changed from ${from} to ${to}`;
            })
            .join(', ');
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

    protected override async dataBreakpointInfoRequest(
        response: DebugProtocol.DataBreakpointInfoResponse,
        args: DebugProtocol.DataBreakpointInfoArguments,
    ): Promise<void> {
        await this.answer(response, async (inspector) => {
            const item = args.variablesReference
                ? await this.itemNamed(inspector, args.variablesReference, args.name)
                : await inspector.evaluate(args.name, this.scopeFor(args.frameId));
            if (item.unavailable || item.bounds || item.udt) {
                response.body = { dataId: null, description: `${item.path} can't be watched as a whole, only the values in it` };
                return;
            }
            const { scope } = item.variable;
            const dataId = `${scope}:${item.path}`;
            this.watchable.set(dataId, { item, place: inspector.place(item) });
            const procedure = scope && this.pausedAt?.frames[0].name;
            // a slot number means nothing to the next build, so it isn't kept for it
            response.body = {
                dataId,
                description: procedure ? `${item.path} in ${procedure}` : item.path,
                accessTypes: ['write'],
                canPersist: false,
            };
        });
    }

    protected override setDataBreakpointsRequest(
        response: DebugProtocol.SetDataBreakpointsResponse,
        args: DebugProtocol.SetDataBreakpointsArguments,
    ): void {
        const before = this.watches;
        this.watches = new Map();
        const breakpoints = args.breakpoints.map(({ dataId }): DebugProtocol.Breakpoint => {
            const found = this.watchable.get(dataId);
            if (!found) return { verified: false, message: 'Set it again from the Variables view.' };
            const watch = this.watches.get(dataId) ?? before.get(dataId) ?? { id: this.nextBreakpointId++, ...found };
            this.watches.set(dataId, watch);
            return { id: watch.id, verified: true };
        });
        for (const [dataId, { id, place }] of before) if (!this.watches.has(dataId)) this.link?.unwatch(id, place);
        for (const [dataId, { id, place }] of this.watches) if (!before.has(dataId)) this.link?.watch(id, place);
        response.body = { breakpoints };
        this.sendResponse(response);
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

    /** The place in the program that a frame stands for. */
    private scopeOf(frameId = 1): VariableScope | undefined {
        const { pausedAt: stop, source } = this;
        const frame = stop?.frames[frameId - 1];
        if (!stop || !source || !frame) return undefined;
        const current = frameId === 1;
        // only the paused procedure's internal name is known, but callers can still see what is shared
        const sub = current ? stop.sub : frame.name;
        return { sub, current: current || sub === '', sharedNames: sub ? source.sharedNames(frame.line) : new Set() };
    }

    private contain(container: Container): number {
        return this.containers.push(container);
    }

    protected override scopesRequest(response: DebugProtocol.ScopesResponse, args: DebugProtocol.ScopesArguments): void {
        const scope = this.inspector && this.scopeOf(args.frameId);
        const scopes: DebugProtocol.Scope[] = [];
        if (scope) {
            if (scope.sub === '') {
                scopes.push({ name: 'Main module', variablesReference: this.contain({ scope, shared: false }), expensive: false });
            } else {
                if (scope.current) {
                    const variablesReference = this.contain({ scope, shared: false });
                    scopes.push({ name: 'Locals', presentationHint: 'locals', variablesReference, expensive: false });
                }
                scopes.push({ name: 'Shared', variablesReference: this.contain({ scope, shared: true }), expensive: false });
            }
        }
        response.body = { scopes };
        this.sendResponse(response);
    }

    protected override async variablesRequest(
        response: DebugProtocol.VariablesResponse,
        args: DebugProtocol.VariablesArguments,
    ): Promise<void> {
        await this.answer(response, async (inspector) => {
            const items = await this.itemsIn(inspector, args.variablesReference, args.start, args.count);
            response.body = { variables: await Promise.all(items.map((item) => this.describeItem(inspector, item))) };
        });
    }

    protected override async setVariableRequest(
        response: DebugProtocol.SetVariableResponse,
        args: DebugProtocol.SetVariableArguments,
    ): Promise<void> {
        await this.answer(response, async (inspector) => {
            const item = await this.itemNamed(inspector, args.variablesReference, args.name);
            await inspector.change(item, args.value);
            response.body = { value: await inspector.show(item), type: item.type };
        });
    }

    protected override async setExpressionRequest(
        response: DebugProtocol.SetExpressionResponse,
        args: DebugProtocol.SetExpressionArguments,
    ): Promise<void> {
        await this.answer(response, async (inspector) => {
            const item = await inspector.evaluate(args.expression, this.scopeFor(args.frameId));
            await inspector.change(item, args.value);
            response.body = { value: await inspector.show(item), type: item.type };
        });
    }

    protected override async evaluateRequest(
        response: DebugProtocol.EvaluateResponse,
        args: DebugProtocol.EvaluateArguments,
    ): Promise<void> {
        await this.answer(
            response,
            async (inspector) => {
                const item = await inspector.evaluate(args.expression, this.scopeFor(args.frameId));
                const { value, ...rest } = await this.describeItem(inspector, item, args.context === 'clipboard');
                response.body = { ...rest, result: value };
            },
        );
    }

    /** Sends the response once it's filled in, or the reason why it can't be. */
    private async answer(response: DebugProtocol.Response, fill: (inspector: Inspector) => Promise<void>): Promise<void> {
        let problem: string | undefined;
        if (!this.pausedAt) problem = 'The program is not paused.';
        else if (!this.inspector) problem = "This version of QB64pe can't write debug symbols.";
        else {
            try {
                await fill(this.inspector);
            } catch (error) {
                problem = (error as Error).message;
            }
        }
        if (problem === undefined) this.sendResponse(response);
        else this.sendErrorResponse(response, { id: 3, format: '{text}', variables: { text: problem }, showUser: false });
    }

    private scopeFor(frameId?: number): VariableScope {
        const scope = this.scopeOf(frameId);
        if (!scope) throw new Error('The program is not paused there.');
        return scope;
    }

    private async itemsIn(inspector: Inspector, reference: number, start?: number, count?: number): Promise<Item[]> {
        const container = this.containers[reference - 1];
        if (!container) return [];
        if ('scope' in container) return container.shared ? inspector.shared(container.scope) : inspector.locals(container.scope);
        // a count of 0 means all of them
        return inspector.children(container, start, count || undefined);
    }

    private async itemNamed(inspector: Inspector, reference: number, name: string): Promise<Item> {
        const container = this.containers[reference - 1];
        // an array may have too many elements to go through them all
        const first = container && 'bounds' in container && container.bounds?.[0][0];
        const range = typeof first === 'number' ? ([Number(name.slice(1, -1)) - first, 1] as const) : [];
        const item = (await this.itemsIn(inspector, reference, ...range)).find((candidate) => candidate.name === name);
        if (!item) throw new Error(`There is no ${name} here`);
        return item;
    }

    private async describeItem(inspector: Inspector, item: Item, whole = false): Promise<DebugProtocol.Variable> {
        let value: string;
        try {
            value = await inspector.show(item);
        } catch (error) {
            value = (error as Error).message;
        }
        if (!whole) value = shorten(value, MAX_TEXT);
        const { named, indexed } = inspector.count(item);
        return {
            name: item.name,
            value,
            type: item.type,
            evaluateName: item.path,
            variablesReference: named + indexed > 0 ? this.contain(item) : 0,
            namedVariables: named || undefined,
            indexedVariables: indexed || undefined,
            presentationHint: item.bounds || item.udt || item.unavailable ? { attributes: ['readOnly'] } : undefined,
        };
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

function shorten(text: string, length: number): string {
    return text.length > length ? text.slice(0, length) + '…' : text;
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
