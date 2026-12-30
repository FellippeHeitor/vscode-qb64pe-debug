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
    /** The watched values that changed, if that is why it paused. */
    changes: Change[];
    /** Innermost frame first. */
    frames: Frame[];
}

export interface Change {
    /** The number given to watch. */
    id: number;
    before: Buffer;
    after: Buffer;
}

export interface Handshake {
    lineCount: number;
    breakpoints: number[];
    paused: boolean;
}

/** Where a value is in the program. */
export interface Place {
    scope: string;
    slot: number;
    /** Empty if the variable isn't an array. */
    indexes: number[];
    /** Size of the array's elements if they're of a TYPE, or else 0. */
    elementSize: number;
    member: boolean;
    offset: number;
    size: number;
    type: string;
}

/** Programs made by older versions of QB64pe don't answer what they find invalid. */
const REPLY_TIMEOUT = 3000;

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
            // a procedure of an $INCLUDE file comes after "(file, line) ", which the frame's line already tells
            const name = (match ? match[1] : entry).replace(/^\(.*?, \d+\) (?=SUB |FUNCTION )/, '');
            return { name, from: match ? Number(match[2]) : 0 };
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
    private changes: Change[] = [];
    private nextRequest = 1;
    private readonly requests = new Map<number, (reply: Buffer | Error) => void>();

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
                socket.on('close', () => {
                    this.dropRequests();
                    this.emit('close');
                });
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

    /** The bytes of a value. Only while paused. */
    read(place: Place): Promise<Buffer> {
        return this.request((id) => this.send(`get ${kind(place.scope)} var`, encodePlace(place, id, false)));
    }

    /** Only while paused. There's no reply: read it again to see the result. */
    write(place: Place, value: Buffer): void {
        const length = Buffer.alloc(2);
        length.writeInt16LE(value.length);
        this.send(`set ${kind(place.scope)} address`, Buffer.concat([encodePlace(place, 0, true), length, value]));
    }

    /**
     * Pauses when a value changes, until unwatch. id must be unique. If the
     * program is running, it's compared from the next line on.
     */
    watch(id: number, place: Place): void {
        this.sendWatchpoint('set', id, place);
    }

    unwatch(id: number, place: Place): void {
        this.sendWatchpoint('clear', id, place);
    }

    private sendWatchpoint(action: 'set' | 'clear', id: number, place: Place): void {
        this.send(`${action} ${kind(place.scope)} watchpoint`, Buffer.concat([encodePlace(place, 0, true, id), text('changed')]));
    }

    /** Lower and upper bounds of an array, or none if it doesn't exist yet. */
    async bounds(scope: string, slot: number, dimensions: number): Promise<[number, number][]> {
        const reply = await this.request((id) =>
            this.send(`get ${kind(scope)} bounds`, Buffer.concat([...[id, slot, dimensions].map(int32), Buffer.from(scope, 'latin1')])),
        );
        const bounds: [number, number][] = [];
        for (let i = 0; i + 16 <= reply.length; i += 16) {
            bounds.push([Number(reply.readBigInt64LE(i)), Number(reply.readBigInt64LE(i + 8))]);
        }
        return bounds;
    }

    private request(send: (id: number) => void): Promise<Buffer> {
        return new Promise((resolve, reject) => {
            const id = this.nextRequest++;
            const timer = setTimeout(() => this.requests.get(id)?.(new Error('(not available)')), REPLY_TIMEOUT);
            this.requests.set(id, (reply) => {
                clearTimeout(timer);
                this.requests.delete(id);
                if (reply instanceof Error) reject(reply);
                else resolve(reply);
            });
            send(id);
        });
    }

    private dropRequests(): void {
        for (const done of [...this.requests.values()]) done(new Error('(not available)'));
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
            case 'value changed': {
                const end = 8 + value.readInt32LE(4);
                this.changes.push({ id: value.readInt32LE(0), before: value.subarray(8, end), after: value.subarray(end) });
                break;
            }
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
            case 'address read':
                // index, array index, member and our request, then the value
                if (value.length >= 16) this.requests.get(value.readInt32LE(12))?.(value.subarray(16));
                break;
            case 'array bounds':
                this.requests.get(value.readInt32LE(0))?.(value.subarray(4));
                break;
            case 'request failed': {
                // our request, or 0 if it had none, the command, and the reason after a zero
                if (value.length < 4) break;
                const reason = value.subarray(value.indexOf(0, 4) + 1).toString('latin1');
                this.requests.get(value.readInt32LE(0))?.(new Error(`(${reason})`));
                break;
            }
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
            changes: this.changes,
        };
        this.changes = [];
        this.statement = undefined;
        this.errorText = undefined;
    }
}

const kind = (scope: string) => (scope === '' ? 'global' : 'local');

function text(value: string): Buffer {
    const length = Buffer.alloc(2);
    length.writeInt16LE(value.length);
    return Buffer.concat([length, Buffer.from(value, 'latin1')]);
}

/** number is the IDE's one for the variable. We only use it to tell watchpoints apart. */
function encodePlace(place: Place, id: number, writing: boolean, number = 0): Buffer {
    const member = int32(place.member ? 1 : 0);
    return Buffer.concat([
        int32(number),
        Buffer.from([place.indexes.length > 0 ? 0xff : 0]),
        int32(0), // its line, for a check that asking for the bounds replaces
        int32(place.slot),
        int32(place.indexes.length * 4),
        ...place.indexes.map(int32),
        int32(place.elementSize),
        ...(writing ? [member] : []),
        member,
        int32(place.offset),
        int32(place.size),
        int32(id),
        text(place.scope),
        text(place.type),
    ]);
}
