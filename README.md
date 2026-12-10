# Bible Song Pro Studio

Bible Song Pro Studio is a professional, high-performance desktop presentation, live scripture detection, and broadcast streaming console built for modern churches, worship teams, and live production environments.

One operator machine drives an audience projector, an on-stage confidence monitor, and an NDI or OBS video feed — seamlessly from a single service plan.

---

![Bible Song Pro Studio Console](assets/screenshots/console-shot.png)

---

## 🌟 Key Features

### 🧠 1. AI-Powered Live Speech & Verse Detection
- **Live Voice Recognition**: Transcribes live sermons using local speech models or Deepgram Cloud AI.
- **Automatic Scripture Detection**: Identifies spoken scripture references (`John 3:16`, `Psalm 23:1`, `Genesis 1:1`) in real-time and displays matching verses instantly on screen.
- **Verbatim & Semantic Matching**: High-accuracy verse identification across all major translations.

### 🏛️ 2. Original Languages Word Study (Greek & Hebrew)
- **Root Word Analysis**: Detects Greek and Hebrew root words during live sermon delivery.
- **Concordance & Definitions**: Highlights Strong's concordance numbers, transliterations, and deep original language word definitions for enhanced biblical context.

![Greek & Hebrew Original Language Study](assets/screenshots/greek-hebrew-study.png)

### 🎨 3. Custom Slide Designer & Presentation Canvas
- **Drag-and-Drop Canvas Editor**: Full visual slide designer with 27+ editable properties, custom shapes (circles, rectangles, stars, triangles), custom fonts, and zero-width border controls.
- **Dynamic Lower-Thirds & Overlays**: Broadcast-quality lower-thirds, customizable themes, and lyrics presentation.
- **Song Arrangement Engine**: Automatic verse/chorus section clustering, OpenLyrics, and ChordPro support.

![Stage Layout Designer](assets/screenshots/stage-designer.png)

### 🪟 4. Stackable Dockable Windows & Workspaces
- **Customizable Studio Layout**: Fully lockable, stackable, and rearrangeable UI panels.
- **Multi-Monitor Projection**: Dedicated Audience Display, Stage Display, and Remote Web Control interfaces.
- **Workspace Memory**: Save, export, and load custom window arrangements tailored for worship leaders, media operators, and streaming engineers.

### 🌐 5. Universal 227-Language Bible Engine
- **250 to 1,000+ Bible XML Support**: Import USFX, OSIS, XML Bible translations smoothly.
- **Native Localized 66-Book Names**: Displays book names in native regional languages (`创世记`, `Jẹ́nefísì`, `Genèse`, `Génesis`) instead of fallback English names.
- **Dynamic Header Synchronization**: Instant header updates when switching translations live.

### 📡 6. NDI Broadcast & Remote Streaming
- **Native NDI Output**: Stream program surfaces directly to OBS Studio, vMix, and hardware vision mixers.
- **Remote Web Console**: Web-based mobile and tablet remote control for worship leaders and pastors.

### 💬 7. Crew Chat — Desk Inbox & Phone Messages
- **Crew Inbox on the Desk**: The media team's thread as a dock panel or a floating card, with Copy for the clipboard and To Announce to load a note straight into the Announce editor.
- **Messages on the Phone**: The same thread on the web remote — replies, edits and attachments, plus voice notes scrubbed in their own bubble.

### 🔄 8. In-App Automatic Updates & Maintenance
- **Automatic Release Check**: Instant in-app update notifications when a new release is published, and a two-hour background check.
- **Install From the App**: Downloads and restarts into the new version on Windows and AppImage; an unsigned Mac build gets the DMG in Downloads. Windows updates download only what changed.
- **Complete Factory Reset**: One-click library, user Bibles, and settings wipe for clean maintenance.

---

## 📦 Downloads & Releases

Official v3.5.1 production installers are available on the [GitHub Releases Page](https://github.com/Johnbatey/bible-song-pro-studio/releases/tag/v3.5.1):

- **Mac (Apple Silicon M1/M2/M3/M4)**: `Bible-Song-Pro-Studio-3.5.1-mac-arm64.dmg`
- **Mac (Intel x64)**: `Bible-Song-Pro-Studio-3.5.1-mac-x64.dmg`
- **Windows (Setup Wizard Installer)**: `Bible-Song-Pro-Studio-3.5.1-win-x64.exe`
- **Linux (AppImage)**: `Bible-Song-Pro-Studio-3.5.1-linux-x86_64.AppImage`
- **Linux (Debian/Ubuntu)**: `Bible-Song-Pro-Studio-3.5.1-linux-amd64.deb`

---

## 🚀 Getting Started

### Installation & Development

```bash
# Clone the repository
git clone https://github.com/Johnbatey/bible-song-pro-studio.git
cd bible-song-pro-studio

# Install dependencies
npm install

# Install pre-commit verification hooks
node scripts/install-hooks.cjs

# Start the application
npm start
```

### CUDA execution provider (optional, Linux x64 only)

`onnxruntime-node` 1.21.0 — the version `@huggingface/transformers` 3.8.1 depends on — fetches its CUDA
libraries from a GitHub release asset that is currently returning 404, and its installer has no alternative
source or URL override. `ONNXRUNTIME_NODE_INSTALL_CUDA=v12` only turns off CUDA-version detection, so it
fails in exactly the same way.

Install the same libraries from Microsoft's PyPI wheel instead:

```bash
npm ci
npm run setup:cuda
```

The script resolves `onnxruntime-gpu` at the exact installed `onnxruntime-node` version, verifies the
download against PyPI's SHA-256, and copies the CUDA execution provider libraries into every local
`onnxruntime-node` copy (the top-level one and the one nested under `@huggingface/transformers`).

It then creates an `InferenceSession` with `executionProviders: ['cuda']`, so the command fails with ONNX
Runtime's own error if the provider does not load instead of silently running on CPU.

Requirements: CUDA 12.8+ and cuDNN 9.x on `LD_LIBRARY_PATH`, or a PyTorch installation built for the same
CUDA major version. `npm ci` recreates `node_modules`, so re-run `npm run setup:cuda` after any install.

Installing the provider does not make the app use it. Launch with the variable set, or the runtime stays on
CPU; if the provider then fails to load, transcription still starts on CPU and says so in Settings → Live AI.

```bash
BSP_WHISPER_DEVICE=cuda npm start
```

Verify an existing installation without downloading anything:

```bash
npm run setup:cuda -- --check
```

The default install stays CPU-only and unchanged: no CUDA library is downloaded unless you run the script.

The evidence to capture on a real GPU machine is laid out in [`docs/cuda-ep-verification.md`](docs/cuda-ep-verification.md).

---

## 🛠️ Building Installers

```bash
# Apple Silicon Mac (arm64)
npm run build:mac

# Intel Mac (x64)
npm run build:mac:intel

# Universal Mac (arm64 + x64)
npm run build:mac:universal

# Windows Installer (NSIS .exe)
npm run build:win

# Linux Installer (.AppImage / .deb)
npm run build:linux
```

All generated binaries land in the `release/` directory.

---

## ✅ Automated Verification

Run the full end-to-end verification suite across bibles, fonts, media, slide parity, and live scripture parsing:

```bash
npm run verify:all
```

| Verification Script | Description |
|---|---|
| `npm run typecheck` | Full TypeScript type check (`tsc --noEmit`) |
| `npm run verify:bibles` | Verifies 66-book canon and licensing compliance |
| `npm run verify:media` | Validates media library indexing & Range requests |
| `npm run verify:slide-parity` | Validates 27 editable slide properties against reference engine |
| `npm run test:live-scripture` | Validates spoken & written scripture parsing fixtures |
| `npm run verify:remote-auth` | Boots the local server and proves the phone remote, browser output and REST API refuse a client without the session token |
| `npm run verify:display-all` | Full display pipeline & window architecture check |

---

## 📜 License

Bible Song Pro Studio is open-source software licensed under the **GPL-3.0-or-later** license. Created by **Johnson Olakotan**.
