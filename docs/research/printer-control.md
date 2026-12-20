# Printer control methods

Every printer model in OrcaSlicer's bundled profiles (458 models, 71 brands), compared against how SpoolBook could connect to it. Full list: [data/printer-control.csv](data/printer-control.csv).

Generated from each model's firmware flavor and Orca `host_type`, then corrected by brand knowledge and primary-source protocol checks (last fact-checked **2026-12-20**). Treat it as a starting map: each route gets verified on real hardware before it's marked supported.

## Tiers

| Tier | Meaning | In SpoolBook |
|---|---|---|
| **Official** | Documented by the maker or the open-source project (Moonraker, OctoPrint, PrusaLink, Duet, ESP3D) | On by default |
| **Published** | Vendor-published protocol, less mature (Elegoo SDCP) | On by default |
| **Community / experimental** | Reverse-engineered by the community (Anycubic LAN and cloud, Creality WebSocket, Flashforge LAN, Snapmaker 2.0/SACP, Bambu cloud) | **Available as opt-in options**, labeled "Experimental," with a note on what can break |
| **None** | No network control (plain Marlin) | File export (SD / USB stick), or add an OctoPrint box |

## Totals by primary route

| Route | Models |
|---|---|
| Moonraker API | 181 |
| OctoPrint add-on over USB, or SD card / USB stick | 143 |
| OctoPrint / Moonraker-compatible API | 20 |
| Duet HTTP API | 18 |
| Snapmaker 2.0 HTTP API (port 8080) | 16 |
| PrusaLink | 15 |
| Bambu LAN | 14 |
| Creality local WebSocket | 13 |
| ESP3D HTTP | 8 |
| Anycubic LAN Mode MQTT | 7 |
| Flashforge LAN HTTP API (port 8898) | 6 |
| Flashforge legacy TCP G-code (port 8899) | 4 |
| Elegoo SDCP over WebSocket | 3 |
| Flashforge LAN API (port unverified) | 3 |
| MKS WiFi | 2 |
| SimplyPrint | 2 |
| Snapmaker SACP (TCP 8888) | 2 |
| ElegooLink SDK / MQTT | 1 |

## Major brands

| Brand | Models | Primary routes |
|---|---|---|
| Bambulab | 14 | Bambu LAN (14) |
| Creality | 57 | OctoPrint add-on over USB, or SD card / USB stick (21); Creality local WebSocket (13); OctoPrint / Moonraker-compatible API (12); Moonraker API (11) |
| Anycubic | 22 | OctoPrint add-on over USB, or SD card / USB stick (10); Anycubic LAN Mode MQTT (7); Moonraker API (3); OctoPrint / Moonraker-compatible API (2) |
| Elegoo | 18 | OctoPrint add-on over USB, or SD card / USB stick (9); Moonraker API (5); Elegoo SDCP over WebSocket (3); ElegooLink SDK / MQTT (1) |
| Snapmaker | 19 | Snapmaker 2.0 HTTP API (port 8080) (16); Snapmaker SACP (TCP 8888) (2); Moonraker API (1) |
| Prusa | 20 | PrusaLink (15); OctoPrint / Moonraker-compatible API (4); OctoPrint add-on over USB, or SD card / USB stick (1) |
| Qidi | 13 | Moonraker API (10); OctoPrint add-on over USB, or SD card / USB stick (3) |
| Flashforge | 13 | Flashforge LAN HTTP API (port 8898) (6); Flashforge legacy TCP G-code (port 8899) (4); Flashforge LAN API (port unverified) (3) |
| Sovol | 13 | OctoPrint add-on over USB, or SD card / USB stick (7); Moonraker API (6) |
| Voron | 8 | Moonraker API (8) |
| Artillery | 10 | OctoPrint add-on over USB, or SD card / USB stick (5); Moonraker API (3); OctoPrint / Moonraker-compatible API (2) |
| FLSun | 6 | OctoPrint add-on over USB, or SD card / USB stick (3); Moonraker API (3) |
| UltiMaker | 4 | OctoPrint add-on over USB, or SD card / USB stick (4) |

## What each route can do

| Route | Status | Temps | Slots / loaded spools | Camera | Upload | Start | Set slot filament |
|---|---|---|---|---|---|---|---|
| Moonraker (Klipper) | yes | yes | if the printer exposes it (Spoolman, custom objects; U1 exposes T0–T3 + RFID) | webcam URLs via `/server/webcams/list` (U1 needs WS keepalive for `monitor.jpg`) | yes (`POST /server/files/upload`) | yes | via Spoolman / macros |
| OctoPrint | yes | yes | via plugins (Spoolman, SpoolManager) | yes | yes | yes | plugins |
| PrusaLink REST v1 / Prusa Connect | yes | yes | MMU, OpenPrintTag | RPi PrusaLink only (`/api/v1/cameras/snap`); Buddy printers return 404 (Buddy Camera is separate Wi-Fi RTSP/HTTP or Connect) | yes (`PUT /api/v1/files/{storage}/{path}`) | yes | n/a |
| Bambu LAN | yes | yes | **AMS slots** | yes | yes | needs Developer Mode | needs Developer Mode |
| Anycubic LAN Mode | yes | yes | **ACE slots** | yes | **no** | files already on printer | reported |
| Anycubic cloud (experimental) | yes | yes | ACE slots | yes (one viewer) | yes | yes | yes |
| Creality WebSocket (port 9999, experimental) | yes | yes | CFS (`boxsInfo` on K2/i7); SPARKX i8 QuarTeks™ unverified | MJPEG `:8080` (older K1/KE) or WebRTC `:8000` (K1C 1.3.5.22+, K2 Plus, SPARKX i7) | HTTP `/upload/` (port 80) or Moonraker `:4408`/`:7125` | yes (`opGcodeFile` / `multiColorPrint`) | via `colorMatch` (K2 Plus; verify per FW) |
| Elegoo SDCP v3 (port 3030) | yes | yes | n/a (single-extruder / resin) | yes (`Cmd 386` -> MJPEG `:3031`, max 4 viewers, global toggle) | yes (`POST :3030/uploadFile/upload`) | yes (`Cmd 128`) | n/a |
| Flashforge LAN HTTP (port 8898, experimental) | yes | yes | IFS / Material Station (AD5X, Creator 5) | MJPEG `:8080/?action=stream` (single client only; no snapshot URL; optional accessory on 5M/AD5X) | yes (`POST /uploadGcode`) | yes (`POST /printGcode` or `printNow`) | `materialMappings` header/body (AD5X, unverified live) |
| Flashforge legacy TCP (port 8899, experimental) | yes (`~M119`, `~M27`) | yes (`~M105`) | n/a | MJPEG `:8080/?action=stream` (model-dependent) | unverified (`~M28`/`~M29`) | unverified | n/a |
| Snapmaker 2.0 HTTP (port 8080, experimental) | yes (`GET /api/v1/status`) | yes | n/a | none documented for 3D | yes (`POST /api/v1/upload`) | yes (`POST /api/v1/start_print`) | n/a |
| Snapmaker SACP (TCP 8888, Artisan / J1) | yes | yes | dual extruder (J1) | none documented | yes | yes | n/a |
| Duet / ESP3D | yes | yes | n/a | varies | yes | yes | n/a |

## Lundo's printers

| Printer | Recommended route | Experimental options |
|---|---|---|
| Bambu Lab A1 | Bambu LAN (status + AMS slots; Developer Mode for control) | Bambu cloud via Bambu Connect |
| Anycubic Kobra S1 Max | Anycubic LAN Mode (status, ACE slots, camera) or keep cloud and send via Slicer Next | Anycubic cloud (upload, start, set ACE slots) |
| Creality SPARKX i8 | Moonraker / Fluidd (officially confirmed by Creality's Oct 20, 2026 [SPARKX Open Initiative](https://www.creality.com/blog/sparkx-open-initiative) — Fluidd, Moonraker, and SSH available; probe exact stock ports `7125`/`4408`/`9999`/`8000` and QuarTeks™ 4-channel telemetry on Ryan's unit) | Creality WebSocket (`:9999`), Creality Cloud |

## Manufacturer support links

Stored on each printer catalog entry as `support` links: `wiki`, `manual`, `support`, `firmware`, `community`. Brand-level links are the default, and model pages override them.

| Brand | Wiki / help center | Status |
|---|---|---|
| Bambu Lab | https://wiki.bambulab.com | known |
| Creality | https://wiki.creality.com | verified 2026-12-20 ([K2 Plus](https://wiki.creality.com/en/k2-flagship-series/k2-plus/3rd-party-slicing), [SPARKX i8 FAQ](https://wiki.creality.com/en/sparkx/i8/FAQ)) |
| Anycubic | https://wiki.anycubic.com | seen in research |
| Prusa | https://help.prusa3d.com | verified 2026-12-20 ([PrusaLink KB](https://help.prusa3d.com/article/prusalink-troubleshooting_304411)) |
| Qidi | https://wiki.qidi3d.com | seen in research |
| Elegoo | https://github.com/elegooofficial/elegoo-link | verified 2026-12-20 (official ElegooLink SDK, Apache-2.0) |
| Snapmaker | https://github.com/Snapmaker | verified 2026-12-20 (Snapmaker2-Controller GPL-3.0, Luban AGPL-3.0) |
| Flashforge | https://en.fss.flashforge.com | verified 2026-12-20 (PDF manuals; no public official REST API spec) |
| Moonraker | https://moonraker.readthedocs.io/en/latest/external_api/introduction/ | verified 2026-12-20 (official API docs, GPL-3.0) |
| Sovol, Voron, Artillery, FLSun, UltiMaker, Ratrig and others | | to fill in and verify when building the Lore |

Model-level pages (manuals, firmware, part diagrams) are added per model, starting with Lundo's three printers.

## Verified protocol details (checked 2026-12-20)

All facts below were checked against official vendor docs/repos first, then open-source clients (read for facts only; no code copied). Items marked **unverified** could not be confirmed from a solid primary source and note what a live printer test would settle.

### PrusaLink (REST API v1)
- **Sources & licenses:** Official [Prusa-Link-Web `spec/openapi.yaml`](https://github.com/prusa3d/Prusa-Link-Web/blob/master/spec/openapi.yaml) (`AGPLv3` spec header / `GPL-3.0` repo), [Prusa-Link Releases](https://github.com/prusa3d/Prusa-Link/releases) (`GPL-3.0-only`), [Prusa-Firmware-Buddy](https://github.com/prusa3d/Prusa-Firmware-Buddy) (`GPL-3.0`), [Prusa KB 304411](https://help.prusa3d.com/article/prusalink-troubleshooting_304411), plus client notes in [SpoolSense](https://spoolsense.org/installation/prusa/), [mcprusa](https://pypi.org/project/mcprusa), and [trevin-lee/prusactl](https://github.com/trevin-lee/prusactl).
- **Models & transport:** Built into Buddy-board firmware 4.4+ (MK4, MK4S, XL, CORE One / CORE One L, MINI/MINI+, MK3.5) and external Raspberry Pi `Prusa-Link` (MK3S/MK3S+). Plain HTTP on TCP **port 80**. Advertises mDNS `_prusalink._tcp.local.` and `_http._tcp.local.` ([Buddy#5193](https://github.com/prusa3d/Prusa-Firmware-Buddy/issues/5193)); exact TXT record keys **unverified** (test with `dns-sd -B _prusalink._tcp`).
- **Auth:** Official OpenAPI v1 specifies **HTTP Digest** (`maker` + password). Buddy firmware <5.0 labeled the secret "API key"; 5.0+ renamed it "Password". On RPi PrusaLink 0.7.0+, HTTP Digest is preferred and `X-Api-Key` is disabled by default. `X-Api-Key` is omitted from `openapi.yaml` but still accepted on Buddy and older RPi per Prusa KB 304411; confirm on live Buddy 6.x–8.x whether `X-Api-Key` works when only a Digest Password is set.
- **Endpoints (all verified in `openapi.yaml`):**
  - Version/info/status/job: `GET /api/version` (check `capabilities["upload-by-put"]`), `GET /api/v1/info`, `GET /api/v1/status`, `GET /api/v1/job` (`204 No Content` when idle), `GET /api/v1/storage`, `GET /api/v1/transfer`. (Note: Buddy 8.0.0 `/api/v1/status` reports only a single nozzle/fan pair even on multi-tool INDX, [Buddy#5570](https://github.com/prusa3d/Prusa-Firmware-Buddy/issues/5570).)
  - Control: `POST /api/v1/files/{storage}/{path}` (start existing file), `PUT /api/v1/job/{id}/pause`, `PUT /api/v1/job/{id}/resume`, `DELETE /api/v1/job/{id}` (stop/cancel), `PUT /api/v1/job/{id}/continue` (timelapse continue) — all return `204 No Content`.
  - Upload: `PUT /api/v1/files/{storage}/{path}` (`201 Created`) with raw `application/octet-stream` body (`.gcode` or `.bgcode`) and RFC 8941 boolean headers `Print-After-Upload: "?0" | "?1"` and `Overwrite: "?0" | "?1"`.
- **Camera:** `/api/v1/cameras`, `/api/v1/cameras/snap`, and `/api/v1/cameras/{id}/snap` (`image/png`) exist in `openapi.yaml` and work on **Raspberry Pi PrusaLink only**. Buddy printers (MK4/XL/CORE One/MINI+) return **`404`** on all local camera routes. The CORE One Buddy Camera is an independent Wi-Fi device with its own IP exposing `rtsp://<camera-ip>/live` and HTTP `/snapshot` (cached every 5–15 s; rapid polling can crash it), or Prusa Connect cloud.

### FlashForge (HTTP 8898 & Legacy TCP 8899)
- **Sources & licenses:** No official public API spec found. Verified via [Parallel-7/ff-5mp-hass](https://github.com/Parallel-7/ff-5mp-hass) (`MIT`), [catduckgnaf/print-handy `FLASHFORGE-STOCK.md`](https://github.com/catduckgnaf/print-handy/blob/main/docs/FLASHFORGE-STOCK.md), [OrcaSlicer#14251](https://github.com/OrcaSlicer/OrcaSlicer/issues/14251) & [#18200](https://github.com/OrcaSlicer/OrcaSlicer/issues/18200) (`AGPL-3.0`), [CrealityPrint#667](https://github.com/CrealityOfficial/CrealityPrint/issues/667), [vtolvr/flashforge-finder-api-enhanced](https://github.com/vtolvr/flashforge-finder-api-enhanced), [hananv/flashforge-obico](https://hub.docker.com/r/hananv/flashforge-obico), and legacy [FlashForge PDF manual](https://en.fss.flashforge.com/10000/software/4607010505587d660f6330721ae9d7a7.pdf).
- **Newer HTTP LAN API (TCP port `8898`):** Used by **Adventurer 5M, 5M Pro, AD5X, Creator 5, Creator 5 Pro** (requires LAN Mode enabled on touchscreen; not supported on legacy Adventurer 4).
  - Auth: `serialNumber` (with `SN` prefix) + 8-digit `checkCode` from touchscreen. Passed in the JSON body on `POST /detail`, `POST /product`, `POST /control`, `POST /printGcode`, and as **HTTP headers** on multipart `POST /uploadGcode` (form field `gcodeFile`; headers include `fileSize`, `printNow`, `levelingBeforePrint`, `flowCalibration`, `firstLayerInspection`, and for AD5X `useMatlStation` / base64 `materialMappings`).
  - Gotchas: `estimatedTime` returns `0` unless the file carries FlashForge print-time metadata; file listing is capped at the 10 most recent files (none on Creator 5); Creator 5 rejects mainline OrcaSlicer `printer_model_id` with `E0169`.
  - **Unverified:** Exact JSON payload keys for `POST /control` (pause/resume/cancel/light) and exact UDP auto-discovery packet (clients cite UDP `18007` or `19000`/`48899`) — `Parallel-7/flashforge-api-docs` moved to GitLab and wasn't directly browsable. A live capture from Flash Studio / `ff-5mp-hass` on a 5M or AD5X settles both.
- **Legacy TCP G-code protocol (TCP port `8899`):** Used by Adventurer 3/4, Finder, Guider II/IIs; 5M/5M Pro also answer `8899` on some firmwares (`~M601 S1` → `Control Success V2`), while Creator 5 Pro refuses `8899`.
  - Verified commands: `~M601 S1` (acquire control), `~M105` (temps), `~M27` (progress), `~M119` (status), `~M114` (position), `~M25` (pause), `~M24` (resume), `~M26` (stop). `~M115` and `~M28`/`~M29` upload remain **unverified** in primary snippets (test on a real 8899 printer).
- **Camera:** `http://<printer-ip>:8080/?action=stream` (MJPG-Streamer, **single client only**, **no `/?action=snapshot` endpoint** — grab a frame from the stream). 5M Pro has a built-in camera; 5M and AD5X require the optional camera accessory.

### Elegoo SDCP v3.0.0 & ElegooLink
- **Sources & licenses:** Official [cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0](https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0/blob/main/SDCP(Smart%20Device%20Control%20Protocol)_V3.0.0_EN.md) (no LICENSE file in repo), official [elegooofficial/elegoo-link](https://github.com/elegooofficial/elegoo-link) (`Apache-2.0`), [alfiedennen/sdcp-saturn-4-ultra](https://github.com/alfiedennen/sdcp-saturn-4-ultra) (`MIT`), [vvuk/cassini](https://github.com/vvuk/cassini) (`MIT`), [WalkerFrederick/sdcp-centauri-carbon](https://github.com/WalkerFrederick/sdcp-centauri-carbon) (no LICENSE file), [lantern-eight/cc2-gcode-capture-proxy](https://github.com/lantern-eight/cc2-gcode-capture-proxy) (no LICENSE file), and [OrcaSlicer#13550](https://github.com/OrcaSlicer/OrcaSlicer/issues/13550) (`AGPL-3.0`).
- **Models:** SDCP v3.0.0 covers **Centauri Carbon** (FW `1.1.29`) and **Saturn 4 Ultra** (and related Chitu resin printers; earlier Saturn 3 Ultra uses SDCP v1/MQTT). **Centauri Carbon 2** switched to a different stack (closed-source `dep_elegoolink` SDK / MQTT on `1883`/`9001` + `8080` camera; exact CC2 MQTT schema **unverified** — needs packet capture on a live CC2). Official `elegoo-link` covers Centauri Carbon, CC2, Neptune 4 Pro/Plus/Max (Moonraker), and OrangeStorm Giga — **not** Neptune 3 (Marlin/USB).
- **Discovery & transport:** UDP broadcast `M99999` to **port `3000`** returns JSON (`MainboardID`, `MainboardIP`, `ProtocolVersion`, `FirmwareVersion`). WebSocket at **`ws://<printer-ip>:3030/websocket`** with no LAN auth and a **60 s** inactivity timeout (keep alive with any command or `"ping"`). Envelope: `{"Id", "Data": {"Cmd", "Data", "RequestID", "MainboardID", "TimeStamp", "From"}, "Topic": "sdcp/request/${MainboardID}"}`.
- **Command numbers (critical correction):**
  - `0` = status refresh (`sdcp/status/${MainboardID}`; fields include `Status.CurrentStatus`, `TempOfHotbed`, `TempOfNozzle`, `TempOfBox`, `CurrenCoord` [sic], `PrintInfo.{Status, CurrentLayer, TotalLayer, Progress, Filename, TaskId}`)
  - `1` = device attributes
  - **`128` = Start Print** (NOT pause!), **`129` = Pause Print** (NOT stop!), **`130` = Stop / Cancel Print**, **`131` = Continue / Resume Print**
  - `255` = terminate file transfer, `258` = list files, `320` = print history, `403` = light toggle
  - *(Note: raw `SDCP_V3.0.0_EN.md` was verified via client implementations; confirm exact `128`–`131` Ack/status behavior on current CC1 firmware before shipping.)*
- **Upload & camera:** Multipart chunked HTTP `POST http://<ip>:3030/uploadFile/upload` (1 MB chunks on Saturn 4 Ultra). Camera is toggled with **`Cmd: 386`** (`{"Enable": 1}` / `{"Enable": 0}`), returning `{Ack, VideoUrl}` pointing to **MJPEG on port `3031`** (max 4 viewers; **single global switch** — any client sending `Enable: 0` freezes all viewers).

### Snapmaker (2.0, Artisan, J1, and U1)
- **Sources & licenses:** [Snapmaker/Snapmaker2-Controller](https://github.com/Snapmaker/Snapmaker2-Controller) (`GPL-3.0`), [Snapmaker/Luban](https://github.com/snapmaker/luban) (`AGPL-3.0`), [macdylan/sm2uploader](https://github.com/macdylan/sm2uploader) (`MIT`), [goeland86/snapmaker_moonraker](https://github.com/goeland86/snapmaker_moonraker) (`MIT`), [inventwo/ioBroker.snapmaker](https://github.com/inventwo/ioBroker.snapmaker/blob/main/README.md) (`MIT`), [hauti123/Snapmaker](https://github.com/hauti123/Snapmaker) (no LICENSE file), [3D Print Log U1 Docs](https://www.3dprintlog.com/docs/snapmaker-u1), and [SimplyPrint U1 Webcam Guide](https://help.simplyprint.io/en/article/how-to-enable-webcam-streaming-on-the-snapmaker-u1-ia9os7/).
- **Snapmaker 2.0 (A150/A250/A350):** Marlin firmware with HTTP API on **port `8080`** and UDP discovery on **port `20054`** (exact discovery payload bytes **unverified**). First `POST /api/v1/connect` sends a UUID token that must be approved on the touchscreen (returns `204 No Content` until approved). Verified endpoints: `GET /api/v1/status?token=<uuid>`, `POST /api/v1/upload?token=<uuid>` (multipart), `POST /api/v1/start_print?token=<uuid>`, `POST /api/v1/execute_code?token=<uuid>&code=<code>`. Exact paths for `/api/v1/pause`, `/api/v1/resume`, `/api/v1/stop` remain **unverified** against `Snapmaker/Luban` source (verify via Wireshark capture of Luban on a 2.0).
- **Snapmaker Artisan & J1 / J1S:** Use **SACP** (Snapmaker Application Communication Protocol) over **TCP port `8888`** for primary control/upload (J1S also exposes HTTP `8080`).
- **Snapmaker U1:** Runs Snapmaker's custom **Klipper (`2.0.0.205`) + Moonraker (`2.0.0`)** on stock **port `7125`** and nginx/Fluidd on **port `80`** (standard LAN ranges trusted by Moonraker; exposes `T0`–`T3` extruders, runout sensors, and RFID tags).
  - **Camera & keepalive:** Stock snapshot URL is **`/server/files/camera/monitor.jpg`**, which stops refreshing unless a client sends JSON-RPC `{"id": 1, "jsonrpc": "2.0", "method": "camera.start_monitor", "params": {"domain": "lan", "interval": 0}}` every 5–10 s over `ws://<ip>/websocket?token=<TOKEN>` (Fluidd token). Whether `camera.start_monitor` also works unauthenticated on `ws://<ip>:7125/websocket` and U1's exact auto-discovery packet are **unverified** (test on a live U1).

### Creality (Marlin vs Klipper/Moonraker vs Creality OS & SPARKX i8)
- **Sources & licenses:** Official [Creality Wiki K2 Plus](https://wiki.creality.com/en/k2-flagship-series/k2-plus/3rd-party-slicing), [The SPARKX Open Initiative](https://www.creality.com/blog/sparkx-open-initiative) (Oct 20, 2026), [SPARKX i8 FAQ](https://wiki.creality.com/en/sparkx/i8/FAQ), [Guilouz/Creality-Helper-Script](https://github.com/Guilouz/Creality-Helper-Script) (`GPL-3.0`), [inventwo/ioBroker.creality](https://github.com/inventwo/ioBroker.creality) (`MIT`), [ArchWorks K2 Plus RE](https://archworks.co/docs/k2-plus-reverse-engineering/) (`CC BY-NC 4.0`), [DaviBe92/k2-websocket-re](https://github.com/DaviBe92/k2-websocket-re) (no LICENSE file), [OrcaSlicer#17078](https://github.com/OrcaSlicer/OrcaSlicer/issues/17078) (`AGPL-3.0`), and [Creality Forum K1C 1.3.5.22](https://forum.creality.com/t/solved-k1c-firmware-1-3-5-22-internal-camera-working-again-in-mainsail-fluidd/52668).
- **Model split:**
  - *Marlin-only (USB/SD/OctoPrint):* Ender-3 / Pro / V2 / V3 SE / S1 / S1 Pro / S1 Plus, CR-10 family.
  - *Creality OS — root required for Moonraker/Fluidd:* **K1, K1C, K1 SE, K1 Max, Ender-3 V3 KE** (via touchscreen root + Creality `fluidd.sh` or `Guilouz/Creality-Helper-Script`; note 2025 hardware revisions `K1C 2025` / `K1 Max 2025` are reported to block root).
  - *Creality OS — stock Fluidd (`4408`) + Moonraker (`7125`) without root:* **K2 Plus, K2, Ender-3 V3, Ender-3 V3 Plus, SPARKX i7, SPARKX i8** (and K3). Stock vs root status for **K2 Pro, Creality Hi, CR-10 SE** remains **unverified** on official Creality Wiki.
- **Creality OS WebSocket (`ws://<ip>:9999`):** Unauthenticated on LAN; pushes full JSON state on connect (`nozzleTemp`, `bedTemp0`, `printProgress`, `printLeftTime`, `layer`, `TotalLayer`, `state`, `boxState`, `webrtcSupport`, etc.). Queries use `{"method": "get", "params": {"boxsInfo": 1}}`; control uses `{"method": "set", "params": {"pause": 1}}`, `{"stop": 1}`, `{"opGcodeFile": ...}`, `{"multiColorPrint": ...}`, `{"gcodeCmd": ...}` (exact resume key varies by firmware — validate live). Stock HTTP upload uses `http://<ip>/upload/<filename>` (port `80`), or Moonraker/Fluidd on `4408`/`7125` (without K2 Plus filament mapping).
- **Camera:** Legacy/rooted K1 & Ender-3 V3 KE use MJPEG on **port `8080`** (`/?action=stream`, `/?action=snapshot`). Newer Creality OS firmware (**K1C 1.3.5.22+, K2 Plus, SPARKX i7**) replaced `:8080` MJPEG with **WebRTC on port `8000`** (`POST http://<ip>:8000/call/webrtc_local`).
- **SPARKX i8:** Officially confirmed to ship with **Fluidd, Moonraker, and SSH**, 4-channel built-in **QuarTeks™** multicolor extruder, and a 720p 30 fps AI camera. **Unverified** until probed on Ryan's i8: exact open ports (`22, 80, 4408, 7125, 8000, 8080, 9999`), whether Moonraker requires an API key, whether `/ws` on port `80` or `:9999` is used, and the QuarTeks™ 4-channel JSON payload keys.

### Moonraker (Official API & AI-sketch discrepancies)
- **Source & license:** [Arksine/moonraker](https://github.com/arksine/moonraker) (`GPL-3.0`) and [Moonraker Read the Docs](https://moonraker.readthedocs.io/en/latest/external_api/introduction/).
- **Verified baseline:** Default port **`7125`** (optional TLS `7130`). Auth via `X-Api-Key` or Bearer JWT; **`trusted_clients` defaults to empty** (not open LAN). Official endpoints: `GET /printer/info`, `GET /printer/objects/list`, `POST`/`GET /printer/objects/query`, `POST /printer/print/{start,pause,resume,cancel}`, `POST /printer/emergency_stop`, multipart `POST /server/files/upload` (HTTP only, returns `201`), `GET /server/webcams/list` (metadata only; Moonraker does not stream video itself).
- **Common discrepancies in AI-written sketches:** (1) using deprecated `/printer/status` or `/printer/objects`; (2) calling `printer.objects.subscribe` over HTTP (it is WebSocket/Unix-socket only); (3) sending `M112` via `/printer/gcode/script` instead of `POST /printer/emergency_stop` (G-code scripts queue behind active moves); (4) assuming `trusted_clients` allows LAN by default; (5) treating `/server/webcams/list` as a video stream endpoint.

## Claims from the idea files (checked 2026-12-20)

| Claim | Verdict | Source & notes |
|---|---|---|
| PrusaLink REST v1 uses `GET /api/v1/status`, `GET /api/v1/job`, `PUT /api/v1/job/{id}/pause`, `PUT /api/v1/job/{id}/resume`, `DELETE /api/v1/job/{id}` | **true** | Verified verbatim in [Prusa-Link-Web `openapi.yaml`](https://github.com/prusa3d/Prusa-Link-Web/blob/master/spec/openapi.yaml) (`AGPLv3`/`GPL-3.0`); all control verbs return `204`. |
| PrusaLink uploads via `PUT /api/v1/files/{storage}/{path}` with `Print-After-Upload` and `Overwrite` | **true** | Verified in `openapi.yaml`; raw `application/octet-stream` body with RFC 8941 boolean headers (`"?0"`/`"?1"`). |
| PrusaLink local camera snapshot works on Buddy printers (MK4/XL/CORE One/MINI) | **false** | `/api/v1/cameras/snap` is RPi PrusaLink only; Buddy firmware returns `404` ([mcprusa](https://pypi.org/project/mcprusa), [prusactl](https://github.com/trevin-lee/prusactl)). Buddy Camera is a separate Wi-Fi RTSP/HTTP device or Connect cloud. |
| PrusaLink auth is HTTP Digest vs `X-Api-Key` | **partly** | HTTP Digest (`maker` + password) is the sole OpenAPI v1 scheme and default on Buddy 5.0+ and RPi 0.7.0+ (`X-Api-Key` disabled by default on RPi 0.7.0+, still supported on Buddy/older RPi per [Prusa KB 304411](https://help.prusa3d.com/article/prusalink-troubleshooting_304411)). |
| FlashForge 5M / 5M Pro / AD5X use HTTP on port `8898` with `serialNumber` + `checkCode` (`/detail`, `/product`, `/control`, `/uploadGcode`) | **true** | Verified in [Parallel-7/ff-5mp-hass](https://github.com/Parallel-7/ff-5mp-hass) (`MIT`), [print-handy](https://github.com/catduckgnaf/print-handy/blob/main/docs/FLASHFORGE-STOCK.md), [OrcaSlicer#14251](https://github.com/OrcaSlicer/OrcaSlicer/issues/14251) (`AGPL-3.0`). Requires LAN Mode; exact `/control` JSON keys `unverified`. |
| Older FlashForge models use TCP `8899` G-code (`~M601 S1`, `~M105`, `~M27`, `~M25`/`24`/`26`, `~M119`) | **true** | Verified for Adventurer 3/4, Finder, Guider II/IIs; 5M/5M Pro also expose `8899` on some firmwares, Creator 5 Pro refuses `8899`. `~M115` and `~M28`/`~M29` upload `unverified`. |
| FlashForge camera is `:8080/?action=stream` and `/?action=snapshot` | **partly** | `:8080/?action=stream` (MJPG-Streamer, single client only) is verified; **no `/?action=snapshot` endpoint** exists ([hananv/flashforge-obico](https://hub.docker.com/r/hananv/flashforge-obico)). Camera is optional on 5M/AD5X. |
| Elegoo SDCP discovers via UDP `3000` (`M99999`) and uses WebSocket on `3030` (`/websocket`) + upload `/uploadFile/upload` | **true** | Verified for Centauri Carbon & Saturn 4 Ultra ([vvuk/cassini](https://github.com/vvuk/cassini) `MIT`, [sdcp-saturn-4-ultra](https://github.com/alfiedennen/sdcp-saturn-4-ultra) `MIT`, [sdcp-centauri-carbon](https://github.com/WalkerFrederick/sdcp-centauri-carbon)). Note CC2 switched to closed-source ElegooLink / MQTT. |
| Elegoo SDCP command numbers: `128` = pause, `129` = stop | **false** | Off by one: **`128` = Start Print**, **`129` = Pause**, **`130` = Stop/Cancel**, **`131` = Resume**, `386` = video stream enable/disable (MJPEG `:3031`) ([sdcp-centauri-carbon](https://github.com/WalkerFrederick/sdcp-centauri-carbon)). |
| Snapmaker 2.0 / Artisan / J1 use HTTP port `8080` with touchscreen token approval | **partly** | **True** for Snapmaker 2.0 (`POST /api/v1/connect`, `GET /api/v1/status`, `POST /api/v1/upload`, `start_print`, `execute_code`; `/pause`/`/resume`/`/stop` paths `unverified`). **Artisan & J1** use **SACP over TCP `8888`** ([sm2uploader](https://github.com/macdylan/sm2uploader) `MIT`, [snapmaker_moonraker](https://github.com/goeland86/snapmaker_moonraker) `MIT`). |
| Snapmaker U1 runs Klipper/Moonraker and needs WS keepalive for `monitor.jpg` | **true** | Stock custom Klipper + Moonraker on port `7125` ([3D Print Log](https://www.3dprintlog.com/docs/snapmaker-u1)); `/server/files/camera/monitor.jpg` requires periodic `camera.start_monitor` JSON-RPC over `ws://<ip>/websocket?token=<TOKEN>` ([SimplyPrint](https://help.simplyprint.io/en/article/how-to-enable-webcam-streaming-on-the-snapmaker-u1-ia9os7/)). |
| Creality K1/K2 Moonraker stock vs root | **partly** | K1/K1C/K1 SE/K1 Max/Ender-3 V3 KE require root (2025 K1C/K1 Max revisions may block root); K2 Plus, K2, Ender-3 V3/Plus, SPARKX i7/i8 expose stock Fluidd (`4408`) + Moonraker (`7125`); K2 Pro/Hi/CR-10 SE stock status `unverified`. |
| Creality OS uses WebSocket on port `9999` and camera on port `8080` / WebRTC | **true** | `ws://<ip>:9999` (`{"method":"set","params":{...}}`) verified ([DaviBe92/k2-websocket-re](https://github.com/DaviBe92/k2-websocket-re), [ioBroker.creality](https://github.com/inventwo/ioBroker.creality) `MIT`). Legacy K1/KE cameras use `:8080` MJPEG; K1C `1.3.5.22+`, K2 Plus, and SPARKX i7 use **WebRTC on port `8000`** (`POST /call/webrtc_local`). |
| Creality SPARKX i8 local API details (`octoprint` / Moonraker / QuarTeks™) | **partly** | Official [SPARKX Open Initiative](https://www.creality.com/blog/sparkx-open-initiative) confirms Fluidd, Moonraker, and SSH on both i7 and i8; exact i8 stock ports (`7125`/`4408`/`9999`/`8000`), auth, and QuarTeks™ JSON keys remain **unverified** pending live test on Ryan's i8. |
| Moonraker official API matches standard endpoints (`7125`, `/printer/objects/query`, `/printer/print/*`, `/server/files/upload`, `/server/webcams/list`) | **true** | Verified in [Moonraker Docs](https://moonraker.readthedocs.io/en/latest/external_api/introduction/) (`GPL-3.0`); watch out for AI-sketch bugs (`M112` vs `emergency_stop`, HTTP subscribe, empty default `trusted_clients`). |
