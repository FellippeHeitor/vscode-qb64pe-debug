# QB64pe Debugger for VS Code

Compiles a QB64 Phoenix Edition program and debugs it from VS Code, through the same `$DEBUG` protocol the QB64pe IDE uses.

## Use

1. Set `qb64pe-debug.compilerPath` to your `qb64pe` executable. It needs the debugger fixes of [QB64pe PR #875](https://github.com/QB64-Phoenix-Edition/QB64pe/pull/875), and the `-d` option of the `debugger-symbols` branch to show variables.
2. Put `$DEBUG` at the top of the program.
3. Open the `.bas` file and press F5. The executable is written next to it.

Breakpoints, continue, pause, step over (whole line), step into (one statement), step out, Run to Cursor, Jump to Cursor (within the same procedure), the call stack, and unhandled errors with their text all work. Continuing after an error answers yes to the program's "Continue?".

While paused, the Variables view shows the procedure's variables and the shared ones, with arrays and TYPEs that open. They can be changed there, watched, or read by pointing at them in the source. Watches take variables, elements and members, such as `team(i + 1).at.x`, but don't calculate. Values are shown and typed as in QB64: `&HFF`, `"a" + CHR$(10)`.

To find out where a value changes, right-click it in the Variables view and choose Break on Value Change. The program pauses at the line after the change, and the Debug Console shows the value before and after. An array's element or a TYPE's member can be watched too. A procedure's variable is watched in each of its calls.

## Limits

- Of the procedures in the call stack, only the paused one's own variables can be read. The main module's can always be.
- `_Dynamic` arrays inside a TYPE aren't shown, nor arrays received by a procedure that never uses an index on them.
- Break on Value Change takes single values, not whole arrays or TYPEs, and is forgotten when the program ends. The pause comes at the next line, so a loop that fits in one line runs to its end first. A change made by the very last line isn't seen.
- Code in `$INCLUDE` files can't be stopped at. Stepping goes over it.
- A program waiting in `INPUT` or `SLEEP` pauses only once it moves on.
- Text goes to the integrated terminal for programs with `$CONSOLE`; see `console` in launch.json to change that.

## Develop

`npm install`, then F5 in VS Code opens a window on `sample/`. `npm test` needs a compiler: set `QB64PE`, or it uses `~/git/QB64pe/qb64pe_symbols`. The tests compile one program at a time because builds share the compiler's temporary folder.

`src/protocol.ts` is the `$DEBUG` client, `src/inspector.ts` finds and reads variables using the compiler's symbol file, `src/session.ts` is the debug adapter (free of VS Code imports), `src/launcher.ts` the small process that starts programs inside a terminal.
