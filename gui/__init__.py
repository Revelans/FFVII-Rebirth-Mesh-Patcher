"""
gui -- the windowed app: the same tools, without the command line.

    app.py            opens the window (or, with --serve, just the pages)
    gui/window.py     the window itself: dialogs, dropped files, title bar
    gui/server.py     a private web server the window looks at
    gui/desk.py       what the page can ask for, one method each
    gui/library.py    what is installed or dropped, and what is known about it
    gui/workshop.py   everything that can be done to a mod
    gui/jobs.py       runs one piece of work at a time and reports progress
    gui/preview.py    a mod's model and textures, ready for the graphics card
    gui/pose.py       stands a model in a relaxed pose
    gui/pictures.py   the artwork authors ship, and rendered portraits
    gui/settings.py   where the app keeps its things, and what it was told
    gui/web/          the interface

Nothing here changes a mod by itself. Every write goes through the same
functions patch.py, convert.py and repoint.py call, so a mod fixed in the
window is byte for byte the mod the command line would have made.
"""
