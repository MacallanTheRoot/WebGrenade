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
x11.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
x11.XCloseDisplay.argtypes = [ctypes.c_void_p]

display = x11.XOpenDisplay(None)
if not display:
    sys.exit('Could not connect to the isolated X11 display')
try:
    for name in sys.argv[1:]:
        code = x11.XKeysymToKeycode(display, x11.XStringToKeysym(name.encode()))
        if not code:
            sys.exit(f'Unknown X11 keysym {name}')
        xtest.XTestFakeKeyEvent(display, code, True, 0)
        xtest.XTestFakeKeyEvent(display, code, False, 0)
    x11.XSync(display, False)
finally:
    x11.XCloseDisplay(display)
