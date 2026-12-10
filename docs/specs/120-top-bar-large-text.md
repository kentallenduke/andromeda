# 120 Top bar follows Large Text

## Goal

The user asked for the top bar's highlights to grow with Large Text (2026-12-09): with the Focus chip's lamp grown
to its neighbors' size, its 24px-tall bubble left no room for the progress ring. Googlebook's desktop status bar is
36dp tall with 24sp chips: the chips scale with the font, the bar only grows when a chip needs it.

1. Every top bar highlight (the painted pill inside a panel button's 6px top and bottom transparent borders, in the
   main bar and the secondary bar, in every session mode) is at least 24sp tall: `1.636em` of the panel font, 24px at
   the default text size and font.
2. The bar is at least 36px tall and grows to the highlight plus its 12px of borders: 36px at text scale 1, 42px at
   1.25, 48px at 1.5. At text scale 1 the bar, its buttons and every highlight are pixel-identical to before, at
   display scale 1, 1.667 and 2, in user, lock and gdm modes.
3. Everything placed from the bar's height follows it: work area and struts (maximized windows start below the bar),
   hot corners, lock and login screen layout, startup chrome, the updater, the secondary bar, the media title cap and
   the screen capture toolbar. Nothing hard-codes 36 for the bar.

## Check

Nested shells and probes at text scale 1, 1.25 and 1.5, display scale 1, 1.667 and 2, in user, lock (unlock-dialog)
and gdm modes: bar height, highlight height, a maximized window's top edge equal to the bar's bottom, no
allocation warnings or relayout stalls in the logs. `tools/probe/select.sh` on a broad selection.

## Rev 2 (2026-12-10): share and update pills fill the bar

Below text scale 1, `1.636em` is under 24px (18px at 0.75), so the Swoop Share chips (nearby, receive, send) and the
update chip drew shorter pills than the bar's other highlights. Their pill now fills the bar between 6px top and
bottom margins, like the setup pill (spec 29 Rev 18), and keeps the `1.636em` minimum, so it is 24px in the 36px bar
and grows with Large Text. At text scale 1 and above nothing changes. The Quick Share and updater probes check that the
pill is the bar height minus 12px.

## Rev 3 (2026-12-10): one-icon highlights stay round

With Large Text, a one-icon top bar highlight stays at least as wide as it is tall, while AXB35 Power and Focus keep their pills.
