$CONSOLE:ONLY
$DEBUG
TYPE Item
    label AS STRING * 4
    title AS STRING
    size AS SINGLE
END TYPE
DIM SHARED total AS LONG
DIM text AS STRING, d AS DOUBLE, s AS SINGLE, big AS _INTEGER64, f AS _FLOAT, near AS _FLOAT, other AS LONG
DIM bag(-1 TO 2) AS Item, flags(9) AS _BIT * 3, floats(3) AS _FLOAT
REDIM grid(3) AS LONG
text = "it's " + CHR$(34) + "quoted" + CHR$(34): d = 0.1: s = 0.1: big = 9007199254740993: f = 0.1: grid(0) = 5
other = 1
other = 2
text = text + CHR$(10)
d = d + 1E-17
d = d + 0.2
s = 1 / 3
big = big + 1
f = f / 3
near = 7
bag(-1).size = 2.5
bag(0).title = "new"
bag(0).label = "ab"
flags(8) = 1
flags(9) = -2
floats(2) = 1.5
floats(1) = 2.5
total = 1: other = 3
grid(0) = 6
ERASE grid
other = 4
REDIM grid(3) AS LONG
other = 5
grid(0) = 7
Count 2
Count 1
other = Twice(other)
text = STRING$(40000, "x")
MID$(text, 40000) = "y"
other = 6
SYSTEM

SUB Count (n AS LONG)
    DIM steps AS LONG
    steps = n * 10
    IF n > 1 THEN Count n - 1
    Bump steps
    total = total + 1
END SUB

SUB Bump (value AS LONG)
    value = value + 1
END SUB

FUNCTION Twice& (value AS LONG)
    Twice& = value * 2
END FUNCTION
