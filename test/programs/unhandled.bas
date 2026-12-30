$CONSOLE:ONLY
$DEBUG
DIM SHARED n AS LONG
DIM SHARED a(3) AS LONG
n = 1
a(2) = 42
n = 5
Bad n
n = Fine&(1) + ASC("")
n = 9
PRINT "end"; n
SYSTEM

SUB Bad (x AS LONG)
    DIM lv AS LONG
    lv = x * 10
    ERROR 5
    lv = lv + 1
END SUB

FUNCTION Fine& (x AS LONG)
    Fine& = x
END FUNCTION
