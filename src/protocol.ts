// Client side of the $DEBUG protocol: takes the QB64pe IDE's place.
//
// The program connects to us on the port given in QB64DEBUGPORT. A message is a
// little-endian i32 with its length, followed by "command" or "command:value",
// where value is binary.

import { EventEmitter } from 'node:events';
import * as net from 'node:net';

export interface Frame {
    /** Procedure name, or an empty string for the main module. */
    name: string;
    line: number;
}

export type StopKind = 'line' | 'breakpoint' | 'watchpoint' | 'error';

export interface Stop {
    kind: StopKind;
    line: number;
    /** Separators after the start of the next statement, if the program told us. */
    statement?: number;
    /** Internal name of the current procedure, empty in the main module. */
    sub: string;
    errorText?: string;
    /** Innermost frame first. */
    frames: Frame[];
}

export interface Handshake {
    lineCount: number;
    breakpoints: number[];
    paused: boolean;
}

export function int32(value: number): Buffer {
    const bytes = Buffer.alloc(4);
    bytes.writeInt32LE(value);
    return bytes;
}

export function encode(command: string, value?: Buffer): Buffer {
    const body = value ? Buffer.concat([Buffer.from(command + ':', 'latin1'), value]) : Buffer.from(command, 'latin1');
    return Buffer.concat([int32(body.length), body]);
}

/** Turns a stream of bytes back into messages, however it was split. */
export class Decoder {
    private pending: Buffer = Buffer.alloc(0);

    push(data: Buffer): { command: string; value: Buffer }[] {
        this.pending = Buffer.concat([this.pending, data]);
        const messages = [];
        while (this.pending.length >= 4) {
            const length = this.pending.readInt32LE(0);
            if (length < 0) throw new Error('Malformed message from the program');
            if (this.pending.length < length + 4) break;
            const body = this.pending.subarray(4, 4 + length);
            this.pending = this.pending.subarray(4 + length);
            const colon = body.indexOf(0x3a);
            messages.push({
                command: body.toString('latin1', 0, colon < 0 ? body.length : colon),
                value: colon < 0 ? Buffer.alloc(0) : body.subarray(colon + 1),
            });
        }
        return messages;
    }
}

/**
 * The program lists the calls outermost first, each with the line it was made
 * from. So a frame's own line is found in the entry of the frame it called.
 */
export function buildFrames(callStack: string, line: number): Frame[] {
    const calls = callStack
        .split('\0')
        .filter((entry) => entry !== '')
        .map((entry) => {
            const match = /^(.*), line\s*(-?\d+)$/.exec(entry);
            return match ? { name: match[1], from: Number(match[2]) } : { name: entry, from: 0 };
        });
    const frames: Frame[] = [];
    let current = line;
    for (const call of calls.reverse()) {
        frames.push({ name: call.name, line: current });
        current = call.from;
    }
    frames.push({ name: '', line: current });
    return frames;
}

/**
 * Events:
 *   stop (Stop)       paused, accepting commands
 *   input (boolean)   started or finished waiting for the user
 *   quit (string)     the program said it ended
 *   close             the connection is gone
 */
export class ProgramLink extends EventEmitter {
    private server = net.createServer();
    private socket?: net.Socket;
    private decoder = new Decoder();
    private pendingStop?: Omit<Stop, 'frames' | 'sub'> & { sub?: string };
    private statement?: number;
    private errorText?: string;

    /** Starts listening and returns the port. */
    async listen(): Promise<number> {
        await new Promise<void>((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(0, '127.0.0.1', resolve);
        });
        return (this.server.address() as net.AddressInfo).port;
    }

    /** Resolves once the program connects and is waiting for the handshake. */
    accept(timeoutMs: number): Promise<void> {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
            this.server.once('close', () => {
                clearTimeout(timer);
                if (!this.socket) reject(new Error('closed'));
            });
            this.server.once('connection', (socket) => {
                clearTimeout(timer);
                this.socket = socket;
                this.server.close();
                socket.setNoDelay(true);
                socket.on('data', (data) => this.receive(data));
                socket.on('error', () => socket.destroy());
                socket.on('close', () => this.emit('close'));
                resolve();
            });
        });
    }

    handshake(options: Handshake): void {
        this.send('vwatch:ok');
        // the program sizes its arrays from this and doesn't check them later
        this.send('line count', int32(options.lineCount));
        if (options.breakpoints.length > 0) {
            this.send('breakpoint count', int32(options.breakpoints.length));
            this.send('breakpoint list', Buffer.concat(options.breakpoints.map(int32)));
        }
        this.send(options.paused ? 'break' : 'run');
    }

    send(command: string, value?: Buffer | number): void {
        if (!this.socket || this.socket.destroyed) return;
        this.socket.write(encode(command, typeof value === 'number' ? int32(value) : value));
    }

    /** Lets the program go on by itself. */
    detach(): void {
        this.send('free');
        this.socket?.end();
        this.server.close();
    }

    dispose(): void {
        this.server.close();
        this.socket?.destroy();
    }

    private receive(data: Buffer): void {
        let messages;
        try {
            messages = this.decoder.push(data);
        } catch {
            this.socket?.destroy();
            return;
        }
        for (const message of messages) this.handle(message.command, message.value);
    }

    private handle(command: string, value: Buffer): void {
        switch (command) {
            case 'statement':
                this.statement = value.readInt32LE(0);
                break;
            case 'error text':
                this.errorText = value.toString('latin1');
                break;
            case 'line number':
                this.paused('line', value);
                break;
            case 'breakpoint':
            case 'watchpoint':
            case 'error':
                this.paused(command, value);
                break;
            case 'current sub':
                if (this.pendingStop) {
                    this.pendingStop.sub = value.toString('latin1');
                    this.send('call stack');
                }
                break;
            case 'call stack':
                // also sent unasked, before the program reports an error or its end
                if (this.pendingStop?.sub !== undefined) {
                    const stop = this.pendingStop;
                    this.pendingStop = undefined;
                    this.emit('stop', { ...stop, frames: buildFrames(value.toString('latin1'), stop.line) } as Stop);
                }
                break;
            case 'enter input':
                this.emit('input', true);
                break;
            case 'leave input':
                this.emit('input', false);
                break;
            case 'quit':
                this.emit('quit', value.toString('latin1'));
                break;
        }
    }

    private paused(kind: StopKind, value: Buffer): void {
        this.pendingStop = {
            kind,
            line: value.readInt32LE(value.length - 4),
            statement: kind === 'error' ? undefined : this.statement,
            errorText: kind === 'error' ? this.errorText : undefined,
        };
        this.statement = undefined;
        this.errorText = undefined;
    }
}
