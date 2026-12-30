import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseSymbols, type Symbols } from './symbols.ts';

export interface CompileOptions {
    compiler: string;
    program: string;
    output: string;
    args: string[];
}

export interface CompileResult {
    ok: boolean;
    log: string;
    /** Line of the main file the compiler complained about. */
    errorLine?: number;
    /** Missing if the compiler can't write them, or without $DEBUG. */
    symbols?: Symbols;
    /** The compiler can write a symbol file. */
    symbolSupport?: boolean;
}

// Builds share the compiler's temporary folder, so only one runs at a time.
let queue: Promise<unknown> = Promise.resolve();
const symbolSupport = new Map<string, boolean>();

/** The check that is running, which gives way to a build. */
let checking: AbortController | undefined;

export function compile(options: CompileOptions, signal: AbortSignal): Promise<CompileResult> {
    checking?.abort();
    const result = queue.then(() => run(options, signal));
    queue = result.catch(() => undefined);
    return result;
}

/**
 * What the compiler prints about a program without building it, or undefined if
 * it was cancelled. Interrupted by a build, it starts again after it.
 */
export async function check(compiler: string, program: string, signal: AbortSignal): Promise<string | undefined> {
    for (;;) {
        const result = queue.then(async () => {
            if (signal.aborted) return undefined;
            const interrupt = new AbortController();
            checking = interrupt;
            const root = path.dirname(compiler);
            // on macOS it still writes the script that opens the program, which doesn't exist
            const script = path.join(root, `${path.parse(program).name}_start.command`);
            const hadScript = fs.existsSync(script);
            try {
                const args = ['-m', '-q', '-w', '-z', program];
                const { log } = await execute(compiler, args, root, AbortSignal.any([signal, interrupt.signal]));
                return interrupt.signal.aborted ? 'interrupted' : { log };
            } finally {
                checking = undefined;
                if (process.platform === 'darwin' && !hadScript) fs.rmSync(script, { force: true });
            }
        });
        queue = result.catch(() => undefined);
        const answer = await result;
        if (signal.aborted || answer === undefined) return undefined;
        if (answer !== 'interrupted') return answer.log;
    }
}

async function run(options: CompileOptions, signal: AbortSignal): Promise<CompileResult> {
    if (signal.aborted) return { ok: false, log: 'Cancelled.' };
    const root = path.dirname(options.compiler);

    // an object file from a moment ago may look up to date and be linked again
    for (const folder of tempFolders(root)) fs.rmSync(path.join(folder, 'qbx.o'), { force: true });

    // on macOS the compiler also writes a script that opens the program in Terminal
    const script = options.output + '_start.command';
    const hadScript = fs.existsSync(script);
    const withSymbols = await writesSymbols(options.compiler, root, signal);
    const symbolFile = path.join(os.tmpdir(), `qb64pe-${randomUUID()}.json`);

    const { code, log } = await execute(
        options.compiler,
        [...options.args, '-m', '-q', '-x', options.program, '-o', options.output, ...(withSymbols ? ['-d', symbolFile] : [])],
        root,
        signal,
    );
    if (process.platform === 'darwin' && !hadScript) fs.rmSync(script, { force: true });
    const symbols = readSymbols(symbolFile);
    if (signal.aborted) return { ok: false, log: 'Cancelled.' };

    const ok = code === 0 && fs.existsSync(options.output);
    const line = /^LINE (\d+):/m.exec(log);
    return {
        ok,
        log: log.trim(),
        errorLine: !ok && line ? Number(line[1]) : undefined,
        symbols: ok ? symbols : undefined,
        symbolSupport: withSymbols,
    };
}

function execute(command: string, args: string[], cwd: string, signal: AbortSignal): Promise<{ code: number | null; log: string }> {
    return new Promise((resolve, reject) => {
        // a group of its own, so that the C++ compiler can be stopped too
        const child = spawn(command, args, {
            cwd,
            stdio: ['ignore', 'pipe', 'pipe'],
            detached: process.platform !== 'win32',
            windowsHide: true,
        });
        const stop = () => killTree(child);
        signal.addEventListener('abort', stop, { once: true });
        const chunks: Buffer[] = [];
        child.stdout.on('data', (data: Buffer) => chunks.push(data));
        child.stderr.on('data', (data: Buffer) => chunks.push(data));
        child.on('error', reject);
        child.on('close', (code) => {
            signal.removeEventListener('abort', stop);
            resolve({ code, log: Buffer.concat(chunks).toString('utf8') });
        });
    });
}

function killTree(child: ChildProcess): void {
    if (child.pid === undefined) return;
    if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
        return;
    }
    try {
        process.kill(-child.pid, 'SIGKILL');
    } catch {
        // already gone
    }
}

function tempFolders(root: string): string[] {
    const internal = path.join(root, 'internal');
    try {
        return fs
            .readdirSync(internal)
            .filter((name) => /^temp\d*$/.test(name))
            .map((name) => path.join(internal, name));
    } catch {
        return [];
    }
}

/** Whether the compiler can write a symbol file. Asked once per version. */
async function writesSymbols(compiler: string, root: string, signal: AbortSignal): Promise<boolean> {
    const key = `${compiler}:${fs.statSync(compiler).mtimeMs}`;
    let answer = symbolSupport.get(key);
    if (answer === undefined) {
        const { log } = await execute(compiler, ['-h'], root, signal);
        answer = /^\s*-d <symbol file>/m.test(log);
        if (!signal.aborted) symbolSupport.set(key, answer);
    }
    return answer;
}

function readSymbols(file: string): Symbols | undefined {
    try {
        return parseSymbols(fs.readFileSync(file, 'utf8'));
    } catch {
        return undefined;
    } finally {
        fs.rmSync(file, { force: true });
    }
}
