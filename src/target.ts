// The running program, started either by the adapter or in a terminal.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as net from 'node:net';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export interface Target {
    kill(): void;
    /** Resolves with the exit code, or undefined if it can't be known. */
    readonly exited: Promise<number | undefined>;
}

export type Env = Record<string, string>;

export function startCaptured(
    program: string,
    args: string[],
    env: Env,
    output: (text: string, category: 'stdout' | 'stderr') => void,
): Target {
    const child = spawn(program, args, {
        cwd: path.dirname(program),
        env: { ...process.env, ...env },
        // left open: at the end of its input the program could ask for it forever
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    for (const category of ['stdout', 'stderr'] as const) {
        const decoder = new StringDecoder('utf8');
        child[category].on('data', (data: Buffer) => output(decoder.write(data), category));
    }
    child.stdin.on('error', () => undefined);
    return {
        kill: () => void child.kill('SIGKILL'),
        exited: new Promise((resolve, reject) => {
            child.on('error', reject);
            child.on('close', (code) => resolve(code ?? undefined));
        }),
    };
}

export async function startInTerminal(
    program: string,
    args: string[],
    env: Env,
    launcher: string,
    runInTerminal: (args: string[], env: Env, cwd: string) => Promise<void>,
): Promise<Target> {
    const token = randomBytes(16).toString('hex');
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const port = (server.address() as net.AddressInfo).port;

    const connected = new Promise<net.Socket>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('The terminal did not start the program.')), 20_000);
        server.on('connection', (socket) => {
            socket.on('error', () => undefined);
            socket.once('data', (data) => {
                if (!data.toString().startsWith(token + '\n')) {
                    socket.destroy();
                    return;
                }
                clearTimeout(timer);
                server.close();
                // the program may already have ended by now
                socket.unshift(data.subarray(token.length + 1));
                resolve(socket);
            });
        });
    });
    connected.catch(() => server.close());

    await runInTerminal(
        [process.execPath, launcher, program, ...args],
        { ...env, ELECTRON_RUN_AS_NODE: '1', QB64PE_LAUNCHER: `${port}:${token}` },
        path.dirname(program),
    );
    const socket = await connected;
    let received = '';
    return {
        kill: () => void socket.write('kill\n'),
        exited: new Promise((resolve) => {
            socket.on('data', (data) => (received += data.toString()));
            socket.on('close', () => {
                const match = /exit (\d+)/.exec(received);
                resolve(match ? Number(match[1]) : undefined);
            });
        }),
    };
}
