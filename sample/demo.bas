$CONSOLE:ONLY
$DEBUG
' Things to try:
'   - set a breakpoint on line 16 and press F5
'   - F11 stops at every statement of line 19, F10 goes over the whole line
'   - right-click a line: Run to Cursor, Jump to Cursor
'   - line 23 raises an error: the pause shows its text
'   - while paused, right-click total in the Variables view: Set Value, Break on Value Change
DIM SHARED total AS LONG
DIM i AS LONG

' a breakpoint here moves down to the next line with code
Dim Result(1 to 3) as long

FOR i = 1 TO 3
    AddSquare i
    Result(i) = total
NEXT
IF total > 10 THEN PRINT "big": total = 10 ELSE PRINT "small": total = 0

INPUT "Your name"; who$
PRINT "Hello, "; who$
ERROR 5
PRINT "The program went on after the error"
SYSTEM

SUB AddSquare (n AS LONG)
    DIM square AS LONG
    square = n * n
    total = total + square
    PRINT n; "squared is"; square
END SUB
