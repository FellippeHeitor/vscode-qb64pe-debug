// The symbol file written by the compiler's -d option.

export interface Member {
    name: string;
    type: string;
    offset: number;
    /** Index in types, if it's made of a TYPE. */
    udt?: number;
    /** Lower bound and number of elements of each dimension. */
    bounds?: [number, number][];
    elementSize?: number;
    /** A _Dynamic array, which is somewhere else in memory. */
    dynamic?: boolean;
}

export interface UserType {
    name: string;
    size: number;
    members: Member[];
}

export interface Variable {
    /** With its type suffix, and "()" if it's an array. */
    name: string;
    type: string;
    /** Internal name of its procedure, empty for the main module. */
    scope: string;
    slot: number;
    line: number;
    shared?: boolean;
    udt?: number;
    /** Only for arrays. -1 if the compiler couldn't tell. */
    dimensions?: number;
    include?: string;
}

/** Each time that a file is included. */
export interface IncludedFile {
    path: string;
    /** Number of its first line in "lines" and in the debug protocol. */
    firstLine: number;
    lineCount: number;
    /** Number of the line that includes it. */
    includedAt: number;
}

export interface Symbols {
    version: number;
    pointerSize: number;
    /** Lines the program can stop at. */
    lines: number[];
    /** Missing if the compiler can't stop in $INCLUDE files. */
    files?: IncludedFile[];
    types: UserType[];
    variables: Variable[];
}

export function parseSymbols(text: string): Symbols | undefined {
    const symbols = JSON.parse(text) as Symbols;
    return symbols.version === 1 ? symbols : undefined;
}

/** The name without "()" and the type suffix. */
export function plainName(variable: Variable): string {
    return variable.name.replace(/\(\)$/, '').replace(/[~%&!#$`]+\d*$/, '');
}

/** Whether a name typed by the user, with or without suffix, means this variable. */
export function matches(variable: Variable, name: string): boolean {
    const wanted = name.toUpperCase();
    return wanted === plainName(variable).toUpperCase() || wanted === variable.name.replace(/\(\)$/, '').toUpperCase();
}
