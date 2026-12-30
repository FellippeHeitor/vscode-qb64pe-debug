$CONSOLE:ONLY
$DEBUG
' a comment
DIM SHARED n AS LONG

n = 1: n = 2: IF n = 2 THEN n = 3 ELSE n = 4
n = 5 + _
    6 + _
    7
PRINT "n is"; n
STOP
SYSTEM
' nothing after this
