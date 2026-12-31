"""
mkexe.py -- build the window as one .exe that needs nothing installed.

    # Requires MSVC x64 and ACL_DIR pointing at the ACL v1.3.5 headers' checkout.
    pip install -r requirements-app.txt pyinstaller
    python devtools/mkexe.py 1.8.0
    python devtools/mkexe.py 1.8.0 --force        replace what is there
    python devtools/mkexe.py 1.8.0 --out=D:/tmp   build somewhere else
    python devtools/mkexe.py test --try --out=... with uncommitted changes

Writes into releases/:

    -v<version>.exe       the app
    -v<version>-app.zip   the app and its quick start guide

The .exe carries Python, numpy, the interface and everything under lib/. It is
unpacked to a temporary folder each time it starts and leaves nothing there.
What it cannot carry is an Oodle DLL (proprietary) and WebView2 (part of
Windows 11; the app says what to do where it is missing).

Not packed any further and not disguised in any way: compressed executables
are what virus scanners distrust most.

The finished .exe is started once with --check, away from Python, and has to
report that everything came along. One that does not is deleted.
"""
import importlib.metadata
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO, "devtools"))

import mkrelease                                                    # noqa: E402

TITLE = "FFVII Rebirth Mesh Patcher"
GUIDE = "docs/app.txt"
SOURCES = ["app.py", "gui", "lib", "config.py", "patch.py", "convert.py",
           "repoint.py", "devtools/mkexe.py", "devtools/player.cpp",
           "devtools/player.bat", "requirements-app.txt", GUIDE]

# Parts of the libraries that are never used here. Careful with numpy: it loads
# some of its own parts only when they are needed (np.unique wants numpy.ma).
LEFT_OUT = """
    PIL tkinter _tkinter unittest doctest pydoc lib2to3 setuptools pip
    pkg_resources sqlite3 curses numpy.f2py numpy.testing numpy.random numpy.fft
    numpy.polynomial numpy.distutils
    webview.platforms.android webview.platforms.cef webview.platforms.cocoa
    webview.platforms.gtk webview.platforms.qt webview.platforms.mshtml
""".split()
NOT_THESE = r"WebBrowserInterop|android|api-ms-win|ucrtbase"

LIBRARIES = ["pywebview", "pythonnet", "clr_loader", "cffi", "pycparser",
             "proxy_tools", "bottle", "typing_extensions", "numpy"]

WEBVIEW2 = """\
Copyright (C) Microsoft Corporation. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

   * Redistributions of source code must retain the above copyright notice,
this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above copyright notice,
this list of conditions and the following disclaimer in the documentation
and/or other materials provided with the distribution.
   * The name of Microsoft Corporation, or the names of its contributors may
not be used to endorse or promote products derived from this software without
specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
"""

SPEC = """
import re
a = Analysis([{app!r}], pathex={path!r}, datas={datas!r},
             hiddenimports={hidden!r}, excludes={left_out!r})
wanted = lambda item: not re.search({not_these!r}, item[0].replace("\\\\", "/"))
a.binaries, a.datas = list(filter(wanted, a.binaries)), list(filter(wanted, a.datas))
EXE(PYZ(a.pure), a.scripts, a.binaries, a.datas, name={name!r}, icon={icon!r},
    version={version!r}, console=False, upx=False)
"""

VERSION = """
VSVersionInfo(
  ffi=FixedFileInfo(filevers={numbers}, prodvers={numbers}),
  kids=[StringFileInfo([StringTable("040904B0", [
      StringStruct("FileDescription", {title!r}),
      StringStruct("ProductName", {title!r}),
      StringStruct("FileVersion", {version!r}),
      StringStruct("ProductVersion", {version!r}),
      StringStruct("LegalCopyright", {copyright!r}),
      StringStruct("OriginalFilename", {name!r})])]),
    VarFileInfo([VarStruct("Translation", [1033, 1200])])])
"""


def read(path):
    with open(path, encoding="utf-8", errors="replace") as f:
        return f.read().strip()


def write(path, text):
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    return path


def licences():
    """The licence of everything the .exe carries, in one text."""
    out = [(TITLE, read(os.path.join(REPO, "LICENSE"))),
           ("Python", read(os.path.join(sys.base_prefix, "LICENSE.txt"))),
           ("Microsoft Edge WebView2 SDK", WEBVIEW2)]
    for name in LIBRARIES:
        dist = importlib.metadata.distribution(name)
        texts = [read(dist.locate_file(f)) for f in dist.files or []
                 if re.search(r"dist-info/.*(LICEN[SC]E|COPYING)", str(f), re.I)]
        out.append((f"{name} {dist.version}", "\n\n".join(texts)
                    or str(dist.metadata.get("License"))))
    web = os.path.join(REPO, "gui", "web")
    for d, _subs, files in os.walk(web):
        for f in sorted(files):
            if "LICENSE" in f:
                name = (os.path.basename(d) if f == "LICENSE"
                        else f.replace("-LICENSE.txt", " (typeface)"))
                out.append((name, read(os.path.join(d, f))))
    return ("\n\n" + "=" * 72 + "\n").join(
        f"{name}\n\n{text}\n" for name, text in out)


def build(version, name, tmp):
    """Run PyInstaller. Returns the path of the .exe."""
    subprocess.run([os.path.join(REPO, "devtools", "player.bat")], cwd=tmp, check=True)
    notices = licences() + "\n\nAnimation Compression Library 1.3.5\n\n" + read(
        os.path.join(tmp, "acl-license.txt"))
    lib = os.path.join(REPO, "lib")
    modules = [f[4:-3].replace("/", ".") for f in mkrelease.lib_files()]
    gui = os.path.join(REPO, "gui")
    numbers = [int(n) for n in re.findall(r"\d+", version)][:3]
    numbers = tuple(numbers + [0] * (4 - len(numbers)))
    copyright = re.search(r"Copyright.*", read(os.path.join(REPO, "LICENSE")))[0]
    spec = write(os.path.join(tmp, "app.spec"), SPEC.format(
        app=os.path.join(REPO, "app.py"), path=[REPO, lib], name=name,
        hidden=modules + ["gui.desk", "gui.window"], left_out=LEFT_OUT,
        not_these=NOT_THESE, icon=os.path.join(gui, "app.ico"),
        version=write(os.path.join(tmp, "version-info.txt"), VERSION.format(
            numbers=numbers, title=TITLE, version=version, name=name,
            copyright=copyright)),
        datas=[(os.path.join(gui, "web"), "gui/web"),
                 (os.path.join(tmp, "player.exe"), "gui"),
               (os.path.join(gui, "app.ico"), "gui"),
               (write(os.path.join(tmp, "version.txt"), version), "gui"),
                 (write(os.path.join(tmp, "licenses.txt"), notices), "gui")]))
    subprocess.run([sys.executable, "-m", "PyInstaller", "--noconfirm",
                    "--log-level=WARN", "--distpath", os.path.join(tmp, "dist"),
                    "--workpath", os.path.join(tmp, "work"), spec], check=True)
    return os.path.join(tmp, "dist", name)


def check(exe, tmp):
    """What the finished .exe has to say about itself; "" means all is well."""
    said = os.path.join(tmp, "check.txt")
    env = {k: v for k, v in os.environ.items() if not k.startswith("PYTHON")}
    env["PATH"] = os.path.join(os.environ.get("SystemRoot", ""), "System32")
    env["MESH_PATCHER_DATA"] = os.path.join(tmp, "data")
    try:
        subprocess.run([exe, f"--check={said}"], env=env, timeout=120, cwd=tmp)
        text = read(said)
    except (OSError, subprocess.TimeoutExpired) as ex:
        return str(ex)
    return "" if text == "ok" else text or "it said nothing"


def main(argv):
    args = [a for a in argv if not a.startswith("-")]
    if len(args) != 1:
        print(__doc__.strip())
        return 2
    version = args[0].lstrip("vV")
    dirty = mkrelease.uncommitted(SOURCES)
    if dirty and "--try" not in argv:
        print("Not committed yet -- commit first, or add --try to build it "
              "all the same:")
        for d in dirty:
            print(f"  {d}")
        return 1
    out_dir = next((a.split("=", 1)[1] for a in argv
                    if a.startswith("--out=")), os.path.join(REPO, "releases"))
    os.makedirs(out_dir, exist_ok=True)
    stem = os.path.join(out_dir, f"{mkrelease.TOP}-v{version}")
    exe, archive = stem + ".exe", stem + "-app.zip"
    existing = [p for p in (exe, archive) if os.path.exists(p)]
    if existing and "--force" not in argv:
        for p in existing:
            print(f"Already there: {os.path.basename(p)}")
        print("Add --force to replace.")
        return 1

    tmp = tempfile.mkdtemp(prefix="mkexe-")
    try:
        built = build(version, TITLE + ".exe", tmp)
        problem = check(built, tmp)
        if problem:
            print(f"FAILED  it was built, but does not work:\n{problem}")
            return 1
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
            z.write(built, os.path.basename(built))
            z.write(os.path.join(REPO, GUIDE), "README.txt")
        shutil.move(built, exe)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    for p in (exe, archive):
        print(f"ok      {os.path.basename(p)}   "
              f"({os.path.getsize(p) / (1 << 20):,.1f} MB)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
