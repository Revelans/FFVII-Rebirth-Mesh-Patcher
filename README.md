# FFVII Rebirth Mesh Patcher

Repairs Final Fantasy VII Rebirth character mods broken by patch **V1.005**,
without downgrading the game.

V1.005 changed how character models (skeletal meshes) are stored, breaking any
mod built against the old layout. The symptom depends on the mod:

- **A Dresscode costume** — Dresscode loads, but hovering that costume crashes.
- **A standalone pak mod** that replaces a character directly — it may or may not
  crash, but its textures and shading come out wrong.

The patcher converts supported costume and weapon meshes to the format your
game expects. It checks mesh compatibility, so a mod can still need other
files or fixes even when its meshes are compatible.

**Dresscode itself now has an official V1.005 update** from its author, so this
tool no longer patches Dresscode — install that release directly if the menu
crashes. This patcher is for the costume and weapon mods that still need it.

---

## Quick start

**On Windows**, get the `.exe` or the ZIP ending in `-app.zip` from
[Releases](https://github.com/Revelans/FFVII-Rebirth-Mesh-Patcher/releases).
The ZIP contains the app and `README.txt`. Extract it, close the game and
open the EXE. If prompted for [Oodle](#setup), choose **Look for it on this computer**.

1. Choose **Patch · 1.005** or **Unpatch · 1.004** to match your game.
   Switching versions only rescans the list.
2. Installed mods appear automatically. Use **Find game folder** if necessary.
   For downloads, choose **Open mods** or drop the whole folder or archive
   on the window.
3. Select **Patch mods** or **Unpatch mods** and review the checked mods.
   **In place** backs up the originals. **Save copies** creates files you
   install yourself.
4. Confirm with the button showing the mod count. To undo an in-place change,
   select the same version and choose **Restore**.

See [The app](#the-app) for previews, variants and conversions. For the
command line, use the scripts ZIP or the repository. On [Linux](#linux),
start with the full repository if you need to build linoodle.

### With Python

1. **Install Python 3.9 or newer** from <https://www.python.org/downloads/>,
   ticking **"Add python.exe to PATH"** if the installer offers it. If
   `python` isn't recognised afterwards, try `py` instead — see
   [Troubleshooting](#troubleshooting).
2. **Extract this tool**, open a terminal in the folder containing `patch.py`
   and run `python -m pip install numpy`. On Windows, type `cmd` in File
   Explorer's address bar to open a terminal there.
3. **Close the game.** Use `patch.py` for 1.005. For 1.004, substitute
   [`unpatch.py`](#going-the-other-way-unpatchpy) in the commands below.

For installed mods, run `python patch.py --list` to check them, then
`python patch.py --all` to fix the affected mods in place with backups.
On Windows, drag a downloaded folder or ZIP onto `patch.py` to save copies
in `Patched Mods` beside the download.

The first run may ask you for an Oodle DLL — [Setup](#setup) explains where to
get one.

---

## Read this first

**This tool contains no mods.** It patches files you already have, and is not
affiliated with any mod or its author. Please raise problems with this tool on
its own issue tracker only — the mod authors did not write it and cannot help.

**Future game updates may change the mesh format.** Mods already built for
V1.005 need no patching for that version. Check compatibility again after a
game update. The tool reports unrecognised layouts as "could not be read".

---

## The app

For a simpler view, turn on **Settings → Interface → Classic mode**. The app
lists mods on the left and shows details and commands on the right. Use ↑ and ↓
to move through a list, ← and → to switch panes, or **Ctrl+F** to search.
Classic mode skips 3D previews and animations. Turn it off to return to the
stage with your effects settings intact.

To keep 3D previews with fewer effects, open **Settings → Stage**. Use
**Fewer effects** or turn off individual effects such as **Model shadows**
and **Ground shadow**. You can switch **Ring currents**, **Background currents**
and **Airborne particles** on or off independently.

| To do this | Use |
|---|---|
| Update older mods for 1.005 | **Patch · 1.005** → **Patch mods** |
| Convert newer mods for 1.004 | **Unpatch · 1.004** → **Unpatch mods** |
| Put back one or several originals | Select the target you used before, then **Restore** |
| Work on a single mod | Select its tile and use the buttons below the title |
| Check mesh compatibility, missing files or the source location | **Files & details** |
| Choose which model or file to preview | Open the selector above the title or use its arrows |
| Try a pose, animation or expression | Open **Pose studio** on the 3D stage |
| Replace another costume or weapon | **Change slot**, then choose one or more targets |
| Use a Dresscode mod without the menu | **Convert to pak** |
| Make a menu mod from paks | **Convert to Dresscode** |
| Hide or bring back a hat, coat or buckle | **Edit parts**, then **Save edited copy** |
| Check the latest output, warnings or errors | **Last result** → **View log** when available |

The app finds installed mods automatically. Use **Open mods → Add folders**
to remember one or more folders of uninstalled mods. The app scans at startup
and on **Rescan** (F5). Clear **Include subfolders** to scan only that folder.
Archives still open, and separately added subfolders use their own settings.
Choose **View mods** to browse
one folder. **Remove** stops scanning it and leaves its files on disk.
For a one-time import, drop files into the window or use **Open once**.

The library groups files by installation status. Click the path under a
mod's title to open its location in Explorer. **Install** copies the selected
pak set to `End\Content\Paks\~mods` or a single-container costume plugin to
`End\Mods`. **Patch & install** or **Unpatch & install** converts the staged
copy for the selected version. Install separate add-ons individually.
Conflicting files must be removed first. Manage the Dresscode framework
and custom multi-container plugins separately.

**Uninstall** moves the selected pak set or the whole plugin folder to
`End\Mesh Patcher\Removed`. Select it to reinstall, or reopen the saved
folder later. **Settings** links to the recovery folders.

**Edit parts → Adjust** lets you explore a part before saving. On an installed
mod, check **Update installed mod** to apply changes directly. The previous
version goes to `End\Mesh Patcher\Backups`. To restore it, uninstall the
edited version, open the backup folder and install the saved mod.

- Choose **Edited** to review just the parts you changed. Use **Undo**
  (Ctrl+Z) or **Redo** (Ctrl+Y) to step through edits before saving.
  **Show all** restores visibility and keeps your opacity settings.
- **Opacity** fades the whole part in 3D. Drag or type a percentage
  from 0 to 100. Each piece has its own slider
  relative to the whole part. Two 50% settings give 25% opacity.
  **Saves with outfit** means the editor writes a coverage texture into the mod.
  The 3D preview shows the requested percentage. The in-game result
  depends on the material. **Preview only** fades disappear on reload.
  Use the main mod without a competing transparency add-on. Check the
  preview for gaps where the artist left out covered geometry.
- The editor can update a mod's solid grayscale DXT1 **Coverage** texture.
  For Dresscode outfits using local Standard Wide or Fabric Wide Detail
  materials, it can also create a private mask and switch to the game's
  matching coverage material. This conversion is experimental.
  Materials supplied by another plugin remain preview only.
  Parts sharing a mask fade together. For individual pieces, the editor
  paints their UV triangles and stores the slider settings with the mask.
  Pieces using the same texture pixels can affect each other in game.
- In the 3D preview, choose **Edit parts → Pick** and click the model.
  The editor opens the matching part and jumps to the piece's page when
  available. Drag to rotate, scroll to zoom and press **Esc** to stop picking.
  To reach a covered piece, hide the outer layer first.
- **Find separate pieces** looks for disconnected geometry within a
  single section on models with one inline level of detail. Hover to
  highlight a piece or use **Solo** to isolate it within that part.
  Joined surfaces stay together. Classic mode also supports piece editing.
- **Save edited copy** keeps whole parts reversible. For individual pieces,
  it collapses their triangles in the copy. Keep the original to get them back.
- In **Edit parts** on an installed Dresscode set, **Overwrite** updates
  the edited variant and keeps a backup. Check the name before confirming.
  **Save copy** leaves the installed set alone.
- To keep both looks, choose **Add variant**, enter a unique
  name and save. The menu keeps the original and adds the edited outfit
  using its original preview image. If you saved a separate copy, install
  it in place of the previous plugin. To add another choice, edit
  the latest copy. The plugin needs one costume list. Outfits can point
  directly to a mesh or use a player Blueprint with one local mesh.
  When outfits share a mesh, select the menu entry to copy. The preview
  shows the mesh and may omit Blueprint effects such as hidden wings.
- **Manage variants → Edit parts** edits the selected outfit. Choose
  **Overwrite variant** to update the installed set and keep a backup.
  Clear **Update installed mod** to save a separate copy of the set.
- **Manage variants → Add variant** starts from the selected outfit, even
  when it is the only one. Give it a new name and optionally edit parts.
  The original stays in the menu.
- **Manage variants** also lets you rename outfits and mark several for
  deletion. Choose **Keep** to cancel a deletion before saving. The
  confirmation lists the outfits being removed. There is no menu undo
  after saving. One outfit must remain. Shared assets stay in the plugin.

**Transplant** (experimental) adds a part or an individual piece from
another costume to the selected 3D model. It needs a 1.005 target with
Pose Studio support and one inline level of detail on both meshes.

1. Open the receiving outfit, choose **Transplant**, filter by character
   and select a donor costume card. Click the donor model to select a
   whole part. **Single piece** selects just the disconnected piece under
   the cursor. **Group** combines pieces across materials on one model.
   **Isolate selection** frames the selection at a larger scale.
2. Choose **Try on** to add it as a new part. **Highlight** shows the
   borrowed pieces. To swap parts, expand **Replace an existing part** and
   choose **Pick part to replace** or **Replace group** on the receiving
   model. Whole sections are hidden. Partial cuts collapse the selected
   triangles in the new mesh. **Show original** compares the two.
3. **Follow body** transfers skin weights by bone name, falling back
   to matching ancestors. For a rigid accessory choose a joint, click
   **Place on model**, then click a surface. Fine-tune the position in
   centimetres, rotation in degrees and uniform scale as a percentage.
4. Check several poses. Body shapes, seams and material overrides can
   differ. Cloth simulation does not transfer. Choose **Review & save**
   to check the receiving costume and save destination. Save one transplant
   at a time and use the saved copy as the target to add another.

For installed Dresscode sets, close the game and select **Installed set**
to back up the set and add the variant directly to the game.
Dresscode copies include the new named variant. Standalone pak copies
keep their original slot. Install the copy in place of the original.
The editor copies supported donor-local materials and textures. Keep
any required shared material packs installed.

**Group selection** is shared by Transplant and the 3D parts editor.
Click to toggle pieces, or drag with **Box +** and **Box −** to add or
subtract visible pieces. Alt-drag rotates in box mode. The filter limits
model picks to one part. **Select from list** supports Shift-click ranges,
All, Invert and None within a part. **Undo pick** and **Redo pick** track
selection changes separately from edits. In Edit parts, Hide, Show, Solo
and Opacity apply to the selection as one edit. Existing material limits
on saving fades still apply. Picking works on connected pieces, so a box
touching part of a continuous surface selects that entire piece.

**Pose studio** appears on compatible Cloud, Barret, Tifa, Aerith, Red XIII
and Yuffie costumes. The choices depend on the model and your installed game.

- **Poses** lets you try stills. **Animations** plays loops at 0.25× to 2×
  speed. Use the sparkle button for a random choice in the current tab.
- **Attacks** plays character-specific strikes and special moves from your
  installed game. Full view leaves room for the swing. The preview shows
  the motion and weapon without enemies, projectiles or spell effects.
- **Drag the slider** to pause. Switch outfits to compare the same moment
  or click the pin to keep it under **Poses → My poses** for that character
  until you close the app. Select a pinned pose and click the pin again to
  remove it.
- **Face** appears when the model has compatible facial controls. Choose
  **Close-up** and try expressions while your pose or animation stays active.
  The curved arrow resets the body and face to **Relaxed** and **Neutral**.

**Battle**, **Attacks** and **Magic** previews show the
character's default weapon when available. The sword button toggles weapons
for all battle previews together. Outside combat, Tifa's gloves, Barret's
gun arm and Red XIII's collar each have a separate setting. These choices
last for the session.

The app reads weapons, expressions and animations from your game on demand.
Preview choices never change mod files. Expressions are held still. Cloth
and hair physics are not simulated.

**In place** updates the selected files and saves originals first. Close the
game before applying changes. Unpacked folders keep their own
`_patch_backups` or `_unpatch_backups`. Open the same folder again to restore
them. **Unpatch** converts meshes for 1.004 even if you have no backups.
**Restore** replaces files with saved originals, which may need patching again.

**Save copies** leaves the source untouched. Archives and protected folders
always use this mode. Check **New folder** before saving. Unchecked variants
in the same download keep their existing mesh layouts, so check each one
before installing it.
Conversions, slot changes and part edits by default create separate copies beside
the download or, for installed mods, in the output folder set in Settings.

For a mod with variants, open the **whole folder**. In **Convert to Dresscode**,
use **Outfits** to name each costume and choose whether to group them in one
mod. If the folder contains add-ons, **Variants** lets you combine paks, name
each combination and limit it to specific outfits. Leave the outfit selection
empty to apply it to all outfits. **Keep add-ons as files** leaves optional
paks separate. If a complete conversion record is available, **Restore original
menu** rebuilds that menu. Turn it off to edit the new listing.

- **Looking around:** drag up to look from below, drag sideways to turn,
  right-drag to pan and scroll to zoom. The arrow keys go
  through the list, `[` and `]` through the models of one mod, and `F5` looks
  for mods again.
- **Coming from the command line?** Settings → **Used an earlier version?** Point
  the app at that folder and it can undo what was fixed from there.
- **Installed mod backups** are in `backups\` for Patch and `unpatch_backups\`
  for Unpatch. The EXE normally uses `%LOCALAPPDATA%\FFVII Rebirth Mesh Patcher`,
  but reuses an existing backup folder beside the EXE. Running from source
  uses the project folder. Check **Settings → Files → Originals are kept in**
  for the active location.
- **Requirements** include Windows 10 or 11 and Microsoft WebView2. The app
  processes mods locally and can run offline. See [Running from source](#running-from-source)
  for the Python app and the optional animation helper.

---

## Setup

Check the detected game and Oodle paths in **Settings**. For the command
line, run this in the tool's folder.

```
python patch.py --list
```

Example output

```
  Game   (detected):  C:\Program Files (x86)\Steam\steamapps\common\FINAL FANTASY VII REBIRTH
  Oodle  (detected):  C:\Program Files (x86)\Steam\steamapps\common\SomeGame\oo2core_9_win64.dll
```

**Game folder.** The tool checks its parent folders and Steam libraries.
If detection fails, use **Find game folder** in the app. For the scripts,
create `config_local.py` beside `config.py` and set `GAME_DIR` to the folder
containing `End`. You can also specify the Oodle path here. Omit either
line to keep automatic detection for that setting.

```python
GAME_DIR = r"D:\Games\FINAL FANTASY VII REBIRTH"
OODLE_DLL = r"D:\Games\ELDEN RING\Game\oo2core_6_win64.dll"
```

**The Oodle library** decompresses mod files. Rebirth builds it into its
executable and it can't be bundled here, but it ships as a loose
`oo2core_*_win64.dll` with a number of games — you need **oo2core_6 or newer**.
The tool checks its own folder, Steam libraries and common locations for
Epic, GOG, Xbox and Unreal Engine installations.

The app suggests searching these games for `oo2core`.

- **Final Fantasy VII Remake**
- **DOOM Eternal**
- **Death Stranding Director's Cut**
- **ELDEN RING**
- **Indiana Jones and the Great Circle**

For Unreal Engine installations with an unversioned `oo2core.dll`, choose
the **`win-x64`** copy. Use a library from a trusted installation.

If the command line can't find Oodle, it prompts for a file.

```
  Drag the file onto this window and press Enter, or paste its path.
  >
```

Dragging the DLL onto the window pastes its path, and it is copied next to
`patch.py` so you are asked only once.

---

## Linux

Use the Python scripts on Linux. To load a Windows Oodle DLL you also need
[linoodle](https://github.com/McSimp/linoodle). Start from a checkout of
the full repository. The packaged scripts and `-github.zip` omit
`third_party/CMakeLists.txt`. Install CMake, g++ and Git, then run the
following from the repository root. CMake fetches linoodle on the first run.

```
cmake -S third_party -B third_party/build -DCMAKE_BUILD_TYPE=Release
cmake --build third_party/build --target linoodle
```

**Or skip the build.** Unreal Engine on Linux ships a native
`liboo2corelinux64.so.9`. Rename it to `oo2core_9_win64.dll`, put it next to
`patch.py`, and it loads directly -- no linoodle, no cmake. Credit to riffews
on Nexus Mods for the workaround.

For a non-Steam install, set `GAME_DIR` and `OODLE_DLL` as needed in
[`config_local.py`](#setup), using Linux paths.

---

## Command line

### Drag and drop

**On Windows, drag downloaded folders or archives onto `patch.py`.** Review
the list and confirm to write copies in `Patched Mods` beside each download.
Nested archives and multi-mod folders are supported. ZIP files normally
open directly. For `.7z` and `.rar` the tool tries `tar` and then 7-Zip.
If extraction fails, unpack the download first.

Naming is handled for you: the three mod files keep their exact names, and a
Dresscode mod's folder is renamed to match its `.uplugin` when a download
arrives mismatched (Dresscode ignores a mod whose folder doesn't match).

Drop folders from inside the game's own `End\Mods` or `~mods` and it recognises
your installed library: you get the normal in-place patch with backups, not a
copy.

### From the command line

For installed mods, use the name shown by `--list` in place of `ModName`.
Keep the quotes if the name contains spaces.

| Task | Command |
|---|---|
| Check installed mods | `python patch.py --list` |
| Fix all affected mods | `python patch.py --all` |
| Fix one mod | `python patch.py "ModName"` |

It scans two places: `End\Mods\` (mods installed through the FF7RML mod
loader, which is what Dresscode uses) and `End\Content\Paks\~mods\` (pak mods
the game loads directly). Mods in the first are named by their folder; mods in
the second by their `.utoc` filename, shown with a `(~mods)` tag.

Example output (abbreviated)

```
  Game   (detected):  C:\...\steamapps\common\FINAL FANTASY VII REBIRTH
  Oodle  (detected):  C:\...\steamapps\common\SomeGame\oo2core_9_win64.dll
  Mods   :            C:\...\FINAL FANTASY VII REBIRTH\End\Mods

  Dresscode  (the base mod, by YIISx)
    [ok]  installed -- not patched by this tool (it has its own official updates)

  Mods with character meshes
    [ok]  ExampleOutfit              patched         1 mesh  (Mods)
    [!!]  AnotherOutfit              needs patching  1 mesh  (~mods)

  No character meshes -- unaffected by V1.005
    [--]  SomeOtherMod  (Mods)

  1 mod needs patching:  AnotherOutfit
  Run:  python patch.py --all
```

| Mesh status | Meaning |
|---|---|
| `[ok]` | already compatible with the selected game version |
| `[!!]` | needs conversion to the selected version |
| `[--]` | no character meshes — unaffected by V1.005 |
| `[??]` | could not be read — run with `--debug` |

### Undo

For installed mods, `patch.py` saves originals under `backups/<ModName>/`
before an in-place change. Existing backups are kept. Restore uses those
saved files, so check the backup if you've since installed a newer mod.

| Task | Command |
|---|---|
| Restore one mod | `python patch.py --restore "ModName"` |
| Restore all backed-up mods | `python patch.py --restore --all` |

Only mod files are ever modified. Pak mods sit inside the game folder, under
`End\Content\Paks\~mods\`, but the game's own files in `Paks\` are never
touched.

### Mods that aren't installed

Use `--path` on an unpacked folder. This requires Oodle and works without
a game installation. Replace the example paths with your own.

| Task | Command |
|---|---|
| Check the folder | `python patch.py --path "D:\my mods"` |
| Save changed files separately | `python patch.py --path "D:\my mods" --all --out "D:\send"` |
| Patch in place | `python patch.py --path "D:\my mods" --all` |
| Restore from `_patch_backups\` inside that folder | `python patch.py --path "D:\my mods" --restore --all` |

`--out` needs `--all` or a mod name and writes only the changed mods' `.utoc`,
`.ucas` and `.pak` files into one directory. Use a separate empty folder.
Choosing the original directory counts as an in-place change. To preserve
the full folder layout, use drag and drop or **Save copies** in the app.

### Other options

```
--help         short command list
--debug        add per-mesh detail to --list
--pause        wait for a keypress before closing
--no-pause     never wait
```

### Going the other way (unpatch.py)

Still on game version 1.004, or rolled back to it? `unpatch.py` converts mods
**back** to the pre-V1.005 format. It is `patch.py` in reverse and works
exactly the same way — drag a mod folder or archive onto it and you get an
`Unpatched Mods` copy beside the original, or use the same flags:

| Task | Command |
|---|---|
| Check installed mods for 1.004 | `python unpatch.py --list` |
| Convert affected installed mods in place | `python unpatch.py --all` |
| Save 1.004 copies from a folder | `python unpatch.py --path "D:\mods" --all --out "D:\send"` |

Use `python unpatch.py --restore --all` to undo in-place changes to
installed mods. Each tool restores its own backups. `unpatch.py` uses
`unpatch_backups\` for installed mods and `_unpatch_backups\` for
in-place changes to other folders.

---

## Converting between formats (convert.py)

`convert.py` turns a costume mod from one format into the other, in either
direction: a **Dresscode** mod (picked in the Dresscode menu) into **loose
paks** (dropped in `~mods`, always worn), or the other way around.

Throughout this section, a **tile** means one entry in the Dresscode menu — the
thing you click to wear something.

Drop a mod folder or archive onto `convert.py`, or run:

```
python convert.py "D:\mods\Some Mod"
```

Converted mods go beside the source. **If asked to patch before converting,
pressing Enter accepts the default Yes.** This updates the source meshes
in place for 1.005 and saves originals in `_patch_backups\`. Choose **N**
to keep the source meshes unchanged. You can patch the converted copy
afterwards. `--yes` skips that optional patch and converts the meshes as-is.

### Dresscode → paks

Nothing to organize — point it at the mod folder (the one holding the
`.uplugin`) and every outfit becomes its own pak, menu variants become
`Optional` paks. Weapons-menu rows can also become paks. Keep
`dresscode.json` and any `dresscode.bin` with the output. The converter
can restore the original menu when the record is complete and still
matches the outfits and variants. Editing the listing or removing a required
file can cause it to build a new menu instead.

### Paks → Dresscode: how to organize the folder

Put ONE mod in one folder and drop that folder. First drop writes
`dresscode.json` (open it to set names, or don't); second drop builds.

**Set it up like this.** The converter accepts most shapes; this one is the
easiest to get right.

```
My Mod\
├── icon.png                    the mod's thumbnail           (optional)
├── Variants\                   every costume, one folder each
│   ├── Standard\
│   │   ├── Whatever_P.utoc     the costume's three files, loose in the
│   │   ├── Whatever_P.ucas       folder -- plus any pak it needs, like
│   │   ├── Whatever_P.pak        a separate textures one
│   │   └── preview.png         this tile's picture           (optional)
│   ├── No Jacket\
│   └── Short Hair\
└── Optional\                   only if the mod has add-ons
    ├── Red\                    ONE copy of each add-on, never one
    └── No Hat\                   copy per costume
```

That gives you a single Dresscode entry with a tile per costume. Use it even
for a one-costume mod — `Variants\Standard\` on its own is fine.

Habits that save trouble:

- **Name the folders the way you want the tiles named** — those names go
  straight into the menu. Keep them short; very long ones get shortened.
- **Unpack down to the three files** (`.utoc`, `.ucas`, `.pak`). Downloads
  often arrive wrapped in `~mods\` or `Content\Paks\WindowsNoEditor\`.
- **Nothing loose at the top** but `icon.png`, `dresscode.json` and
  `dresscode.bin`.
- **Try the download as-is first.** The converter searches subfolders and
  ignores common wrappers when naming tiles. If it can't tell which paks
  belong together, use the layout above.

**Whole costume, or a change to one?** A whole costume replaces the model — a
different body, a hairstyle, a part modelled away — and goes under
`Variants\`. A change only repaints or hides what is already there (a recolour,
a hidden buckle) and goes under `Optional\`. Get it wrong and the converter
says so.

| What you have | Where it goes | What you get |
| --- | --- | --- |
| every whole costume | `Variants\<name>\` | one tile each, all in one Dresscode mod |
| changes to a costume | `Optional\<name>\` | listed for you to combine — see below |
| a pak the costume NEEDS (its textures or materials, shipped separately) | beside that costume | merged in automatically |
| whole costumes you want as **separate mods** instead | any other subfolder | a Dresscode mod per costume |
| a weapon mod, with no costume in it | the weapon paks, loose in the folder | one WEAPONS-menu tile each |
| a recolour, with no model of its own | each colour in its own folder | a tile per colour, on the costume they were made for — needs the game installed |

### Making your own tiles

Option paks don't become tiles on their own, because **tiles don't stack in
game** — pick "Red" and then "No Hat" and you get a hatless outfit in the
normal colour, as the second tile replaces the first. So you say which
combinations you want. (Weapon paks are the exception: their tiles stand
alone, so those entries are written for you.)

Open `dresscode.json` and find `"variants"`. Replace just the list after
that key, keeping the rest of the file. Give each look one entry.

```json
[
  { "name": "No Hat", "parts": ["No_Hat_P"] },
  { "name": "Red",    "parts": ["Red_Recolor_P"] }
]
```

One entry = one tile. `"name"` is what the tile says in the menu,
`"parts"` are the option paks it applies (their file names). So to get a
red AND hatless tile, copy an entry and list both paks:

```json
[
  { "name": "No Hat",      "parts": ["No_Hat_P"] },
  { "name": "Red",         "parts": ["Red_Recolor_P"] },
  { "name": "Red, no hat", "parts": ["Red_Recolor_P", "No_Hat_P"] }
]
```

Save, drop the folder on `convert.py` again, done — "Red, no hat" is now
its own tile. Some notes:

- Combine as many parts in one entry as you like. If two change the same
  thing, the one listed later wins.
- The menu shows exactly this list — rename tiles, or delete ones you never use.
- `"description"` on an entry adds a second line under that tile, the same as
  an outfit's. Left out, the tile shows its name alone.
- An entry goes on every outfit. Add `"outfit": "Standard"` (or a list of
  names) to limit it to some. Costume add-ons only; it does nothing on a weapon.
- Made a mess? Delete `dresscode.json` and drop the folder again — unless it
  has a `"restore"` section, which is the mod's way back to its original form
  (`dresscode.bin` holds the rest of it).

### Details

Everything below is reference — you don't need any of it for an ordinary mod.

- **Add-ons apply to every costume**, so three costumes and two add-ons give
  three tiles plus their combinations, in one Dresscode entry. To put one on
  only some costumes, add `"outfit"` to its entry:

  ```json
  [
    { "name": "Red",       "parts": ["Red_Recolor_P"] },
    { "name": "No hat",    "parts": ["No_Hat_P"], "outfit": "Standard" },
    { "name": "No jacket", "parts": ["No_Jacket_P"],
      "outfit": ["Standard", "Short Hair"] }
  ]
  ```

  Name an outfit as it appears in the `"outfits"` list — its `name` or its
  folder. A name matching nothing stops the conversion and lists the real ones.
- **Don't want to compose tiles at all?** Set `"stackable": true` and the parts
  stay drop-in files: you get a "Put in ~mods" folder that works as always,
  with only the costume in the menu.
- **Weapon paks become weapon tiles, and the WEAPONS menu is its own.** A
  weapon tile belongs to a character, not a costume, so it stays on whatever
  they are wearing. A weapon mod needs no costume: drop the paks on their own,
  `"outfits"` stays empty, and the menu is written for you — one tile per
  weapon even when a single pak covers a character's whole set, and paks that
  draw on each other written into one entry, so a weapon split across two paks
  comes out whole.
- **Only weapons the game equips get a tile.** The data also holds cutscene
  variants and the first game's weapons; a tile each would bury the real one.
- **A weapon that ships its own model** converts with nothing installed. One
  that only recolours the stock model borrows it from the game, so that pak
  needs the game and is otherwise skipped with a note — it keeps working from
  `~mods`. Coming back, a tile this tool made returns to an override pak by
  itself; a weapon mod someone else wrote for Dresscode needs the game (or
  Dresscode) installed to find which weapon it stands in for, and one whose
  files carry no id is skipped rather than guessed at.
- **A separate textures pak is detected, not configured.** If the costume needs
  it, it is merged in; one sitting in a costume's folder belongs to that
  costume alone, so mods shipping several versions keep their own.
- **Retouched game textures** — many older mods repaint the game's own textures
  (skin shading, say) instead of shipping their own. Those ride with the
  costume, so they apply while it is worn and nowhere else. A part overriding
  something the outfit never uses has no Dresscode form, and the output says so.
- **Another Dresscode mod this one depends on**: put its folder in the same
  parent folder as the one you drop, or have it installed in `End\Mods`.
  Without it the conversion still works, minus whatever that mod provides —
  same as in game.
- **Pictures**: one next to `dresscode.json` is the mod's thumbnail; one inside
  an outfit's folder is that outfit's preview. Name them `icon.png` /
  `preview.png` if a folder holds several. An **add-on pak** — a costume
  toggle or a weapon tile — takes a `.png` named after the pak, beside the
  pak (`Recolor_P.utoc` → `Recolor_P.png`); paks share a folder, so the name
  is what says which is which. Without one a weapon tile shows the game's
  picture of the weapon it replaces, and a toggle shows the plain
  placeholder.
- **What gets refused**: several different costume paks loose in the top folder
  with nothing saying which is which — give each its own subfolder, or one
  shared `Main\`. Also a folder with no costume pak in it, unless what's in
  there is weapon paks or recolours.

---

## Aiming a pak at another costume or weapon (repoint.py)

A `~mods` pak replaces one particular costume — whichever one the author built
it on. `repoint.py` moves it to a different one.

Drag a pak mod's folder onto `repoint.py`, or run:

```
python repoint.py "D:\mods\Some Pak Mod"
```

It says what each pak replaces now, lists that character's other costumes (or
weapons), and asks which you want instead. Answer with numbers — `3`, `2,5,7`,
`2-5`, or `all`. Repointed copies go into a `(Repointed)` folder beside the original, which is never touched.

- **Paks only.** A Dresscode mod already lets you pick in its menu. Run
  `convert.py` on one first if you want it as paks.
- **Same character only.** Another character's costume is built on another
  skeleton, so it isn't offered.
- **Picking several gives you one pak, not several.** The mesh is copied onto
  each costume and everything else stays in one place, so three costumes cost
  barely more than one.
- **Drop the whole mod folder**, not one pak at a time. A mod's optional
  extras override files inside the costume's folder; move the main pak alone
  and they are left aiming at files nothing uses. Dropping the folder moves
  them together.
- **It tells you what won't carry over.** A mod may replace one of the game's
  own files — a skin texture, say — that only exists on its original costume;
  that replacement stops applying. The outfit still works, and the tool lists
  what dropped out. This is the one part that needs the game installed.
- **No game install needed** otherwise. The list of costumes and weapons is
  the same on every copy of the game, so it ships with the tool — you only
  need the Oodle DLL, same as `patch.py --path`.

---

## Leaving parts out (devtools\parts.py)

A workbench tool, separate from patching. Drag a pak mod — folder, `.utoc`
or `.zip` — onto `devtools\parts.py` and it takes the model apart into the pieces it is
actually made of:

```
   #  part                        triangles   material
   1  <part name>                    28,128   <material>
   2  <part name>                    19,814   <material>
   ...
  12  <part name>                     3,568   <shared material>
  13  <part name>                     5,820   <shared material>
  (<shared material> is shared by parts 7, 10, 11, 12, 13)
```

The names are the mod author's own, and usually say what each piece is. Answer
with the parts to leave out — `12 13`, part of a name, or a range like `5-7` —
and it writes a fresh copy of the mod with those switched off, into `parts out\`
in the patcher folder. Your original is never touched.

| Task | Command |
|---|---|
| Choose parts interactively | `python devtools\parts.py "D:\mods\MyMod"` |
| List parts | `python devtools\parts.py "D:\mods\MyMod" --list` |
| Hide parts 12 and 13 | `python devtools\parts.py "D:\mods\MyMod" --omit 12,13` |
| Show all parts in a new copy | `python devtools\parts.py "D:\mods\MyMod" --omit none` |

Worth knowing:

- **Nothing is deleted.** Each part is switched off with the flag the engine
  itself uses for "do not draw this section", so the geometry stays in the file
  and turning a part back on is the same edit in reverse.
- **Your answer is the whole list, not an addition.** Run it again with a
  different answer and that becomes the omitted set, so there is no way to paint
  yourself into a corner.
- Several parts often **share one material** — the line under the table says
  which. That is why hiding by material takes five things off at once and this
  takes exactly one.
- If the mod still needs the V1.005 fix, it says so; run `patch.py` on
  the result as well, in either order.
- Use `--out "D:\edited"` to change the output folder. Keep copies outside
  `~mods` until you're ready to install them. The game loads its subfolders
  too.

## Troubleshooting

**`'python' is not recognized`**
Either Python isn't on your PATH, or you installed it with the **Python install
manager** — which sets up `py` rather than `python`. Try **`py patch.py --list`**
first: if that works, use `py` in place of `python` everywhere here. Otherwise
reinstall Python and tick the PATH box ("Add python.exe to PATH" on recent
installers).

**`Could not find an Oodle library`**
Search your game folders for `oo2core_*_win64.dll` — or, inside an Unreal Engine
install, the unversioned `oo2core.dll` (take the one under a `win-x64` folder,
never `win-x86`) — and copy it next to `patch.py`. See the Setup section for
games known to ship one.

**`No character meshes -- unaffected by V1.005`**
That mod has no character model, so V1.005 didn't break it. Nothing to do.

**A mod reports levels of detail stored in a way this tool cannot convert**
Models with several levels of detail convert like any other. This one keeps them
in a layout no mod tested so far has used — please report the mod name.

**Patched, but the model still looks wrong (grey checkerboard skin)**
Most likely not the mesh. Many costume mods keep their skin textures in a
separate companion mod; without it the costume loads but renders grey/checkered,
and no mesh fix can correct that. `--list` flags known cases under **Missing
required files** — otherwise check the mod page's Requirements section.

**Windows or a scanner flags the EXE**
The EXE is unsigned. If you are unsure about a download, leave it closed.
You can [run the app from source](#running-from-source).

**The game still crashes**
If the Dresscode menu itself crashes, check your Dresscode version first.
For an in-place change, use **Restore** on the affected mod. On the command
line, run `python patch.py --restore ModName` or use `unpatch.py` if that
was the script you ran. For a copy you installed manually, remove the copy
and put the original back. Include your game version and the output of
`python patch.py --list --debug` or its `unpatch.py` equivalent in your report.

---

## Running from source

To run the Windows app from a folder containing `app.py`, open PowerShell
there and run the following commands.

```powershell
python -m pip install -r requirements-app.txt
python app.py
```

### Enable poses and animations

The released EXE includes the playback helper. To build it yourself, use a
full Git checkout. The `-github.zip` snapshot includes the Python app but
omits the build tools. You'll need the MSVC x64 C++ build tools and
[Animation Compression Library 1.3.5](https://github.com/nfrechette/acl/tree/v1.3.5).
From the repository root, set `ACL_DIR` to your ACL folder (the one containing
`includes\acl`) and build the helper. Restart the app afterwards.

```powershell
$env:ACL_DIR = "D:\src\acl-1.3.5"
New-Item -ItemType Directory -Force third_party/build
Push-Location third_party/build
& ../../devtools/player.bat
Pop-Location
```

### Build the Windows EXE

Use the same prerequisites and `ACL_DIR` setting. The build script compiles
the helper automatically, runs the EXE's self-check and writes the EXE and
`-app.zip` to `releases\`. The version argument labels the patcher build.

```powershell
python -m pip install -r requirements-app.txt pyinstaller
python devtools\mkexe.py 1.8.0-test --try
```

`--try` allows uncommitted changes. Add `--force` to replace an existing
build of the same version.

---

## What it actually changes

Three things, all inside the mod's own files:

1. Converts the per-vertex tangent frame to the new 4-byte encoding (from
   either the 8-byte standard or the 16-byte high-precision form). **This is
   the one that crashes**: the old sizes desync the loader partway through
   the mesh.
2. Converts full-precision texture coordinates to half floats when converting
   legacy tangents. A mesh with 4-byte tangents keeps its original UV precision.
3. Removes `FDuplicatedVerticesBuffer` from every render section, which the
   game's own V1.005 meshes no longer carry. On its own this is **not** a
   defect — the engine reads a per-section flag and handles both forms — so
   a mod that only differs here is left alone rather than rewritten.

`unpatch.py` produces 1.004-compatible data. It recreates missing
duplicated-vertex arrays in their empty form, expands 4-byte tangents to
the 8-byte standard and leaves half-float UVs as they are. Repacking
tangents and reducing UV precision can lose information. Use **Restore**
or `--restore` when you need the original bytes.

---

## Licence

The patcher uses the [MIT licence](LICENSE). Keep the copyright and
permission notices with copies or substantial portions of the software.
The packaged app lists third-party licences under **Settings → Licences**.

The licence covers this tool only. It does not cover any mod you use it on, and
no mod content is included or redistributed here.
