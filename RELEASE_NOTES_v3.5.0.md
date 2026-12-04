✨ Major Features & Highlights:

📖 1. Bible Reading, Import & Book-Name Autocomplete
- Book Names While You Type: The desk and the phone remote now suggest book names as a reference is typed, and the remote lists the books a part-typed name could become. On the phone the box draws the desk's faint preview of the book being typed and takes it on Space, waits for a third letter before completing ("am", "he" and "is" are words as often as they are books), and the chip row stays down once one book is left.
- Dual Stays Dual From Live and the Queue: A verse projected from Live detection, from the queue, or from the row queue button now keeps the second translation when Dual is selected. It used to arrive single-versioned, because the Single/Dual choice lived in the Bible panel. Live also prefetches the comparison text for the candidates on screen, so a taken verse goes out complete in one pass instead of showing one column and gaining the second a moment later.
- Horizontal Dual Bible Layout: Two translations can sit side by side horizontally for comparison on the program surface.
- Scripture Auto-Shrink That Fits Both Axes: Verses are fitted to the width and the height of the frame together, with a readability warning when the fit has to shrink past a comfortable size.
- Translation Management & Robust Import: Translations can be managed in place, SQLite Bible translations import correctly, XML book names are read as names rather than numbers, and imported files are no longer orphaned.

💬 2. Crew Chat: The Media Team's Line to the Desk
- Crew Inbox on the Desk: The crew conversation is a dock panel of its own. Notes arrive from the phones with the files they attached, and the operator's verbs are Copy, which puts the text on the clipboard, and To Announce, which loads it into the Announce dock as if it had been typed there. A photo or clip is already in the Media library by the time the message is drawn, so it is cued like any other entry.
- One Thread, Both Ends: The desk replies to everyone it has connected or to one phone among them, and a reply carries the line it answers as a quote. Messages and attachments are kept on disk; nothing in the panel projects.
- Messages on the Phone: The remote page gains the same thread — replies, edits and attachments, a composer that says who a note goes to, and voice notes recorded there and played in their own bubble. Press the bar or drag along it to scrub, pull down to answer, and hold for the message's menu.
- Floating Crew Card: The thread is also a floating card over the console, with Media and Messages tabs, the desk's own replies on the right, and copy and edit on the bubble the pointer is over, so an operator does not have to keep a dock open to see it.

🎨 3. Theme Studio, Light Mode & Readability
- Readability Warnings on the Stage: The Theme Studio warns when the preview verse is set too small, names the cause, and reports the size the fit settled on.
- One Readability Pill Everywhere: The same warning and wording is shared between the dock and the studio, and its px value is formatted per locale.
- Light Mode on Theme Tokens: Light mode is drawn from the theme's own tokens rather than white washes, keeping contrast intact.
- Locale-Proof Studio Chrome: Theme Studio labels stay readable in every locale, the studio's bottom bar fits on one row, and stage style chips are written in theme ink.

✍️ 4. Fonts, Ticker & Media Playback
- System Font Detection: Installed fonts are detected and offered in the font pickers.
- Global Typing Font: One setting now governs the typing font for lyrics and inputs across the app.
- Smooth 60fps Ticker: The ticker renders at 60fps with a speed slider and a vertical roll mode.
- Media Fixes: Video playback and the volume slider were repaired, PowerPoint decks reveal line by line, and Windows 11 exit cleanup is handled.

🔄 5. Updates That Install Themselves
- Install From the App: The update banner's Download button used to open the release page. It now downloads through the builder feed and installs in place: a Windows or AppImage build restarts into the new version, and an unsigned Mac build gets the DMG in Downloads to drag across, with the banner saying so. The banner and the Settings row share one flow, and a two-hour poll catches a release published while the console is open.
- Smaller Windows Downloads: Differential updates are on, so a Windows update downloads the difference from the build already installed instead of the whole installer. The first update after this release is still a full download, because the build being replaced has no file to diff against.
- A Tag Builds a Draft: A `v*` tag builds every platform and uploads the installers and the update metadata those builds read to a draft release, whose body is this page — the same notes the app shows in its update dialog. A tag does not publish: the release stays a draft until it is published by hand, because going live is the one step a rerun cannot take back, and `/releases/latest` — the check every installed copy makes — cannot see a draft at all.

🎛️ 6. Audio Output & Service Session Polish
- Voice Notes on the Chat Output: A crew voice note plays to the output the chat is set to, never the program feed, and follows a monitor output chosen in Settings after launch rather than the one the desk had at startup. An output Chromium has not named yet is no longer invented, so both lists hold real devices only.
- Shared Service Naming: Service naming, renaming and the End confirmation are now consistent between the phone remote and the desktop.

🐞 Bugfixes & Stability Enhancements:
- Fixed Dual Mode in Live and the Queue: Detected, queued and row-queued verses kept only the primary translation even with Dual selected, and Live refetched the comparison text for every projection; both now carry the second translation through the same shared formatter.
- Fixed Voice Note Routing: A note recorded on a phone went to whatever output the desk had at startup, even after a different monitor output was chosen.
- Fixed Voice Note Scrubbing: The desk bar painted seeks the media never took, and the row reflowed under the pointer as the clock grew mid-drag; the bar's geometry is frozen at the press, the clock reserves its width, and only the newest seek lands.
- Fixed Phone Voice Clock: A note read as if it had been paused at the scrubbed time after the player moved on; each bubble now keeps its own duration and the clock returns to it with the bar.
- Fixed Floating Crew Button: The chat button no longer sits under the Crew dock.
- Fixed Remote Book Chips: The book shelf repaints when the translation changes and stays open after a name is picked.
- Fixed Scripture Overflow: Scripture is kept inside the frame when auto-shrink is off.
- Fixed Alert Crawl & Exit: Crawling alerts run at one reading speed and ease off screen instead of being cut.
- Fixed Window Shutdown: Closing the main window now closes every window and quits the app, including a prewarmed designer window that could previously survive as a second instance.
- Fixed Continuity in the Queue: A continuous ticker stays on air until it is stopped.
- Fixed Theme Studio Shortcuts: Shortcuts, selection and output stay in sync.

🧪 7. CI, Verification & Localization
- Release Guard on the Draft: A tag build now fails when the updater metadata is missing, instead of publishing installers no installed copy can update from. The guard checks the feed against what each runner built, and the uploaded installers by digest, so a replaced download is caught.
- Differential Update Guard: The guard requires the Windows blockmap and the size in `latest.yml` while differential updates are on, and requires neither when they are off.
- One macOS Feed: Both macOS jobs wrote `latest-mac.yml` into the same draft, so the release kept whichever finished last. Nothing reads that feed — macOS installs from the DMG — so it is dropped before the draft is checked, and the DMGs are held to the digests recorded for them.
- Crew Voice Check: `npm run verify:crew-voice` drives voice note scrubbing on both the desk card and the phone page.
- Bible Import in CI: `verify:all` now runs the Bible import check automatically.
- Real-App Exit Check on Windows: CI runs the real app on Windows and requires the process to exit (#24).
- Linux Install Without CUDA: `npm install` no longer dies on the unpublished CUDA tarball; the CUDA provider remains an explicit opt-in.
- Honest Headless Reporting: Display checks report a headless runner from one shared helper instead of passing a failed setup as a headless pass.
- Localization: Readability pill wording is shared across English, Spanish, French and Portuguese, and the new update controls are translated in all four. Crew chat is English-only for now.
