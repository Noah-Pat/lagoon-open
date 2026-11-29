# Lagoon Open

Motion-controlled arcade tennis on a floating lagoon pier, rendered with [three.js](https://threejs.org/) in a single HTML file.

- Three CPU rivals (Sunny, Reef, Mako), each with its own lighting: resort noon, golden hour and twilight
- Timing-based shots: swing early for cross-court, late for down the line; hit the toss peak for a 130 MPH Rocket Serve
- Target Rings training mode (60 seconds, combo multiplier)
- **LAN multiplayer**: play a friend on the same network
- Wii Remote support through WebHID (Chrome / Edge on desktop), plus mouse, touch and keyboard
- PBR materials, soft shadows, sky-based lighting, reflective water, ambient occlusion and bloom, with Ultra / Balanced / Fast quality levels

## Play

Open `lagoon-open-3d.html` in a modern browser (Chrome, Edge, Firefox or Safari). Nothing to install.
The page loads three.js from the jsDelivr CDN, so it needs an internet connection when it opens.

`lagoon-open.html` is the earlier version with a hand-written WebGL2 renderer.

## Controls

| Input | Action |
| --- | --- |
| Mouse / touch | Flick across the screen to swing (up = topspin, down = slice), or click and hold to charge; right-click for slice |
| Keyboard | **Space** drive · **X / Shift** slice · **C** lob · **WASD / arrows** move around the court · **Esc** menu |
| Wii Remote | Swing for drive/topspin · hold **B** for slice · **A** toss / arm a lob · **D-pad** move |

## LAN multiplayer

One computer hosts a small relay server; the other player joins with the host's local address.

1. **Host** – keep `lagoon-server.py` next to `lagoon-open-3d.html` and start the server:
   - **macOS / Linux:** `python3 lagoon-server.py` in Terminal (or double-click `Start-Lagoon-Server.command` after running `chmod +x Start-Lagoon-Server.command` once)
   - **Windows:** double-click `Start-Lagoon-Server.bat` (uses Python if installed, otherwise the built-in PowerShell server `lagoon-server.ps1`)
2. Allow incoming connections if your firewall asks.
3. Open the game, choose **LAN Match**, press **Host Game**. The lobby shows the address to share (e.g. `192.168.1.23`).
4. **Guest** – open `lagoon-open-3d.html`, choose **LAN Match**, enter the host's address and press **Join Game**.
   Or skip the file entirely and browse to `http://<host-address>:8765`.
5. The host presses **Start Match**.

The server uses port 8765 (`python3 lagoon-server.py 9000` picks another port). The Python server needs only the Python 3 standard library.

## 3D models (Blender) — test version

`lagoon-open-3d-models.html` is a test version of the game with new palms, sailboats, lighthouse, umbrellas, rackets, heads, hands, sneakers and crowd made in [Blender](https://www.blender.org/) by `models/build_models.py`. `lagoon-open-3d.html` stays unchanged, so you can compare the two side by side. The crowd also gets faces, legs, four hairstyles and sun hats, and spectators turn their heads to follow the ball. The models are embedded in the test page, so it is still a single file and Blender is only needed to change them. If the embedded models can't load, it falls back to the original built-in shapes.

- **Play it:** open `lagoon-open-3d-models.html`, or with the LAN server running browse to `http://<host-address>:8765/models`. LAN matches work between the two versions.

### Court environments (test version)

Pick a court under **Court** on the main menu, or switch it from **Settings** in the pause menu. The choice is remembered.

| Court | What's there |
| --- | --- |
| **Lagoon Pier** | The original floating pier with palms, islands, sailboats and the lighthouse |
| **Classic Lawn** | Striped grass court with worn baselines and ivy walls inside a packed two-tier stadium under an open truss roof: umpire, line judges and ball kids, a players' box, a live scoreboard, a serve-speed board and a clock that shows your real time |
| **City Rooftop** | Blue hard court on a podium roof beside a glass tower: lavender and grass planters, a pergola lounge, street trees below, and a river with a suspension bridge and a hazy skyline (windows light up at dusk) |

Every court has the same lines, net and physics, and works with all three lighting presets. In a LAN match the guest plays on the host's court.

### Settings and controls (test version)

The screen only shows the score, FPS and **Menu**. Controls, Wii Remote, court, sky, graphics quality and sound are under **Settings** on the main menu and in the pause menu (Esc).

**Settings > Controls** sets who uses each controller (left keyboard keys, right keyboard keys, mouse/touch, gamepad 1, gamepad 2, Wii Remote): **P1**, **P2** or **Off**. Mouse/touch can also **Split** the screen between the players, and gamepads can be **Auto** (the defaults described below). Outside split screen, every controller that isn't Off plays as you. You can also remap every keyboard key for both players. Choices are saved, and **Reset to defaults** restores them.

### Split screen (test version)

The test version also has **Split Screen (2P)** on the main menu: two players on one computer, P1 on the left half (near court) and P2 on the right half (far court), first to 3 games.

| Player | Keyboard | Mouse / touch | Gamepad |
| --- | --- | --- | --- |
| P1 (left) | **Space** drive · **X / Left Shift** slice · **C** lob · **WASD** nudge | Flick or click on the left half | With two pads, the first pad |
| P2 (right) | **Enter** drive · **/** or **Right Shift** slice · **.** lob · **Arrows** nudge | Flick or click on the right half | One pad plays P2; with two pads, the second |

Gamepads: **A** drive · **B** slice · **X / Y** lob · left stick or D-pad nudge · **Start** pause. These are the defaults; change them under **Settings > Controls** (for example, give the Wii Remote to P2). Split screen draws the scene twice, so if it stutters, set the quality in **Settings** to Balanced or Fast.

- **Rebuild from the script:** double-click `Build-Models.bat`, or run `blender -b --factory-startup -P models/build_models.py`
- **Edit by hand:** open `models/lagoon-models.blend` in Blender, change the models (keep their object names), save, then run `Build-Models.bat --from-blend`
- Running the script without `--from-blend` rebuilds every model from code and overwrites the `.blend`

## Files

| File | Purpose |
| --- | --- |
| `lagoon-open-3d.html` | The game (three.js version) |
| `lagoon-open-3d-models.html` | Test version of the game with the Blender models |
| `lagoon-open.html` | Earlier WebGL2 version |
| `lagoon-server.py` | Cross-platform LAN relay server (Python 3) |
| `Start-Lagoon-Server.command` | macOS launcher for the server |
| `Start-Lagoon-Server.bat` | Windows launcher for the server |
| `lagoon-server.ps1` | Windows PowerShell fallback server (no Python needed) |
| `models/build_models.py` | Blender script that builds the 3D models and embeds them in the test version |
| `models/lagoon-models.blend` | The models as a Blender file, for viewing or editing |
| `Build-Models.bat` | Windows launcher for the model build (finds Blender automatically) |

---

Lagoon Open is a fan-made game and is not affiliated with or endorsed by Nintendo. "Wii" is a trademark of Nintendo.
