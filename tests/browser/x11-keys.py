#!/usr/bin/env python3
"""Deliver fixture keystrokes to the focused browser popup on an isolated X display."""
import ctypes
import os
import sys

if not os.environ.get('DISPLAY'):
    sys.exit('An isolated X11 display is required')

x11 = ctypes.CDLL('libX11.so.6')
xtest = ctypes.CDLL('libXtst.so.6')
x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XStringToKeysym.argtypes = [ctypes.c_char_p]
x11.XStringToKeysym.restype = ctypes.c_ulong
x11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
x11.XKeysymToKeycode.restype = ctypes.c_ubyte
xtest.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
xtest.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
xtest.XTestFakeButtonEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
x11.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
x11.XCloseDisplay.argtypes = [ctypes.c_void_p]

display = x11.XOpenDisplay(None)
if not display:
    sys.exit('Could not connect to the isolated X11 display')
try:
    keys = sys.argv[1:]
    if keys[:1] == ['--click']:
        x, y = map(int, keys[1:3])
        xtest.XTestFakeMotionEvent(display, -1, x, y, 0)
        xtest.XTestFakeButtonEvent(display, 1, True, 0)
        xtest.XTestFakeButtonEvent(display, 1, False, 0)
        keys = keys[3:]
    for chord in keys:
        codes = [x11.XKeysymToKeycode(display, x11.XStringToKeysym(name.encode())) for name in chord.split('+')]
        if not all(codes):
            sys.exit(f'Unknown X11 keysym {chord}')
        for code in codes:
            xtest.XTestFakeKeyEvent(display, code, True, 0)
        for code in reversed(codes):
            xtest.XTestFakeKeyEvent(display, code, False, 0)
    x11.XSync(display, False)
finally:
    x11.XCloseDisplay(display)
