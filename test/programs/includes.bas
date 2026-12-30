$CONSOLE:ONLY
$DEBUG
DIM SHARED total AS LONG
total = 1
'$INCLUDE:'includes_add.bi'
total = total + 1
Twice 3
Host
PRINT "total"; total
SYSTEM

SUB Host
    SHARED seen
    seen = 1
    '$INCLUDE:'includes_add.bi'
END SUB
'$INCLUDE:'lib/includes_subs.bm'
