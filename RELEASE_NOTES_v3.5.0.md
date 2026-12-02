✨ Major Features & Highlights:

📖 1. Bible Reading, Import & Book-Name Autocomplete
- Book Names While You Type: The desk and the phone remote now suggest book names as a reference is typed, and the remote lists the books a part-typed name could become.
- Horizontal Dual Bible Layout: Two translations can sit side by side horizontally for comparison on the program surface.
- Scripture Auto-Shrink That Fits Both Axes: Verses are fitted to the width and the height of the frame together, with a readability warning when the fit has to shrink past a comfortable size.
- Translation Management & Robust Import: Translations can be managed in place, SQLite Bible translations import correctly, XML book names are read as names rather than numbers, and imported files are no longer orphaned.

🎨 2. Theme Studio, Light Mode & Readability
- Readability Warnings on the Stage: The Theme Studio warns when the preview verse is set too small, names the cause, and reports the size the fit settled on.
- One Readability Pill Everywhere: The same warning and wording is shared between the dock and the studio, and its px value is formatted per locale.
- Light Mode on Theme Tokens: Light mode is drawn from the theme's own tokens rather than white washes, keeping contrast intact.
- Locale-Proof Studio Chrome: Theme Studio labels stay readable in every locale, the studio's bottom bar fits on one row, and stage style chips are written in theme ink.

✍️ 3. Fonts, Ticker & Media Playback
- System Font Detection: Installed fonts are detected and offered in the font pickers.
- Global Typing Font: One setting now governs the typing font for lyrics and inputs across the app.
- Smooth 60fps Ticker: The ticker renders at 60fps with a speed slider and a vertical roll mode.
- Media Fixes: Video playback and the volume slider were repaired, PowerPoint decks reveal line by line, and Windows 11 exit cleanup is handled.

🎛️ 4. Audio Output & Service Session Polish
- Shared Service Naming: Service naming, renaming and the End confirmation are now consistent between the phone remote and the desktop.

🐞 Bugfixes & Stability Enhancements:
- Fixed Remote Book Chips: The book shelf repaints when the translation changes and stays open after a name is picked.
- Fixed Scripture Overflow: Scripture is kept inside the frame when auto-shrink is off.
- Fixed Alert Crawl & Exit: Crawling alerts run at one reading speed and ease off screen instead of being cut.
- Fixed Window Shutdown: Closing the main window now closes every window and quits the app, including a prewarmed designer window that could previously survive as a second instance.
- Fixed Continuity in the Queue: A continuous ticker stays on air until it is stopped.
- Fixed Theme Studio Shortcuts: Shortcuts, selection and output stay in sync.

🧪 5. CI, Verification & Localization
- Bible Import in CI: `verify:all` now runs the Bible import check automatically.
- Real-App Exit Check on Windows: CI runs the real app on Windows and requires the process to exit (#24).
- Linux Install Without CUDA: `npm install` no longer dies on the unpublished CUDA tarball; the CUDA provider remains an explicit opt-in.
- Honest Headless Reporting: Display checks report a headless runner from one shared helper instead of passing a failed setup as a headless pass.
- Localization: Readability pill wording is shared across English, Spanish, French and Portuguese, with the other new 3.5.0 controls translated.
