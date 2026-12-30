# QB64pe Debugger for VS Code

Compiles a QB64 Phoenix Edition program and debugs it from VS Code, through the same `$DEBUG` protocol the QB64pe IDE uses.

## Use

1. Set `qb64pe-debug.compilerPath` to your `qb64pe` executable. It needs the debugger fixes of [QB64pe PR #875](https://github.com/QB64-Phoenix-Edition/QB64pe/pull/875).
2. Put `$DEBUG` at the top of the program.
3. Open the `.bas` file and press F5. The executable is written next to it.

Breakpoints, continue, pause, step over (whole line), step into (one statement), step out, Run to Cursor, Jump to Cursor (within the same procedure), the call stack, and unhandled errors with their text all work. Continuing after an error answers yes to the program's "Continue?".

## Limits

- Variables, watches and data breakpoints aren't available yet: the compiler doesn't export what is needed to find them.
- Code in `$INCLUDE` files can't be stopped at. Stepping goes over it.
- A program waiting in `INPUT` or `SLEEP` pauses only once it moves on.
- Text goes to the integrated terminal for programs with `$CONSOLE`; see `console` in launch.json to change that.

## Develop

`npm install`, then F5 in VS Code opens a window on `sample/`. `npm test` needs a compiler: set `QB64PE`, or it uses `~/git/QB64pe/qb64pe_debugfix7`. The tests compile one program at a time because builds share the compiler's temporary folder.

`src/protocol.ts` is the `$DEBUG` client, `src/session.ts` the debug adapter (free of VS Code imports), `src/launcher.ts` the small process that starts programs inside a terminal.
