# Lagoon Open

Motion-controlled 3D arcade tennis across five distinct court environments, powered by **TypeScript, Vite, Three.js**, and **Blender 5.3 hero 3D models** (`.glb`) — built to run 100% offline or online via WebRTC.

## Highlights

- **5 Selectable Court Environments with Surface Physics:**
  - **Lagoon Pier (Hard):** Balanced bounce and pace on a timber pier over reflective lagoon water.
  - **Coral Cove (Clay):** Higher topspin kick, slower court pace, terracotta dust puffs, sliding footwork, and Mediterranean stone archways.
  - **Emerald Terrace (Grass):** Fast, low-skidding slices on striped lawn turf with a coastal clubhouse pavilion.
  - **Classic Lawn (Grass Stadium):** Grand Slam grass stadium with worn baselines, open steel-truss roof, two-tier stands, wooden Players' Box, umpire/line judges/ball kids, live overhead & corner scoreboards, live serve-speed board, real-time clock, and Lagoon Open crests.
  - **City Rooftop (Hard):** Downtown podium-roof hard court with stone paving, glass railings, lavender planters, pergola lounge, adjacent glass tower, street trees below, distant river & suspension bridge, and a dusk-lit skyline.
- **4 Lighting Presets:** Resort Noon, Golden Hour, Twilight, and **Night Floodlights** with starlit skies and stadium light towers.
- **Wii-Style Pure Auto-Run Gameplay:**
  - Classic toss-and-hit **130+ MPH Rocket Serves**, early/late timing placement, topspin drives, slices, lobs, volleys, smashes, **drop shots**, **visual power charge meter**, and **automatic desperation dive saves**.
  - Grounded contact ball drop-shadows, overhead smash star cues, and real edge drop-offs with lagoon water splashes on coastal courts.
- **Game Modes & Progression:**
  - **Singles (1v1) & Doubles (2v2)** — Classic Wii Sports Dual-Control by default + optional AI Partner toggle.
  - **Local Split-Screen (2P):** Two players on one computer with dual side-by-side cameras, P1 on the left (near court) and P2 on the right (far court).
  - **Online WebRTC & LAN Multiplayer:** Direct peer-to-peer WebRTC (with 4-letter room codes, 60 Hz rollback prediction, up to 4 players in Doubles + 6 live Spectators with 5 camera angles & live chat) plus zero-setup LAN WebSocket play.
  - **6 Core Rivals + Secret Boss Captain Sol**, **Lagoon Cup Tournament**, **King of the Pier**, **3 Training Drills**, and a **Live 3D Avatar & Racket Customizer**.
- **Configurable Controls (`Settings > Controls`):**
  - Assign every input device (`Keyboard left keys`, `Keyboard right keys`, `Mouse / Touch [Split]`, `Gamepad 1 & 2 [Auto]`, `Wii Remote`) to `P1`, `P2`, or `Off` (saved automatically).
  - Remap every keyboard binding for both players, calibrate **WebHID Wii Remote** sensitivity & optional MotionPlus gyro, and mix Master / Music / SFX / Voice / Crowd audio independently.

## Quick Start

```bash
npm install
npm run dev      # Local dev server (http://localhost:5173)
npm run build    # Type-check & build offline bundle into ./dist/
npm test         # Run Vitest physics, rules, AI & netcode unit tests
```

## LAN & Local Signaling Server

1. Build the game once: `npm install && npm run build`
2. Start the server on the host computer (Node.js or Python 3 — zero external dependencies):
   - **Node.js:** `npm run lan` (or `node lagoon-server.mjs [port]`)
   - **Python 3:** `python3 lagoon-server.py [port]`
   - **Windows / macOS launchers:** `Start-Lagoon-Server.bat` / `Start-Lagoon-Server.command`
3. **Host:** Open `http://localhost:8765`, choose **Online & LAN**, configure venue/format, and press **Host**.
4. **Guest:** Open `http://<host-lan-ip>:8765` in a browser and join the lobby or enter the room code.

## Deployment (`elitedesk`)

Two copies of the game run on the home server (Proxmox container `lagoon`, CT 102 on `elitedesk`), each following a branch:

| Branch | URL | Purpose |
| --- | --- | --- |
| `main` | `http://192.168.50.158:8765` | Stable version |
| `dev` | `http://192.168.50.158:8766` | Testing changes before they go to `main` |

Pushing to either branch deploys it automatically:

1. GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs `npm ci`, `tsc --noEmit`, `npm test`, `npm run build`, and smoke-tests both the HTTP pages (`/`, `/models`) and WebSocket relay / signaling endpoints.
2. Once CI passes, the `elitedesk` container pulls the branch, builds `./dist/` (`npm ci && npm run build`), and restarts the server. A commit that fails CI is not deployed.
3. If the server does not answer after restart, the previous commit is rolled back automatically.

Usual flow: open PR / push to `dev`, verify on port `8766`, then merge `dev` into `main`.

On the server: `lagoon-deploy status` shows what each branch is running, and `journalctl -u lagoon-deploy -f` follows the deploy log.

## 3D Modeling Pipeline

Hero 3D assets live in `public/models/` (`.glb`) and are reproducibly built via Blender 5.3 Python scripts under `tools/blender/`.

The scenery (`public/models/env/`: islands, village, plants, dolphins, balloons, spectators and the sea-floor map) comes from one script. Name the parts to rebuild, or leave them out to rebuild everything:

```bash
blender --background --python-exit-code 1 --python tools/blender/build_environment.py -- crowd flora islands
```

---

Lagoon Open is a fan-made game and is not affiliated with or endorsed by Nintendo. "Wii" is a trademark of Nintendo.
