# QB64pe Debugger for VS Code

Compiles a QB64 Phoenix Edition program and debugs it from VS Code, through the same `$DEBUG` protocol the QB64pe IDE uses.

## Use

1. Set `qb64pe-debug.compilerPath` to your `qb64pe` executable. It needs the debugger fixes of [QB64pe PR #875](https://github.com/QB64-Phoenix-Edition/QB64pe/pull/875), and the `-d` option of the `debugger-symbols` branch to show variables.
2. Put `$DEBUG` at the top of the program.
3. Open the `.bas` file and press F5. The executable is written next to it.

Breakpoints, continue, pause, step over (whole line), step into (one statement), step out, Run to Cursor, Jump to Cursor (within the same procedure), the call stack, and unhandled errors with their text all work. Continuing after an error answers yes to the program's "Continue?".

They work in `$INCLUDE` files too. Step into enters the code that a file adds in the middle of the program, step over runs it as one step, and step out runs it to its end. A breakpoint in a file that is included more than once stops in each place. This needs the `debugger-includes` branch of QB64pe; with older versions, stepping goes over that code.

While paused, the Variables view shows the procedure's variables and the shared ones, with arrays and TYPEs that open. They can be changed there, watched, or read by pointing at them in the source. Watches take variables, elements and members, such as `team(i + 1).at.x`, but don't calculate. Values are shown and typed as in QB64: `&HFF`, `"a" + CHR$(10)`.

The values are also shown at the end of each line, from the top of the paused procedure down to the line it's paused at. Turn that off with VS Code's `debug.inlineValues` setting.

To find out where a value changes, right-click it in the Variables view and choose Break on Value Change. The program pauses at the line after the change, and the Debug Console shows the value before and after. An array's element or a TYPE's member can be watched too. A procedure's variable is watched in each of its calls.

While editing, typing a call shows its parameters and highlights the current one: for the program's own SUBs and FUNCTIONs, those in its `$INCLUDE` files and `DECLARE LIBRARY` blocks, and QB64's own commands. Ctrl+Shift+Space (Cmd+Shift+Space on a Mac) shows them again.

Go to Definition (F12) works on variables, constants, TYPEs and their members, SUBs, FUNCTIONs, labels and the name of an `$INCLUDE` file. For a variable that isn't declared, it goes to its first use. Pointing at a name shows its declaration and the comment next to or above it; pointing at a QB64 command shows its syntax and a link to the wiki. The Outline view and Go to Symbol list the file's SUBs, FUNCTIONs, TYPEs, constants, shared variables and labels.

Suggestions while typing are the names that can be used at that place, a TYPE's members after a period, types after `AS`, labels after `GOTO` and `GOSUB`, and QB64's keywords. Tab takes one. Enter only ends the line, so that a variable called `i` doesn't become `If`; to change that, set `editor.acceptSuggestionOnEnter` for `[qb64]`.

When a program is opened or saved, the compiler checks it, and its errors and warnings are underlined, in `$INCLUDE` files too. Nothing is built, so it takes a fraction of a second, or some seconds for a very large program. It needs `qb64pe-debug.compilerPath`; turn it off with `qb64pe-debug.checkOnSave`.

`.bas`, `.bi` and `.bm` files open as QB64, with its own colors. To keep them in another language, use VS Code's `files.associations` setting; debugging and the rest work there too, as long as it's Visual Basic.

A line you change is tidied up as in the QB64pe IDE when the cursor leaves it: `?left$(TXT$,2):x=4` becomes `Print Left$(txt$, 2): x = 4`. That covers keywords, `?`, spaces, and the names of variables, constants, TYPEs and their members, SUBs and FUNCTIONs, which are written as they were declared, in `$INCLUDE` files too. Other lines stay as they are; Format Document does the whole file. Format on save is off for QB64 unless you turn it on for `[qb64]`. In the settings:

- `qb64pe-debug.correctWhileTyping` turns it off while typing.
- `qb64pe-debug.keywordCase` is `CamelCase`, `UPPERCASE` or `lowercase`.
- `qb64pe-debug.correctSpacing` and `qb64pe-debug.correctNames` turn off those parts.

## Limits

- Of the procedures in the call stack, only the paused one's own variables can be read. The main module's can always be.
- `_Dynamic` arrays inside a TYPE aren't shown, nor arrays received by a procedure that never uses an index on them.
- Break on Value Change takes single values, not whole arrays or TYPEs, and is forgotten when the program ends. The pause comes at the next line, so a loop that fits in one line runs to its end first. A change made by the very last line isn't seen.
- QB64pe's own include files and `$USELIBRARY` libraries can't be stopped at. Stepping goes over them. Jump to Cursor only works within the same file.
- A program waiting in `INPUT` or `SLEEP` pauses only once it moves on.
- Next to the code, whole arrays and TYPEs aren't shown, only their elements and members. Values are the current ones, not those from when each line ran.
- While editing an `$INCLUDE` file, only the procedures in it and in the files it includes are known, not those of the program that includes it.
- A few commands have no parameter help because QB64pe has no syntax reference for them, such as `INPUT`, `SWAP` and `_MEMPUT`. It's left out for `PRINT` on purpose.
- The compiler stops at the first error, so only one is shown at a time, and warnings only once there are none. It sees the saved file, not what is being typed. An `$INCLUDE` file is checked when saved if a program that includes it is open.
- With `$NOPREFIX`, commands written without their underscore aren't colored or corrected.
- Only declared names are corrected: not labels, nor variables that are just used. Changing how a declaration is written doesn't change the lines that use it until Format Document. Spaces before a comment, in `DATA` and in metacommands are left as they are.
- Text goes to the integrated terminal for programs with `$CONSOLE`; see `console` in launch.json to change that.

## Develop

`npm install`, then F5 in VS Code opens a window on `sample/`. `npm test` needs a compiler: set `QB64PE`, or it uses `~/git/QB64pe/qb64pe_includes`. `npm run package` writes the `.vsix`; install it with Extensions: Install from VSIX. The tests compile one program at a time because builds share the compiler's temporary folder.

`src/protocol.ts` is the `$DEBUG` client, `src/inspector.ts` finds and reads variables using the compiler's symbol file, `src/session.ts` is the debug adapter (free of VS Code imports), `src/launcher.ts` the small process that starts programs inside a terminal. `src/editor.ts` is the part that works while editing and next to the code, with `src/autoFormat.ts` and `src/checker.ts`, on top of `src/format.ts`, `src/names.ts`, `src/inlineValues.ts`, `src/navigation.ts`, `src/completion.ts`, `src/report.ts`, `src/signatures.ts`, `src/declarations.ts` and `src/template.ts`. `src/builtins.ts` is generated from QB64pe's source: run `node scripts/builtins.mjs [QB64pe folder]` to update it. `syntaxes/qb64.tmLanguage.json` and `src/keywords.ts` are too: `node scripts/grammar.mjs [QB64pe folder]`.
