// Conversion between the program's bytes and the text shown to the user.
// Values are shown the way they would be written in a QB64 program.

/** How the program's C++ compiler stores a _FLOAT (long double). */
export type FloatFormat = 'double' | 'x87' | 'quad';

export function hostFloatFormat(platform = process.platform, arch = process.arch): FloatFormat {
    if (arch !== 'arm64') return 'x87';
    return platform === 'linux' ? 'quad' : 'double';
}

interface Numeric {
    kind: 'integer' | 'float';
    /** Bytes sent and received. */
    size: number;
    bits: number;
    signed: boolean;
}

function numeric(type: string, pointerSize: number): Numeric | undefined {
    const signed = !type.startsWith('_UNSIGNED ');
    const base = signed ? type : type.slice(10);
    const integer = (bits: number, size = bits / 8): Numeric => ({ kind: 'integer', size, bits, signed });
    const bit = /^_BIT(?: \* (\d+))?$/.exec(base);
    if (bit) {
        const bits = Number(bit[1] ?? 1);
        return integer(bits, bits > 32 ? 8 : 4);
    }
    switch (base) {
        case '_BYTE':
            return integer(8);
        case 'INTEGER':
            return integer(16);
        case 'LONG':
            return integer(32);
        case '_INTEGER64':
            return integer(64);
        case '_OFFSET':
            return integer(pointerSize * 8);
        case 'SINGLE':
            return { kind: 'float', size: 4, bits: 32, signed };
        case 'DOUBLE':
            return { kind: 'float', size: 8, bits: 64, signed };
        case '_FLOAT':
            return { kind: 'float', size: 16, bits: 256, signed };
    }
    return undefined;
}

export function fixedLength(type: string): number | undefined {
    const match = /^STRING \* (\d+)$/.exec(type);
    return match ? Number(match[1]) : undefined;
}

export const isString = (type: string) => type === 'STRING' || fixedLength(type) !== undefined;

/** Bytes to ask the program for. inPlace: a member or an array's element, not a variable. */
export function readSize(type: string, pointerSize: number, inPlace: boolean): number {
    const fixed = fixedLength(type);
    if (fixed !== undefined && inPlace) return fixed;
    if (isString(type)) return pointerSize + 4;
    const size = numeric(type, pointerSize)?.size;
    if (size === undefined) throw new Error(`${type} can't be shown`);
    return size;
}

export function decode(type: string, bytes: Buffer, pointerSize: number, float: FloatFormat): string {
    if (isString(type)) return quote(bytes);
    const format = numeric(type, pointerSize);
    if (!format || bytes.length < format.size) throw new Error(`Unexpected value for ${type}`);
    if (format.kind === 'integer') return readInteger(bytes, format).toString();
    if (format.bits === 32) return singleText(bytes.readFloatLE(0));
    return floatText(format.bits === 64 ? bytes.readDoubleLE(0) : readLongDouble(bytes, float));
}

export function encode(type: string, text: string, pointerSize: number, float: FloatFormat): Buffer {
    text = text.trim();
    if (isString(type)) {
        const bytes = unquote(text);
        const fixed = fixedLength(type);
        if (fixed !== undefined) {
            if (bytes.length > fixed) throw new Error(`${type} can't hold ${bytes.length} bytes`);
            return Buffer.concat([bytes, Buffer.alloc(fixed - bytes.length, ' ')]);
        }
        // its length travels in 16 bits
        if (bytes.length > 32767) throw new Error('The text is too long to be sent to the program');
        return bytes;
    }
    const format = numeric(type, pointerSize);
    if (!format) throw new Error(`${type} can't be changed`);
    const bytes = Buffer.alloc(format.size);
    if (format.kind === 'integer') {
        const value = parseInteger(text);
        const [low, high] = format.signed
            ? [-(1n << BigInt(format.bits - 1)), (1n << BigInt(format.bits - 1)) - 1n]
            : [0n, (1n << BigInt(format.bits)) - 1n];
        if (value < low || value > high) throw new Error(`${type} goes from ${low} to ${high}`);
        const stored = BigInt.asUintN(format.size * 8, value);
        for (let i = 0; i < format.size; i++) bytes[i] = Number((stored >> BigInt(8 * i)) & 0xffn);
        return bytes;
    }
    const value = parseFloatText(text);
    if (format.bits === 32) bytes.writeFloatLE(value);
    else if (format.bits === 64) bytes.writeDoubleLE(value);
    else writeLongDouble(bytes, value, float);
    return bytes;
}

function readInteger(bytes: Buffer, format: Numeric): bigint {
    let value = 0n;
    for (let i = format.size - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[i]);
    return format.signed ? BigInt.asIntN(format.size * 8, value) : value;
}

function parseInteger(text: string): bigint {
    const based = /^&([HOB])([0-9A-F]+)$/i.exec(text);
    try {
        if (based) return BigInt({ H: '0x', O: '0o', B: '0b' }[based[1].toUpperCase()] + based[2]);
        if (/^[+-]?\d+$/.test(text)) return BigInt(text);
    } catch {
        // digits that don't belong to the base
    }
    throw new Error(`"${text}" is not a whole number`);
}

function parseFloatText(text: string): number {
    if (/^&/.test(text)) return Number(parseInteger(text));
    if (!/^[+-]?(\d+\.?\d*|\.\d+)([DEF][+-]?\d+)?$/i.test(text)) throw new Error(`"${text}" is not a number`);
    return Number(text.replace(/[DF]/i, 'E'));
}

const floatText = (value: number) => String(value).replace('e', 'E');

/** The shortest text that gives the same SINGLE. */
function singleText(value: number): string {
    for (let digits = 1; digits < 9; digits++) {
        const text = Number(value.toPrecision(digits));
        if (Math.fround(text) === value) return floatText(text);
    }
    return floatText(value);
}

function readLongDouble(bytes: Buffer, format: FloatFormat): number {
    if (format === 'double') return bytes.readDoubleLE(0);
    const head = bytes.readUInt16LE(format === 'x87' ? 8 : 14);
    const sign = head & 0x8000 ? -1 : 1;
    const exponent = head & 0x7fff;
    // both are read as 1.fraction with 63 bits after the point
    const mantissa = format === 'x87' ? bytes.readBigUInt64LE(0) : (1n << 63n) | (bytes.readBigUInt64LE(6) >> 1n);
    if (exponent === 0) return sign * 0;
    if (exponent === 0x7fff) return BigInt.asUintN(63, mantissa) ? NaN : sign * Infinity;
    // in two steps, as the power alone may be too small for a number
    const power = exponent - 16383 - 63;
    const half = Math.trunc(power / 2);
    return sign * Number(mantissa) * 2 ** half * 2 ** (power - half);
}

function writeLongDouble(bytes: Buffer, value: number, format: FloatFormat): void {
    if (format === 'double') {
        bytes.writeDoubleLE(value);
        return;
    }
    if (!Number.isFinite(value)) throw new Error('The number is too large');
    let mantissa = 0n;
    let exponent = 0;
    let size = Math.abs(value);
    if (size !== 0) {
        exponent = 16383;
        for (; size >= 2; size /= 2) exponent++;
        for (; size < 1; size *= 2) exponent--;
        mantissa = BigInt(size * 2 ** 52) << 11n;
    }
    const head = exponent | (value < 0 || Object.is(value, -0) ? 0x8000 : 0);
    if (format === 'x87') {
        bytes.writeBigUInt64LE(mantissa, 0);
        bytes.writeUInt16LE(head, 8);
    } else {
        bytes.writeBigUInt64LE(BigInt.asUintN(63, mantissa) << 1n, 6);
        bytes.writeUInt16LE(head, 14);
    }
}

/** "say " + CHR$(34) + "hi" + CHR$(34) */
function quote(bytes: Buffer): string {
    let text = bytes.toString('utf8');
    if (text.includes('\ufffd')) text = bytes.toString('latin1');
    if (text === '') return '""';
    const parts = text.match(/[\0-\x1f"]|[^\0-\x1f"]+/g)!;
    return parts.map((part) => (/^[\0-\x1f"]$/.test(part) ? `CHR$(${part.charCodeAt(0)})` : `"${part}"`)).join(' + ');
}

/** The reverse of quote. Text without any quotes is taken as it is. */
function unquote(text: string): Buffer {
    if (!/^("|CHR\$)/i.test(text)) return Buffer.from(text);
    const piece = /\s*(?:"([^"]*)"|CHR\$\s*\(\s*(\d+)\s*\))\s*(\+|$)/iy;
    const parts: Buffer[] = [];
    for (;;) {
        const match = piece.exec(text);
        if (!match || Number(match[2] ?? 0) > 255) throw new Error('Expected text in quotes, optionally joined with + and CHR$(n)');
        parts.push(match[1] !== undefined ? Buffer.from(match[1]) : Buffer.from([Number(match[2])]));
        if (match[3] === '') return Buffer.concat(parts);
    }
}
