$CONSOLE:ONLY
$DEBUG
TYPE Point
    x AS INTEGER
    y AS LONG
END TYPE
TYPE Player
    label AS STRING * 6
    title AS STRING
    at AS Point
    score(1 TO 3) AS INTEGER
    speed AS DOUBLE
END TYPE
DIM SHARED total AS LONG, names(1 TO 3) AS STRING
DIM hero AS Player, crowd(2) AS Player
DIM b AS _BYTE, ub AS _UNSIGNED _BYTE, i AS INTEGER, big AS _INTEGER64
DIM s AS SINGLE, d AS DOUBLE, f AS _FLOAT, bits AS _BIT * 5
DIM text AS STRING, fixed AS STRING * 5, count%, implied
REDIM grid(-1 TO 1, 5 TO 8) AS LONG
DIM flags(20) AS _UNSIGNED _BIT * 3
b = -5: ub = 250: i = -1234: big = 9007199254740993
s = 1.5: d = 0.1: f = 2.25: bits = -7
text = "say " + CHR$(34) + "hi" + CHR$(34) + CHR$(10) + "bye": fixed = "abc"
count% = 7: implied = 3.5
names(1) = "Ann": names(2) = "": names(3) = "Zed"
grid(-1, 5) = 11: grid(1, 5) = 12: grid(-1, 6) = 13: grid(1, 8) = 14
flags(0) = 5: flags(20) = 6
hero.label = "hero": hero.title = "Sir": hero.at.x = 3: hero.at.y = 70000
hero.score(1) = 10: hero.score(3) = 30: hero.speed = 2.5
crowd(2) = hero: crowd(2).title = "Lady": crowd(2).at.y = 80000
Change hero, grid(), 5
PRINT total; text; hero.title; hero.at.y; grid(1, 8); names(2); b; d; fixed; "|"; implied
later = 1
REDIM grid(1 TO 2, 1 TO 2) AS LONG
later = 2
SYSTEM

SUB Change (p AS Player, g() AS LONG, amount AS LONG)
    STATIC calls AS LONG
    DIM total2 AS LONG, inner(3) AS SINGLE
    calls = calls + 1
    inner(2) = 0.25
    total2 = amount * 2
    total = total2 + g(1, 8)
    p.at.x = 4
END SUB
