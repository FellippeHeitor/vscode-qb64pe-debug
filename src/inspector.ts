// Finds, reads and changes the variables of a paused program.

import type { Place, ProgramLink } from './protocol.ts';
import { matches, plainName, type Symbols, type UserType, type Variable } from './symbols.ts';
import { decode, encode, readSize, type FloatFormat } from './values.ts';

/** One place in memory, or a group of them that can be opened. */
export interface Item {
    name: string;
    /** What to type to get it. */
    path: string;
    type: string;
    variable: Variable;
    /** Indexes given so far for the variable, if it's an array. */
    indexes: number[];
    /** Bytes from the start of the variable or of its element. */
    offset: number;
    /** It is, or is in, a member of a TYPE. */
    member: boolean;
    udt?: UserType;
    /** Lower and upper bounds of the dimensions still to be given an index. */
    bounds?: [number, number][];
    /** For a member array: bytes between elements of its first remaining dimension. */
    stride?: number;
    /** Why it can't be shown. */
    unavailable?: string;
}

/** Where a name is looked up. */
export interface Scope {
    /** Internal name of the procedure, empty for the main module. */
    sub: string;
    /** Its variables can be read: it's where the program is paused. */
    current: boolean;
    /** Names brought in with a SHARED statement. */
    sharedNames: Set<string>;
}

export class Inspector {
    constructor(
        private readonly link: ProgramLink,
        private readonly symbols: Symbols,
        private readonly float: FloatFormat,
    ) {}

    locals(scope: Scope): Promise<Item[]> {
        return this.items(this.symbols.variables.filter((variable) => variable.scope === scope.sub));
    }

    /** Variables of the main module that a procedure can use. */
    shared(scope: Scope): Promise<Item[]> {
        return this.items(this.symbols.variables.filter((variable) => isShared(variable, scope)));
    }

    /** The text of a value, or a description of what can be opened. */
    async show(item: Item): Promise<string> {
        if (item.unavailable) return item.unavailable;
        if (item.bounds) return `${item.type}(${item.bounds.map(([low, high]) => `${low} TO ${high}`).join(', ')})`;
        if (item.udt) return item.type;
        return this.text(item, await this.link.read(this.place(item)));
    }

    /** The text of a value the program sent. */
    text(item: Item, bytes: Buffer): string {
        return decode(item.type, bytes, this.symbols.pointerSize, this.float);
    }

    async change(item: Item, text: string): Promise<void> {
        if (item.unavailable || item.bounds || item.udt) throw new Error(`${item.path} can't be changed as a whole`);
        const bytes = encode(item.type, text, this.symbols.pointerSize, this.float);
        this.link.write(this.place(item), bytes);
    }

    count(item: Item): { named: number; indexed: number } {
        if (item.unavailable) return { named: 0, indexed: 0 };
        if (item.bounds) return { named: 0, indexed: Math.max(0, item.bounds[0][1] - item.bounds[0][0] + 1) };
        return { named: item.udt ? visibleMembers(item.udt).length : 0, indexed: 0 };
    }

    children(item: Item, start = 0, count = Infinity): Item[] {
        if (item.bounds) {
            const [low, high] = item.bounds[0];
            const children = [];
            const first = low + start;
            for (let index = first; index <= high && index < first + count; index++) children.push(this.element(item, index));
            return children;
        }
        return item.udt ? visibleMembers(item.udt).map(({ name }) => this.member(item, name)) : [];
    }

    /** Finds what an expression such as team(2).at.x stands for. */
    async evaluate(expression: string, scope: Scope): Promise<Item> {
        const parser = new Parser(expression);
        const item = await this.path(parser, scope);
        parser.end();
        return item;
    }

    private async path(parser: Parser, scope: Scope): Promise<Item> {
        const words = parser.name().split('.');
        // names can have periods, so the longest one that exists wins
        let variable: Variable | undefined;
        let used = words.length;
        for (; used > 0 && !variable; used--) {
            variable = this.find(words.slice(0, used).join('.'), scope, used === words.length && parser.peek('('));
        }
        if (!variable) throw new Error(`There is no variable ${words[0]} here`);
        if (variable.scope !== '' && !scope.current) throw new Error('Only the variables of the procedure being run can be read');
        let item = await this.root(variable);
        for (const name of words.slice(used + 1)) item = this.member(item, name);
        for (;;) {
            if (parser.take('(')) {
                if (item.unavailable) throw new Error(`${item.path}: ${item.unavailable}`);
                do {
                    if (!item.bounds) throw new Error(`${item.path} doesn't take that index`);
                    item = this.element(item, await this.index(parser, scope));
                } while (parser.take(','));
                parser.expect(')');
            } else if (parser.take('.')) {
                for (const name of parser.name().split('.')) item = this.member(item, name);
            } else {
                return item;
            }
        }
    }

    /** A number or another variable, optionally plus or minus a number. */
    private async index(parser: Parser, scope: Scope): Promise<number> {
        let value = parser.number();
        if (value === undefined) {
            const item = await this.path(parser, scope);
            value = Math.round(Number(await this.show(item)));
            if (Number.isNaN(value)) throw new Error(`${item.path} can't be used as an index`);
        }
        for (let more = parser.offset(); more !== undefined; more = parser.offset()) value += more;
        return value;
    }

    private find(name: string, scope: Scope, asArray: boolean): Variable | undefined {
        const { variables } = this.symbols;
        const found = [
            ...variables.filter((variable) => variable.scope === scope.sub && matches(variable, name)),
            ...variables.filter((variable) => isShared(variable, scope) && matches(variable, name)),
        ];
        // a variable and an array can have the same name
        return found.find((variable) => (variable.dimensions !== undefined) === asArray) ?? found[0];
    }

    private items(variables: Variable[]): Promise<Item[]> {
        return Promise.all(
            variables.map(async (variable) => {
                const item = await this.root(variable);
                const clashes = variables.some((other) => other !== variable && matches(other, plainName(variable)));
                return clashes ? { ...item, name: variable.name, path: variable.name.replace(/\(\)$/, '') } : item;
            }),
        );
    }

    private async root(variable: Variable): Promise<Item> {
        const name = plainName(variable);
        const item: Item = {
            name,
            path: name,
            type: variable.type,
            variable,
            indexes: [],
            offset: 0,
            member: false,
            udt: variable.udt === undefined ? undefined : this.symbols.types[variable.udt],
        };
        if (variable.dimensions === undefined) return item;
        if (variable.dimensions < 1) return { ...item, unavailable: '(unknown dimensions)' };
        const bounds = await this.link.bounds(variable.scope, variable.slot, variable.dimensions);
        return bounds.length > 0 ? { ...item, bounds } : { ...item, unavailable: '(not dimensioned yet)' };
    }

    private element(item: Item, index: number): Item {
        const [[low, high], ...rest] = item.bounds!;
        if (index < low || index > high) throw new Error(`${item.path}: ${index} is out of bounds (${low} TO ${high})`);
        const path = item.path.endsWith(')') && item.name.startsWith('(')
            ? `${item.path.slice(0, -1)}, ${index})`
            : `${item.path}(${index})`;
        const element: Item = { ...item, name: `(${index})`, path, bounds: rest.length > 0 ? rest : undefined };
        if (item.stride === undefined) {
            element.indexes = [...item.indexes, index];
        } else {
            // the first index is the one that changes fastest in memory
            element.offset = item.offset + (index - low) * item.stride;
            element.stride = rest.length > 0 ? item.stride * (high - low + 1) : undefined;
        }
        return element;
    }

    private member(item: Item, name: string): Item {
        const member = !item.bounds && item.udt?.members.find((candidate) => candidate.name.toUpperCase() === memberName(name));
        if (!member) throw new Error(`${item.path} has no member ${name}`);
        return {
            name: member.name,
            path: `${item.path}.${member.name}`,
            type: member.type,
            variable: item.variable,
            indexes: item.indexes,
            offset: item.offset + member.offset,
            member: true,
            udt: member.udt === undefined ? undefined : this.symbols.types[member.udt],
            bounds: member.bounds?.map(([low, count]) => [low, low + count - 1]),
            stride: member.elementSize,
            unavailable: member.dynamic ? "(_Dynamic members can't be shown)" : undefined,
        };
    }

    /** Where a single value is. */
    place(item: Item): Place {
        const { variable, indexes, offset, member, type } = item;
        const size = readSize(type, this.symbols.pointerSize, member || indexes.length > 0);
        return {
            scope: variable.scope,
            slot: variable.slot,
            indexes,
            elementSize: indexes.length > 0 && variable.udt !== undefined ? this.symbols.types[variable.udt].size : 0,
            member,
            offset,
            size,
            type,
        };
    }
}

const memberName = (name: string) => name.replace(/[~%&!#$`]+\d*$/, '').toUpperCase();

/** The compiler's own members, as in _MEM, start with a symbol. */
const visibleMembers = (type: UserType) => type.members.filter(({ name }) => /^\w/.test(name));

function isShared(variable: Variable, scope: Scope): boolean {
    if (scope.sub === '' || variable.scope !== '') return false;
    return variable.shared || scope.sharedNames.has(plainName(variable).toUpperCase());
}

class Parser {
    private position = 0;

    constructor(private readonly text: string) {}

    name(): string {
        const name = this.match(/[A-Za-z_][\w.]*(?:[~%&!#$`]+\d*)?/y);
        if (!name) throw new Error('Expected the name of a variable, such as a, b(1) or c.d');
        return name;
    }

    number(): number | undefined {
        const text = this.match(/[+-]?\s*\d+/y);
        return text === undefined ? undefined : Number(text.replace(/\s/g, ''));
    }

    offset(): number | undefined {
        const text = this.match(/[+-]\s*\d+/y);
        return text === undefined ? undefined : Number(text.replace(/\s/g, ''));
    }

    peek(char: string): boolean {
        return this.text.slice(this.position).trimStart().startsWith(char);
    }

    take(char: string): boolean {
        if (!this.peek(char)) return false;
        this.position = this.text.indexOf(char, this.position) + 1;
        return true;
    }

    expect(char: string): void {
        if (!this.take(char)) throw new Error(`Expected ${char}`);
    }

    end(): void {
        const rest = this.text.slice(this.position).trim();
        if (rest) throw new Error(`Only variables can be evaluated, not "${rest}"`);
    }

    private match(pattern: RegExp): string | undefined {
        while (/\s/.test(this.text[this.position] ?? '')) this.position++;
        pattern.lastIndex = this.position;
        const found = pattern.exec(this.text);
        if (!found) return undefined;
        this.position = pattern.lastIndex;
        return found[0];
    }
}
