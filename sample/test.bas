'$Debug
Randomize Timer

Dim a As Long, c As String
a = Rnd * 10
Print a
c = "Hello"
Print c
a = 2 / 0

doIt 5

Sub doIt (x As Long)
    Print x
End Sub