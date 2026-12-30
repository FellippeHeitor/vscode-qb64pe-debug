import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readStoppableLines } from './source.ts';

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
    stoppable?: Set<number>;
}

// Builds share the compiler's temporary folder, so only one runs at a time.
let queue: Promise<unknown> = Promise.resolve();

export function compile(options: CompileOptions, signal: AbortSignal): Promise<CompileResult> {
    const result = queue.then(() => run(options, signal));
    queue = result.catch(() => undefined);
    return result;
}

async function run(options: CompileOptions, signal: AbortSignal): Promise<CompileResult> {
    if (signal.aborted) return { ok: false, log: 'Cancelled.' };
    const root = path.dirname(options.compiler);

    // an object file from a moment ago may look up to date and be linked again
    for (const folder of tempFolders(root)) fs.rmSync(path.join(folder, 'qbx.o'), { force: true });

    // on macOS the compiler also writes a script that opens the program in Terminal
    const script = options.output + '_start.command';
    const hadScript = fs.existsSync(script);
    const started = Date.now();

    const { code, log } = await execute(
        options.compiler,
        [...options.args, '-m', '-q', '-x', options.program, '-o', options.output],
        root,
        signal,
    );
    if (process.platform === 'darwin' && !hadScript) fs.rmSync(script, { force: true });
    if (signal.aborted) return { ok: false, log: 'Cancelled.' };

    const ok = code === 0 && fs.existsSync(options.output);
    const line = /^LINE (\d+):/m.exec(log);
    return {
        ok,
        log: log.trim(),
        errorLine: !ok && line ? Number(line[1]) : undefined,
        stoppable: ok ? stoppableLines(root, started) : undefined,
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

/**
 * Reads the code this run generated: main0.txt for the main module, and one
 * more file per procedure. Their dates don't tell which are current, since the
 * compiler leaves them alone if they wouldn't change, and there may be more
 * left over from other programs. But the object file is always new, as it was
 * deleted before compiling, and the list of what went into it is next to it.
 */
function stoppableLines(root: string, started: number): Set<number> | undefined {
    const time = (folder: string) => fs.statSync(path.join(folder, 'qbx.o'), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    const folder = tempFolders(root).find((candidate) => time(candidate) >= started);
    if (!folder) return undefined;
    try {
        const list = fs.readFileSync(path.join(folder, 'qbx.o.d'), 'utf8');
        const files = new Set(list.match(/\bmain\d+\.txt\b/g));
        return readStoppableLines([...files].map((name) => fs.readFileSync(path.join(folder, name), 'latin1')).join('\n'));
    } catch {
        // without the list, breakpoints are taken as they come
        return undefined;
    }
}
