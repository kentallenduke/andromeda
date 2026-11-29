# 70 — All Andromeda text follows Large Text

Rev 1 (2026-11-18). User: "do the rest of the px fonts too" (after 32 Rev 37 moved widget text to `pt`).

## Problem
St applies `text-scaling-factor` (Settings → Accessibility → Large Text) to `pt` and `em` font
sizes, not to `px` ones. About 190 `font-size: Npx` rules in `stylesheet.css` outside the widgets
(top bar, Quick Settings, notifications, calendar, media, drawer and search, taskbar and previews,
quick switch, desk switcher and desk menus, Tote, clipboard, lock screen, bouncer, login, Wi-Fi /
end-session / Quick Share / Andromeda dialogs, Magic Pointer, Phone Link, tray, Focus page, details
pages) keep their size under Large Text, while stock text around them grows. Spec 29 Rev 4 (setup)
and 32 Rev 37 (widgets) fixed their parts.

## Rules
- **Units.** Every remaining `font-size: Npx` in `stylesheet.css` (and the copy in
  `tools/andromeda-test/` if it has one) becomes `0.75 × N pt`, keeping at most two decimals
  (13px → 9.75pt). St maps 1 pt to 4/3 px at text scale 1, so text 1 looks exactly as before.
  Inline styles set from JS follow the same rule.
- **Display text keeps its size.** Text sized from a screen or a drawn graphic, not read as body
  text, stays as it is: the lock screen's large clock (`lib/lockCurtain.js`, sized from the
  monitor), and any other readout fitted to a fixed graphic. List each exception in the commit.
- **Line heights.** Absolute Pango line heights set from JS (`features/wifiDialog.js`,
  `features/endSessionDialog.js`, `features/magicPointerSetup.js`, `features/phone/panel.js`) follow
  29 Rev 4: derive them from the label's font after St's restyle (ratio to the text-1 size), apply
  the buffer scale, reapply on `style-changed`. CSS `line-height`/fixed `height` next to text that
  now grows is checked the same way.
- **Fixed chrome keeps its size, text fits.** The 36 dp top bar, its 24 dp chips, the taskbar,
  QS tiles, the 672×340 calendar, the 400×200 media card, the bouncer keypad and other surfaces with
  a designed fixed size keep that size. Inside them, text must not overflow or clip mid-glyph:
  single-line labels ellipsize, wrapped labels end with an ellipsis after their last whole line, and
  optional rows drop. Lists, menus, dialogs and scrolling surfaces grow rows from the label's
  preferred size instead (AGENTS.md: sizes that hold text come from the label's preferred size).
- **Never** size or restyle from `notify::width`/allocation; measure in preferred-size/allocate and
  defer visibility or style changes to an idle (AGENTS.md).

## Tests
- Unit tests that assert `px` font strings move to the new values; all pass.
- Probe: a `largeTextSurfaces` step (own module under `tools/probe/`) that runs when the text scale
  is not 1, opens each surface above that the headless probe can open, and asserts every mapped
  `St.Label` lies inside its surface (1 px) and has no layout wider than its allocation without
  ellipsize (compare both in the same coordinate space: Pango pixel sizes are in the text's
  resource scale). Full probe at `PROBE_TEXT_SCALE=1.5` and `1.25` at 1.667, plus text 1 at 1,
  1.667 and 2: no new failures against master.
- Nested at 2560×1600 @1.667, text 1 / 1.5: top bar, QS, calendar, notifications, drawer, taskbar
  preview, lock screen. Text 1 matches master.

## Amendment (nested check, 2026-11-18)
At 2560×1600 @1.667, text 1.5, everything fits, but two surfaces read poorly:
- **QS tiles.** Nearly every title ellipsized ("Power …", "Dark th…", "Quick S…", "Keep a…") while
  Do Not Disturb wraps to two lines. When a tile drops its subtitle, its title may wrap to two lines
  at word boundaries (as Do Not Disturb already does) before it ellipsizes; a single word that does
  not fit still ellipsizes.
- **Notification banners and rows.** The title was cut ("Large Text c…") while "System · now" kept
  its width. The title keeps its natural width first; the source and time shrink or ellipsize
  before it, and the title ellipsizes only when it alone exceeds the row.

## Amendment (marquee supersedes wrapping, 2026-11-18)
Spec 01's tile label marquee (Googlebook TileLabel: one line, 32 dp trailing fade, scrolls once)
landed on master after the amendment above. The user chose the marquee at every text size:
- **QS tile titles and subtitles** keep the 01 marquee at Large Text: one line, no ellipsis, no
  two-line wrap. This replaces the QS bullet above. Do Not Disturb keeps its own two-line title (01).
- **Optional rows still drop.** At Large Text, when the title and subtitle together exceed the 56 dp
  tile body, the subtitle hides and the title centers (`_fitTileSubtitle`); at text 1 nothing changes.
  The marquee follows the label's `visible`.
- **Media pill** keeps its hover marquee and 12 dp fade at Large Text instead of ellipsizing; its
  box still clamps the title to the 36 dp bar.
- `largeTextSurfaces` treats a label inside a `LabelMarquee` whose fade is enabled as fitting: the
  clip and fade are the overflow treatment, not an ellipsis.
- The Quick Share page fonts added on master (spec 59) move to pt like the rest.
