$CONSOLE:ONLY
$DEBUG
DIM SHARED s AS STRING, n AS LONG
s = "b"
n = 1
n = 2
DoIt n
n = 3
n = 4
PRINT "end"; n; s
SYSTEM

SUB DoIt (x AS LONG)
    DIM lv AS LONG
    lv = x * 10
    lv = lv + 1
END SUB
