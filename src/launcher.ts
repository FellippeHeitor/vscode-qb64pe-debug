// Runs inside the terminal, between it and the program. The adapter doesn't get
// to know the process of something it starts in a terminal, so this reports the
// process's end and stops it when told to.

import { spawn } from 'node:child_process';
import * as net from 'node:net';

const [port, token] = (process.env.QB64PE_LAUNCHER ?? '').split(':');
const [program, ...args] = process.argv.slice(2);
const env = { ...process.env };
delete env.QB64PE_LAUNCHER;
delete env.ELECTRON_RUN_AS_NODE;

const control = net.connect(Number(port), '127.0.0.1', () => {
    control.write(token + '\n');
    const child = spawn(program, args, { stdio: 'inherit', env });
    child.on('error', (error) => {
        console.error(error.message);
        finish(1);
    });
    child.on('exit', (code) => finish(code ?? 1));
    control.on('data', () => child.kill('SIGKILL'));
});
control.on('error', () => undefined);

function finish(code: number): void {
    // the adapter may be gone, if the user let the program go on by itself
    if (!control.writable) process.exit(code);
    control.on('close', () => process.exit(code));
    control.end(`exit ${code}\n`);
}

// Ctrl+C reaches the program as well, and this has to outlive it
process.on('SIGINT', () => undefined);
