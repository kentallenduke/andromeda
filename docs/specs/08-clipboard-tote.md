# 08 Clipboard and Tote restyle

Boards: "clipboard (Googlebook style)", "tote (Googlebook style)".
Files: `features/clipboard.js`, `features/tote.js`, `stylesheet.css`. Behavior unchanged;
look only.

Both popups use the README popup shadow, drawn by `lib/softShadow.js` because St truncates `box-shadow` at the blur radius.
Both popups: panel (376, radius 36, padding 14 16 16, shadow). Header row 36: spacer 36 ·
centered title 17 600 · 36 circle action button at the end.

## Clipboard
- Header action: settings gear (opens the extension's clipboard settings).
- Subtitle 12 centered: "Select an item to paste it · Super+C", 16 below.
- Items: grouped cards (min 72, outer 28 / inner 4, gap 2), padding 12 8 12 20.
  Newest item: accent fill, onPrimary text, plus a "Ctrl+V" chip (11 600, padding 2 8,
  radius 9, white 22%). Text items: up to 2 lines. Images: preview flex, 96 tall, radius 16.
  Each item: × button 36 circle at the end.
- Footer: full-width "Clear all" pill 40 tall, radius 20, tile color, 12 above.
- Panel and Super+C popups keep the header/footer fixed and scroll overflowing items with an overlay scrollbar within the opening monitor's work area; keyboard focus stays visible.

## Tote
- Files integration installs Pin to Tote and Unpin from Tote together; user-session enable refreshes recognized stale copies while preserving unrelated scripts.
- Header action: folder button → opens Files.
- Sections with 14 bold titles (padding 4/10 18 2): **Pinned files**, **Screen captures**,
  **Downloads**.
- File rows: grouped (56 tall, outer 20 / inner 0, gap 2), 24 file icon, name 14 500,
  pin button 44: pinned = accent square radius 12 with filled pin; unpinned = lighter circle
  radius 22 with outline pin.
- Screen captures: 3 thumbnails per row, 72 tall, gap 4, rounded as one group (outer 20,
  inner 4); recordings get a 32 dark circle play badge.
- Keep the existing empty-state prompt text.

## Rev 2 (2026-11-02): pinned clipboard items
The user wants clipboard items they pin to survive signing out (and reboots).
- Each clipboard item gets a pin button before its × button, styled like Tote's pin button
  (44: pinned = accent square radius 12 with a filled pin, onPrimary; unpinned = lighter
  circle radius 22 with an outline pin). Accessible names "Pin" / "Unpin". The newest item's
  accent row keeps the button readable (onPrimary outline pin on primary).
- Pinned items show first, under a 14 bold "Pinned" section title (Tote's section style),
  then the history under "Recent" (titles only when both groups are non-empty). Pinned
  items don't count toward the 5-item history limit; up to 25 pins (the pin button is
  insensitive with tooltip-free accessible description "25 pins at most" when full).
- Selecting a pinned item pastes it like any item and keeps it pinned (it may also appear
  in Recent; dedupe by hash: show it only in Pinned). "Clear all" clears Recent only; × on a
  pinned item unpins and removes it.
- Storage: `~/.local/share/andromeda/clipboard/pins.json` (`[{type, text?, mime?, uris?,
  file?, hash, pinnedAt}]`, newest first) with image bytes in
  `~/.local/share/andromeda/clipboard/<hash>.<ext>` (from the mime). Create the folder 0700
  and files 0600. Write atomically and async (`replace_contents_async` with a backup-free
  replace) after each pin change; never write unpinned history. Load once in enable() (async;
  the menu shows pins when loaded). Delete an image file when its pin goes away. A missing or
  corrupt file means no pins (log once, don't throw).
- File items keep their uris; if a pinned file no longer exists, show it dimmed with
  "Missing" and still allow unpin.
- Export a read-only accessor for spec 18 (Quick Insert): `getClipboardEntries()` returning
  `{pinned: [...], recent: [...]}` copies (no actors), and an
  `ignoreNextCopy(text)`/`ignoreNextCopy(mime, bytes)` hook so a temporary paste by
  `lib/insertText.js` doesn't enter the history.
- Probe: pin two items (text + image), disable/enable the feature, both come back from disk
  (in a temporary XDG_DATA_HOME, which the probe already has), unpin removes the image file,
  Clear all keeps pins, file mode is 0600.

## *Rev (2026-11-06)* Clipboard size limit (user request 2026-11-06)
The clipboard popup's history list is at most 420 tall, and past that it scrolls with a visible scrollbar like Quick Insert's. The existing work-area limit still applies when it's smaller.


## *Rev (2026-11-24)* Video thumbnails in Stash (user request 2026-11-24)

Screen recordings in Stash showed the icon theme's generic video icon (MoreWaita's orange
`video-mp4`): Stash only read thumbnails that already existed in the cache, and Nautilus makes
them only when someone browses the folder. Stash now makes the missing thumbnail itself.

- When a recent or pinned item has no valid thumbnail and is not an image Stash decodes itself,
  Stash asks `GnomeDesktop.DesktopThumbnailFactory` (`gi://GnomeDesktop?version=4.0`, size
  `LARGE`, one factory per enable) whether it `can_thumbnail(uri, mime, mtime)` and has no
  `has_valid_failed_thumbnail(uri, mtime)`. If so it calls `generate_thumbnail_async`, then
  `save_thumbnail_async` into the shared XDG cache (so Nautilus reuses it), and shows the pixbuf.
  On failure it calls `create_failed_thumbnail_async`, so a broken file is not retried, and keeps
  the icon. Tested: an mp4 screencast thumbnails in ~90 ms through the factory.
- This applies to any type the system thumbnailers handle (video, PDF, office), not only video,
  and goes through the existing thumbnail queue (`MAX_THUMBNAIL_REQUESTS`), the
  `_cancellable` and the record-identity check. Nothing blocks the main loop: async calls
  only, never `generate_thumbnail` or `lookup`-then-sync loads.
- Video items (`mime` starts with `video/`) keep the existing play badge (32 px
  `chromeos-tote-play`, unchanged) on the 112x72 "Screen captures" tiles. It used to follow the
  `recording` source type; it now follows the mime type, so any video gets it, on the thumbnail
  and on the icon fallback. Not on the 22/24 px tray and row icons.
- Until the thumbnail arrives the theme icon stays, then the tile updates in place through the
  existing refresh path.
