$CONSOLE:ONLY
$DEBUG
' Things to try:
'   - set a breakpoint on line 14 and press F5
'   - F11 stops at every statement of line 17, F10 goes over the whole line
'   - right-click a line: Run to Cursor, Jump to Cursor
'   - line 21 raises an error: the pause shows its text

DIM SHARED total AS LONG
DIM i AS LONG

' a breakpoint here moves down to the next line with code

FOR i = 1 TO 3
    AddSquare i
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
