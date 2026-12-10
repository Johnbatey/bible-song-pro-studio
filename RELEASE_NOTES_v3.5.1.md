Bible Song Pro Studio 3.5.1 is a patch release for 3.5.0. The Bible dock now
reads references through the same parser as the rest of the app, imports widen,
and the fixes below came in with it.

📖 Bible References
- Chapter and Verse Ranges: A range typed in the reference box opens the passage where it starts instead of being searched for as text, and Enter sends the whole passage as one scene in reading order — "Ps 23-24" reads both Psalms, "John 3:16-4:2" starts at verse 16 and ends where it was told to.
- One Parser: The dock asks the service what was typed, so abbreviations, numbered books, translated book names and the separators a printed Bible uses behave the same in the panel as they do everywhere else.
- Correct Book Resolution: A reference resolves by the library's own name for a book, then by any name that still means it, and only then by position, so "Psalms 23" in an imported NIV no longer reads Nehemiah 23.
- Faithful Highlighting: A passage's verses are selected in the order they are typed, and a bare chapter opens with nothing selected rather than looking like a range.

🔤 Bible Import
- EasyWorship .ewb Bibles: EasyWorship 6 and later Bible plugins import with their own abbreviation and language, and a plugin named after a bundled translation is kept beside it under its own id. The older encrypted binary .ewb is refused with a reason.
- BibleShow .bib Libraries: .bib libraries import inside the app as well as under Node, keep their own book order and abbreviation, and keep the second of two books a language table gives one name.
- One Label Everywhere: An imported copy shows its abbreviation on the stage, the phone and the audience display, instead of its id on two of them and the abbreviation on the third.

🎚️ Bible Panel
- Fast-Version Pins and Rename: The bar keeps five translations in the operator's order, and Manage Translations renames a translation without touching its id, with Reset returning the file's own name.
- Panel Build: The pin and rename edits had been committed with their blocks spliced into other components, so the committed panel did not parse; the blocks are back where they belong.

🎛️ Program & Remote
- Logo Hold: LOGO holds the logo over the program, keeping scenes and alerts waiting behind it and off the feeds until it is lifted; the theme's motion background keeps playing.
- Sound Through the Hold: A held logo no longer silences a playing media scene — the audio follows mute, transport, volume and output routing, including a YouTube scene's player.
- Phone Pairing: The barcode ranks the machine's interfaces, so a VPN, Docker or hypervisor adapter is never the address handed to the phone, and Settings re-reads the status and lists the other networks the machine is on.
- Pairing in the Chat Card: The crew card has a QR tab beside Media and Messages with the same barcode and copyable link Settings shows, and the other networks the machine is on listed under it, so the team can pair a phone without leaving the conversation.

🐞 Fixes
- On-Device Models: A truncated or locked model download is cleared and retried instead of failing with EPERM (#38) until the app is reinstalled, and the message names the folder and the way back.

The update installs itself on Windows and AppImage builds, as before; a Mac build hands over the DMG.
