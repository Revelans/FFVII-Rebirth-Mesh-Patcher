"""
window.py -- the window itself, and what a web page cannot do on its own:
Windows' file dialogs, the full paths of dropped files, the title bar.

The pages come from server.py. WebView2 shows them, the browser engine that is
part of Windows 11 and arrives with Edge on Windows 10, and pywebview puts it
in a window.

One window is open at a time. Starting the app again, or dropping a mod on its
icon, hands over to the one that is there.

The window opens first and the tools are loaded behind it: both take about a
second, and this way somebody waiting for the app waits for one of them.
"""

import ctypes
import http.client
import json
import os
import threading
import time
import traceback
import urllib.parse
import webbrowser
import winreg

from gui import settings
from gui.server import Problem, Server

NIGHT, INK, EDGE = "#010e0b", "#edfaf2", "#0c3a2a"      # the page's own colours
ICON = os.path.join(os.path.dirname(os.path.abspath(__file__)), "app.ico")
RUNTIME = "https://developer.microsoft.com/microsoft-edge/webview2/consumer/"

FILTERS = dict(mod=("Mods", "*.zip;*.7z;*.rar;*.utoc;*.ucas;*.pak"),
               oodle=("Oodle library", "oo2core*.dll"))


# ---------------------------------------------------------------------------
# Before there is a window
# ---------------------------------------------------------------------------

def message(text, style=0x10):
    """A plain Windows message box, for when nothing else works."""
    return ctypes.windll.user32.MessageBoxW(None, text, settings.NAME, style)


def has_runtime():
    """Whether WebView2 is on this computer, asked the way Microsoft says."""
    from webview.util import interop_dll_path
    loader = os.path.join(interop_dll_path("win-x64"), "WebView2Loader.dll")
    version = ctypes.c_wchar_p()
    try:
        found = ctypes.WinDLL(loader).GetAvailableCoreWebView2BrowserVersionString
        return found(None, ctypes.byref(version)) == 0 and bool(version.value)
    except (OSError, AttributeError):
        return True                     # cannot tell, so let it try


def hand_over(paths):
    """Give these to a window that is open already. False if there is none."""
    there = settings.read_json("running.json", {})
    try:
        at = urllib.parse.urlsplit(there["url"])
        # Only the program in front may bring another one there: this one,
        # which was just started.
        ctypes.windll.user32.AllowSetForegroundWindow(int(there["pid"]))
        # Not urllib: that would go through a proxy if the system has one.
        line = http.client.HTTPConnection("127.0.0.1", at.port, timeout=5)
        line.request("POST", at.path + "api/show",
                     json.dumps(dict(key=there["key"], paths=paths)),
                     {"Content-Type": "application/json"})
        return json.loads(line.getresponse().read()).get("here") is True
    except (OSError, KeyError, ValueError, AttributeError,
            http.client.HTTPException):
        return False


# ---------------------------------------------------------------------------
# The window
# ---------------------------------------------------------------------------

def _colour(text):
    """#rrggbb the way Windows wants it: 0x00bbggrr."""
    return int(text[5:7] + text[3:5] + text[1:3], 16)


def _text_size():
    """Windows' setting for larger text, which the page follows: 1.5 for 150%."""
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER,
                            r"Software\Microsoft\Accessibility") as key:
            return winreg.QueryValueEx(key, "TextScaleFactor")[0] / 100
    except OSError:
        return 1


def paint(form):
    """A title bar in the page's colours. Windows 10 only knows the first of
    these, and shows a dark grey one."""
    for what, value in ((20, 1), (34, _colour(EDGE)), (35, _colour(NIGHT)),
                        (36, _colour(INK))):
        ctypes.windll.dwmapi.DwmSetWindowAttribute(
            ctypes.c_void_p(form.Handle.ToInt64()), what,
            ctypes.byref(ctypes.c_int(value)), 4)


class Window:
    def __init__(self, paths):
        self.paths = paths              # to open once the page is there
        self.options = settings.Settings()
        self.server = Server().start()
        self.desk = None                # set by Desk itself
        self.form = None
        self.leaving = False
        self.looked = threading.Event()     # what is installed is known

    def load(self):
        """Everything behind the window."""
        try:
            from gui import desk
            desk.Desk(self.server, self.options, self)
            settings.write_json("running.json", dict(
                url=self.server.url, key=self.desk.key, pid=os.getpid()))
            self.desk.library.refresh()
            self.looked.set()
        except Exception:
            crashed()
            self.leaving = True
            self.on_screen(self.form.Close)

    def run(self):
        import webview
        from webview.platforms import winforms
        self.winforms, self.forms = winforms, winforms.WinForms
        winforms.BrowserView.BrowserForm.update_title_bar_theme = paint
        window = webview.create_window(settings.NAME, self.server.url,
                                       background_color=NIGHT)
        window.events.before_show += lambda: self.arrange(window.native)
        window.events.closing += self.closing
        webview.start(private_mode=False, icon=ICON, storage_path=os.path.join(
            settings.data_dir(), "window"))

    def arrange(self, form):
        """The form exists and is about to be shown."""
        self.form = form
        self.place()
        form.webview.CoreWebView2InitializationCompleted += self.ready
        threading.Thread(target=self.load, daemon=True).start()

    def place(self):
        """Where it was last time, if that is still on a screen; or else in the
        middle, as large as looks good."""
        from System.Drawing import Point, Rectangle, Size
        form, full_size = self.form, self.forms.FormWindowState.Maximized
        area = self.forms.Screen.PrimaryScreen.WorkingArea
        scale = _text_size() * ctypes.windll.user32.GetDpiForWindow(
            ctypes.c_void_p(form.Handle.ToInt64())) / 96
        form.MinimumSize = Size(int(min(area.Width * .8, 1000 * scale)),
                                int(min(area.Height * .8, 640 * scale)))
        form.StartPosition = self.forms.FormStartPosition.Manual
        kept = self.options["window"]
        if len(kept) == 5 and all(isinstance(n, int) for n in kept):
            x, y, w, h, full = kept
            grip = Point(x + w // 2, y + 12)            # the title bar
            if any(s.WorkingArea.Contains(grip)
                   for s in self.forms.Screen.AllScreens):
                form.Bounds = Rectangle(x, y, w, h)
                if full:
                    form.WindowState = full_size
                return
        w = int(min(area.Width * .90, 1480 * scale))
        h = int(min(area.Height * .92, 920 * scale))
        form.Bounds = Rectangle(area.X + (area.Width - w) // 2,
                                area.Y + (area.Height - h) // 2, w, h)
        if h < 780 * scale:             # a small screen: every bit helps
            form.WindowState = full_size

    def ready(self, _sender, args):
        """The browser engine is up, or never will be."""
        if not args.IsSuccess:
            message("The window could not be opened: "
                    f"{args.InitializationException.Message}")
            self.form.Close()
            return
        core = self.form.webview.CoreWebView2
        core.Settings.IsZoomControlEnabled = False
        core.Settings.IsPinchZoomEnabled = False
        core.WebMessageReceived += self.heard
        core.ProcessFailed += self.failed

    def failed(self, _sender, args):
        """The page's own process died: a graphics driver giving up, mostly.
        If it is the whole browser engine, there is no window left to use."""
        kind = str(args.ProcessFailedKind)
        if kind == "RenderProcessExited":
            self.form.webview.CoreWebView2.Reload()
        elif kind == "BrowserProcessExited":
            message("The part of Windows that shows this window, WebView2, has "
                    "stopped working. Your mods are fine. Please start the app "
                    "again.")
            self.close()                # once any mod being written is done

    def heard(self, _sender, args):
        """Files were dropped. The page sends them on, because only here can be
        seen where they are."""
        if args.WebMessageAsJson != '"FilesDropped"':
            return
        paths = [str(f.Path) for f in args.AdditionalObjects
                 if hasattr(f, "Path")]
        threading.Thread(target=self.open, args=(paths,), daemon=True).start()

    # -- what the rest of the app asks for ------------------------------------

    def on_screen(self, fn):
        """Run fn where windows may be touched, and wait for it."""
        from System import Func, Type
        self.form.Invoke(Func[Type](fn))

    def open(self, paths):
        """Show these mods, or say why not."""
        self.looked.wait(60)            # an installed one is only pointed out
        try:
            self.desk.open(paths)
        except Problem as ex:
            self.desk.send("trouble", text=str(ex))

    def awake(self):
        """The page is up. Open what the app was started with."""
        paths, self.paths = self.paths, []
        if paths:
            self.open(paths)

    def front(self):
        def show():
            hwnd = ctypes.c_void_p(self.form.Handle.ToInt64())
            if self.form.WindowState == self.forms.FormWindowState.Minimized:
                ctypes.windll.user32.ShowWindow(hwnd, 9)        # as it was
            self.form.Activate()
            ctypes.windll.user32.SetForegroundWindow(hwnd)

        self.on_screen(show)

    def ask(self, title, files=False, kind=""):
        """Windows' own dialog. Returns the paths that were picked."""
        got = []

        def show():
            if not files:
                got.extend(self.winforms.OpenFolderDialog.show(
                    self.form, None, kind in ("mod_folder", "library"), title) or [])
                return
            box = self.forms.OpenFileDialog()
            box.Title = title
            box.Multiselect = kind == "mod"
            name, pattern = FILTERS[kind]
            box.Filter = f"{name}|{pattern}|All files|*.*"
            if box.ShowDialog(self.form) == self.forms.DialogResult.OK:
                got.extend(box.FileNames)

        self.on_screen(show)
        return [str(p) for p in got]

    # -- closing ---------------------------------------------------------------

    def closing(self):
        """Whether the window may close. Not in the middle of writing a mod:
        the page asks first."""
        if self.desk and self.desk.jobs.public() and not self.leaving:
            self.desk.send("closing")
            return False
        self.remember()
        return True

    def close(self):
        """Close as soon as whatever is running has come to a stop."""
        def wait():
            job, till = self.desk.jobs.current, time.monotonic() + 20
            while job and job.state == "running" and (
                    not job.harmless or time.monotonic() < till):
                time.sleep(.05)
            self.leaving = True
            self.on_screen(self.form.Close)

        threading.Thread(target=wait, daemon=True).start()

    def remember(self):
        full = self.form.WindowState == self.forms.FormWindowState.Maximized
        b = (self.form.Bounds if self.form.WindowState
             == self.forms.FormWindowState.Normal else self.form.RestoreBounds)
        try:
            self.options.update(dict(
                window=[b.X, b.Y, b.Width, b.Height, int(full)]))
        except OSError:
            pass


def run(args):
    """Open the window and stay until it closes. Returns an exit code."""
    paths = [os.path.abspath(a) for a in args]
    if hand_over(paths):
        return 0
    try:
        # Sharp on every monitor, also when they are scaled differently.
        ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(
            settings.NAME.replace(" ", "."))
    except (OSError, AttributeError):
        pass                            # an older Windows 10
    if not has_runtime():
        if message("This app needs Microsoft Edge WebView2 to show its window, "
                   "and this computer does not have it yet.\n\nIt is free, "
                   "small and comes from Microsoft. Open the download page?\n\n"
                   "Install it, then start this app again.", 0x44) == 6:
            webbrowser.open(RUNTIME)
        return 1

    window = Window(paths)
    try:
        window.run()
    finally:
        try:
            os.remove(os.path.join(settings.data_dir(), "running.json"))
        except OSError:
            pass
        if window.desk:
            window.desk.shut()
    return 0


def crashed():
    """The app fell over before or while showing its window. Without a console
    nobody would ever know why."""
    text = traceback.format_exc()
    try:
        path = os.path.join(settings.data_dir(), "error.txt")
        with open(path, "w", encoding="utf-8") as f:
            f.write(f"{settings.NAME} {settings.version()}\n\n{text}")
    except OSError:
        path = ""
    last = text.strip().splitlines()[-1]
    message("The app could not start.\n\n" + last + (
        f"\n\nThe details are in\n{path}\nPlease send that file along when "
        "you report this." if path else ""))
