# QB64pe Debugger for VS Code

Compiles a QB64 Phoenix Edition program and debugs it from VS Code, through the same `$DEBUG` protocol the QB64pe IDE uses.

## Use

1. Set `qb64pe-debug.compilerPath` to your `qb64pe` executable. It needs the debugger fixes of [QB64pe PR #875](https://github.com/QB64-Phoenix-Edition/QB64pe/pull/875), and the `-d` option of the `debugger-symbols` branch to show variables.
2. Put `$DEBUG` at the top of the program.
3. Open the `.bas` file and press F5. The executable is written next to it.

Breakpoints, continue, pause, step over (whole line), step into (one statement), step out, Run to Cursor, Jump to Cursor (within the same procedure), the call stack, and unhandled errors with their text all work. Continuing after an error answers yes to the program's "Continue?".

While paused, the Variables view shows the procedure's variables and the shared ones, with arrays and TYPEs that open. They can be changed there, watched, or read by pointing at them in the source. Watches take variables, elements and members, such as `team(i + 1).at.x`, but don't calculate. Values are shown and typed as in QB64: `&HFF`, `"a" + CHR$(10)`.

The values are also shown at the end of each line, from the top of the paused procedure down to the line it's paused at. Turn that off with VS Code's `debug.inlineValues` setting.

To find out where a value changes, right-click it in the Variables view and choose Break on Value Change. The program pauses at the line after the change, and the Debug Console shows the value before and after. An array's element or a TYPE's member can be watched too. A procedure's variable is watched in each of its calls.

While editing, typing a call shows its parameters and highlights the current one: for the program's own SUBs and FUNCTIONs, those in its `$INCLUDE` files and `DECLARE LIBRARY` blocks, and QB64's own commands. Ctrl+Shift+Space (Cmd+Shift+Space on a Mac) shows them again.

`.bas`, `.bi` and `.bm` files open as QB64, with its own colors. To keep them in another language, use VS Code's `files.associations` setting; debugging and the rest work there too, as long as it's Visual Basic.

Keywords are corrected as in the QB64pe IDE, `print left$(a$, 2)` to `Print Left$(a$, 2)`, when the cursor leaves a line you changed. Other lines stay as they are; Format Document corrects the whole file. Choose `CamelCase`, `UPPERCASE` or `lowercase` with `qb64pe-debug.keywordCase`, or turn it off with `qb64pe-debug.correctKeywords`. Format on save is off for QB64 unless you turn it on for `[qb64]`.

## Limits

- Of the procedures in the call stack, only the paused one's own variables can be read. The main module's can always be.
- `_Dynamic` arrays inside a TYPE aren't shown, nor arrays received by a procedure that never uses an index on them.
- Break on Value Change takes single values, not whole arrays or TYPEs, and is forgotten when the program ends. The pause comes at the next line, so a loop that fits in one line runs to its end first. A change made by the very last line isn't seen.
- Code in `$INCLUDE` files can't be stopped at. Stepping goes over it.
- A program waiting in `INPUT` or `SLEEP` pauses only once it moves on.
- Next to the code, whole arrays and TYPEs aren't shown, only their elements and members. Values are the current ones, not those from when each line ran.
- While editing an `$INCLUDE` file, only the procedures in it and in the files it includes are known, not those of the program that includes it.
- A few commands have no parameter help because QB64pe has no syntax reference for them, such as `INPUT`, `SWAP` and `_MEMPUT`. It's left out for `PRINT` on purpose.
- With `$NOPREFIX`, commands written without their underscore aren't colored or corrected.
- Text goes to the integrated terminal for programs with `$CONSOLE`; see `console` in launch.json to change that.

## Develop

`npm install`, then F5 in VS Code opens a window on `sample/`. `npm test` needs a compiler: set `QB64PE`, or it uses `~/git/QB64pe/qb64pe_symbols`. The tests compile one program at a time because builds share the compiler's temporary folder.

`src/protocol.ts` is the `$DEBUG` client, `src/inspector.ts` finds and reads variables using the compiler's symbol file, `src/session.ts` is the debug adapter (free of VS Code imports), `src/launcher.ts` the small process that starts programs inside a terminal. `src/editor.ts` is the part that works while editing and next to the code, with `src/autoCase.ts`, on top of `src/keywordCase.ts`, `src/inlineValues.ts`, `src/signatures.ts`, `src/declarations.ts` and `src/template.ts`. `src/builtins.ts` is generated from QB64pe's source: run `node scripts/builtins.mjs [QB64pe folder]` to update it. `syntaxes/qb64.tmLanguage.json` and `src/keywords.ts` are too: `node scripts/grammar.mjs [QB64pe folder]`.
