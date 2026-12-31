"""
app.py -- the window. Everything the command line does, with pictures.

    python app.py             open it
    python app.py --serve     only the part behind the window; prints an address
                              to open in a browser, for working on the interface

Most people never see this file: devtools/mkexe.py turns it into a single .exe
that needs nothing installed. From source it needs what requirements-app.txt
lists.
"""

import os
import sys
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "lib")]

# Numpy's matrix library sets aside 16MB for every thread the processor has,
# and nothing here multiplies anything large enough to use them.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")


def check(path):
    """For devtools/mkexe.py: start everything but the window itself, and write
    down whether it was all there."""
    said = "ok"
    try:
        import http.client
        import webview.platforms.winforms
        from gui import desk, server, settings, window
        here = desk.Desk(server.Server().start())
        for page in ("", "js/main.js", "api/state", "api/mods"):
            line = http.client.HTTPConnection("127.0.0.1",
                                              here.server.server_port)
            line.request("GET", f"/{here.server.secret}/{page}")
            answer = line.getresponse()
            assert answer.status == 200 and answer.read(), page
        for name in (window.ICON, settings.LICENCES, desk.playback.PLAYER):
            assert os.path.isfile(name), name
        assert window.has_runtime(), "WebView2 is missing on this computer"
    except BaseException:
        said = traceback.format_exc()
    with open(path, "w", encoding="utf-8") as f:
        f.write(said)
    return int(said != "ok")


def main(argv):
    # Take turns often: the window asks for things in small pieces, and would
    # wait its turn for each of them while mods are being read or written.
    sys.setswitchinterval(.002)
    from gui import jobs
    jobs.give_voice()
    if argv and argv[0].startswith("--check="):
        return check(argv[0][8:])
    if "--serve" in argv:
        from gui import desk, server
        port = next((int(a) for a in argv if a.isdigit()), 0)
        d = desk.Desk(server.Server(port))
        d.library.refresh()
        print(d.server.url, flush=True)
        try:
            d.server.serve_forever()
        except KeyboardInterrupt:
            pass
        d.shut()
        return 0
    from gui import window
    try:
        return window.run([a for a in argv if not a.startswith("--")])
    except Exception:
        window.crashed()
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
