# Changelog

All notable changes to Bible Song Pro Studio will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [3.5.1] - 2026-12-05

### Added
- **Bible Reference Ranges in the Dock**: The reference box opens a passage where it starts and Enter sends the whole of it as one scene in reading order — a chapter range like `Ps 23-24` or a range across the chapter break like `John 3:16-4:2` — with the verses taken from the service rather than from the chapter on screen.
- **EasyWorship .ewb Bible Import**: EasyWorship 6 and later Bible plugins import with their own abbreviation and language, and a plugin named after a bundled translation is kept beside it under its own id; the older encrypted binary `.ewb` is refused with a reason instead of being handed to the JSON parser.
- **Fast-Version Pins and Translation Rename**: The Bible bar keeps five translations in the operator's order, and Manage Translations renames a translation without touching its id, with Reset returning the file's own name.
- **Pairing Code in the Chat Card**: The crew card has a QR tab beside Media and Messages, drawing the same barcode and copyable link Settings shows and listing the other networks the machine is on, so a phone on a second network can pair from the conversation already on screen.

### Changed
- **One Reference Parser**: The dock asks the service what was typed, so abbreviations, numbered books, translated book names and the separators a printed Bible uses resolve the same way they do everywhere else, and a reference-shaped query no longer falls through to keyword search.
- **Phone Pairing Across Networks**: Pairing ranks the machine's interfaces, so a VPN, Docker or hypervisor adapter is never the address handed to the phone, and Settings lists the other networks the machine is on.

### Fixed
- **Fixed Book Resolution in Imported Libraries**: A reference resolves by the library's own name for a book, then by any name that still means it, and only then by position, so `Psalms 23` no longer reads Nehemiah 23 from an imported NIV and an English alias is no longer mapped by position through a short book list.
- **Fixed BibleShow .bib Import in the App**: The `.bib` reader loads as a module, so the import works inside the app and not only under Node; language tables that give two books one name keep both books, and an imported copy is labelled by its abbreviation on the stage, the phone and the audience display alike.
- **Fixed the Logo Hold Silencing the Program**: A held logo no longer silences a playing media scene; the sound keeps playing and follows mute, transport, volume and output routing, including a YouTube scene's player.
- **Fixed Phone Pairing Staleness**: The pairing barcode is re-read when Settings opens and while it stays up, instead of being read once at launch.
- **Fixed the On-Device Model Cache**: A truncated or locked model file is cleared and the download retried instead of failing with EPERM (#38) until the app is reinstalled, and the failure text names the folder and the way back.
- **Fixed the Bible Panel Build**: The version-pin and rename edits had been committed with their blocks spliced into other components, so the committed panel did not parse; the blocks are back where they belong and the version-pins harness passes.

---

## [3.5.0] - 2026-12-04

### Added
- **Bible Book-Name Autocomplete**: The desk and phone remote suggest book names while a reference is typed, and the remote lists the books a part-typed name could become.
- **Horizontal Dual Bible Layout**: Two translations can be shown side by side horizontally on the program surface.
- **Scripture Auto-Shrink and Readability Warning**: Verses fit both the width and height of the frame, and the Theme Studio and dock warn when the fit shrinks past a readable size, naming the cause and the resulting px value.
- **System Font Detection and Global Typing Font**: Installed fonts are detected for the font pickers, and one global setting governs the typing font for lyrics and inputs.
- **Vertical Roll Ticker**: The ticker gains a vertical roll mode alongside its 60fps smooth rendering and speed slider, and a continuous ticker stays on air until it is stopped.
- **Translation Management**: Bible translations can be managed in place, and SQLite Bible translations import correctly.
- **Remote Book-Name Completion**: The phone's search box previews the book being typed and takes it on Space, waits for a third letter before completing, and the chip row stays down once one book is left.
- **Crew Chat Inbox on the Desk**: The crew conversation is a dock panel with Copy and To Announce, and replies go to everyone connected or to one phone, quoting the line they answer.
- **Floating Crew Card**: The same thread as a floating card over the console, with Media and Messages tabs and copy and edit on the bubble under the pointer.
- **Crew Messages on the Phone**: The remote page carries the thread with replies, edits, attachments and voice notes that can be scrubbed.
- **In-App Update Install**: The update banner and the Settings row download the new release and restart into it on Windows and AppImage, while an unsigned Mac build is pointed at the DMG in Downloads.

### Changed
- **Differential Windows Updates**: Windows updates download the difference from the installed build instead of the whole installer; the first update after 3.5.0 is still a full download.
- **Shared Service Naming**: Service naming, renaming and the End confirmation now behave the same on the phone remote and the desktop.
- **Light Mode on Theme Tokens**: Light mode is drawn from the theme's own tokens instead of white washes.
- **Theme Studio Chrome**: Labels remain readable in every locale, the studio bottom bar fits on one row, and stage style chips are written in theme ink.
- **Alert Crawl Speed**: Crawling alerts run at one reading speed and ease off screen instead of being cut.
- **Multilingual Localization Update**: Readability pill wording is shared across English (`en`), Spanish (`es`), French (`fr`) and Portuguese (`pt`), and the new update controls are translated. Crew chat is English-only for now.
- **Tag-Driven Releases**: A `v*` tag builds every platform and uploads the installers and the update metadata those builds read to a draft release, taking `RELEASE_NOTES_vX.Y.Z.md` as the body the update dialog shows; publishing that draft is now a manual step, so a tag cannot take a release live by itself.
- **Release Guard on Uploaded Files**: A tag build fails when the updater metadata is missing, and the uploaded installers are checked against the feed and by digest, so a replaced download is caught.
- **Verification & CI Hardening**: `verify:all` now runs the Bible import check; CI runs the real app on Windows and requires the process to exit (#24); `npm install` no longer fails on the unpublished CUDA tarball, with the CUDA provider staying an explicit opt-in; and display checks report a headless runner from one shared helper instead of passing a failed setup as a headless pass.

### Fixed
- **Fixed Dual Mode From Live and the Queue**: Verses projected from Live detection or the queue kept only the primary translation even with Dual selected; they now carry the second translation, and Live prefetches comparison text so a taken verse goes out complete in one pass.
- **Fixed Voice Note Routing**: A crew voice note follows the output chosen in Settings after launch and never goes to the program feed.
- **Fixed Voice Note Scrubbing**: The desk bar keeps still at the press, and a seek waits for the note's data so only the newest one lands.
- **Fixed Phone Voice Clock**: A note's clock returns to its own duration when the player moves on instead of staying at the scrubbed time.
- **Fixed Floating Crew Button**: The chat button no longer sits under the Crew dock.
- **Fixed Bible Import Edge Cases**: XML book names are read as names rather than numbers, and imported Bible files are no longer orphaned.
- **Fixed Remote Book Shelf**: Book chips repaint when the translation changes and stay open after a name is picked.
- **Fixed Scripture Overflow**: Scripture is kept inside the frame when auto-shrink is off.
- **Fixed Media Playback**: Video playback and the volume slider were repaired, and PowerPoint decks now reveal line by line.
- **Fixed Window Shutdown**: Closing the main window closes every window and quits the app, including a prewarmed designer window that could survive as a second instance.
- **Fixed Windows 11 Exit Cleanup**: The app now exits cleanly on Windows 11.

---

## [3.4.0] - 2026-09-26

### Added
- **Theme Studio & Pro Theme Engine Upgrade**: Complete visual redesign of Theme Studio console with real-time live preview rendering, typography controls (font family, line height, letter spacing, transform, alignment), glassmorphism backdrop blur, opacity, stroke customization, zero-width borders, corner radii, and shadow/glow effects.
- **Interactive Drag-Scrubbing Controls**: Drag left/right on numerical input labels and sliders across Theme Studio, Stage Designer Inspector (X, Y Position, Width, Height), and Studio Sliders to scrub values smoothly in real time (hold Shift for 5x speed) or click to type exact values up to 5000px.
- **Pro Slide Editor & Stage Designer Enhancements**: Visual slide designer with precision grid snapping, dynamic alignment guides, vector shape layers (rectangles, rounded cards, circles, ellipses, stars, triangles), multi-zone stage layout designer (clock, speaker timers, next slide preview, chord notes, message banners), and dockable popout windows.
- **DAW-Grade Audio DSP & Studio FX Engine**: Real-time Zoom/Meet-grade adaptive spectral noise suppression, Web Audio DSP filter nodes, real-time Voice Activity Detection (VAD) badge, dual L/R stereo VU meters, post-DSP headphone monitoring with de-zippering automation, mic hot-swapping, preamp gain controls, and bypass mode.
- **Multi-Feed NDI Broadcast Output & Media Engine**: Multi-feed NDI engine supporting dedicated Lower-Third isolation feeds and Full-Screen program feeds for OBS Studio, vMix, and Tricaster. Added media aspect ratio transforms (Fit to Screen, Fill, Stretch to Fit, Center Crop) and custom Standby Screen Cover media loops.
- **Service Setlist Manager & Online Lyrics Search Engine**: Built-in setlist creation, saving, loading, importing, and exporting. Integrated online lyrics search modal supporting instant lyric fetching and library import. Added automatic online song & Bible recovery for missing setlist assets.
- **Fluid 120fps Animated Queue**: Smooth drag-and-drop reordering, title truncation, hover action buttons, and direct queueing of Bibles, songs, media, announcements, and notes.
- **Program Surface Chrome Bar & Shortcuts**: Moved Cut & Fade transition buttons directly onto Program display chrome bar for instantaneous operator access. Added smooth 60fps crossfades and global hotkeys (`Space`, `Esc`, `F5`, `Ctrl+F`).
- **Comprehensive Vitest Unit Test Suite**: 61 tests across 11 test suites validating IPC protocol registry, scripture detection, audio routing fallbacks, queue state, and display surface fields.
- **GitHub Actions CI/CD Integration**: Automated CI pipeline (`.github/workflows/ci.yml`) for automated linting, TypeScript typechecking, licensing compliance, and test suite execution on every push.

### Changed
- **Redesigned Settings Console Layout**: Overhauled Settings modal with clean tabbed section navigation, polished contrast, responsive input layouts, and zero text clipping.
- **Modular Main Process IPC Architecture**: Refactored Electron IPC handlers into decoupled modules (`bible-ipc.cjs`, `display-ipc.cjs`, `media-ipc.cjs`, `window-ipc.cjs`) backed by a safe IPC registry wrapper and structured error envelopes.
- **Multilingual Localization Update**: Fully updated translations across English (`en`), Spanish (`es`), French (`fr`), and Portuguese (`pt`) for all new 3.4.0 features and controls.

### Fixed
- **Fixed Text & Song Importing Issues**: Resolved issue where imported text files appeared as "untitled" or failed to index for hymn number searches.
- **Fixed Song & Bible Setlist Missing Asset Crashes**: Prevented setlist load failures when referenced Bibles or songs are missing from local library.
- **Fixed Audio Device Sink Disconnection Edge Cases**: Ensured audio playback automatically resumes on default output if a custom audio device target becomes unavailable.
- **Fixed Input Field Dragging & Focus Errors**: Corrected mouse drag handling on numerical input labels in Stage Designer and Theme Studio to prevent unwanted text selection or focus traps.
- **Fixed Startup Blank Window & Taskbar Focus**: Added resilient Zustand hydration fallbacks and multi-tick focus handoff across macOS, Windows, and Linux.

---

## [3.3.0] - 2026-09-05

### Added
- **Bible Grid Picker / Quick Navigation Matrix**: Fast 3-step scripture selection matrix (Books → Chapters → Verses) with comprehensive book abbreviations across English, French, Spanish, and Portuguese.
- **Old Testament & New Testament Distinct Styling**: Warm parchment/amber palette for Old Testament and cool lavender/indigo palette for New Testament.
- **Dynamic Light & Dark Theme Adaptations**: Automatic, high-contrast palette adaptations for light theme.
- **Live Scripture Auto-Sync**: Automatically syncs speech-detected scripture into the Bible panel with focus on live verse.
- **Top-Level App Error Boundary & Self-Recovery**: Protects against unexpected startup crashes with 1-click reload and recovery options.

### Fixed
- **Windows Startup Blank White Screen**: Added resilient Zustand store hydration and merge fallbacks to prevent corrupted AppData cache crashes.
- **Settings UI Input Layouts**: Fixed crushed text boxes and broken styling on Hotkeys, Send Feedback, Deepgram API key, and NDI Source Name inputs.
- **Dark Window Creation**: Ensured main window background color consistently initializes with `#0C0B0B` dark booth palette to eliminate white flashes.
