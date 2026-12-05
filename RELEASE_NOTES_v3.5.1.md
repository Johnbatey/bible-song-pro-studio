Bible Song Pro Studio 3.5.1 is a patch release for 3.5.0: the Bible panel reads
references through the same parser as the rest of the app, and the fixes below
came in with it.

📖 Bible References
- Chapter and Verse Ranges: A range typed in the reference box — "Ps 23-24", "John 3:16-4:2", "Eph 2:8-10" — now opens the passage where it starts instead of being searched for as text, and Enter sends the whole passage as one scene in reading order, from the service's own words rather than whatever chapter happened to be on screen.
- One Parser: The dock asks the service what was typed, so abbreviations, numbered books, translated book names and the separators a printed Bible uses behave the same in the panel as they do everywhere else in the app.

🔤 Bible Import
- EasyWorship .ewb Bibles: Bible plugins export as .ewb databases and import like any other translation.
- BibleShow .bib Libraries: .bib libraries are read with their own book order, and the displayed translation stays the one that was chosen.
- Numbered Bible Modules: Modules that carry their own book numbers are matched to the canon instead of being trusted by position.

🎛️ Program & Remote
- Logo Hold: The logo can be held over the program, clearing the other surfaces until it is released.
- Phone Pairing: The remote pairs to an address the phone can actually reach.

🐞 Fixes
- Bible Panel: The panel's rename and pinning edits had been committed with their blocks spliced into the wrong places, so the committed file stopped parsing; the blocks are back where they belong and the panel builds again.
- Bible Reference Highlighting: A passage's verses are selected in the same order they are typed, and a bare chapter opens with nothing selected rather than looking like a range.

The update installs itself on Windows and AppImage builds, as before; a Mac build hands over the DMG.
