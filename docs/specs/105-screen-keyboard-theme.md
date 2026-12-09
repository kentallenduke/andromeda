# 105 — Screen keyboard in Andromeda's colors

User request (2026-11-30): the stock GNOME 51 on-screen keyboard is a flat dark-gray panel in both
light and dark, with no wallpaper colors, so it doesn't match the rest of Andromeda. The user reviewed
three mockups (docked Gboard-style, docked pill keys, floating panel) and picked **A, docked, like
Gboard**, with rounded top corners on the panel. Swipe typing was discussed and is **not** part of
this spec.

The look follows Android's Material You keyboard (public Gboard screenshots, Material 3 color roles):
a tinted panel, light letter keys, tinted function keys, and the accent only for a key that is on.

## Scope
- Restyle the stock keyboard (`resource:///org/gnome/shell/ui/keyboard.js`): the panel, the keys, the
  word-suggestion strip, the long-press accent popup and the emoji panel's keys. GNOME's layouts, key
  sizes, behavior, height (a third of a landscape monitor) and gestures don't change.
- Wherever the keyboard can open: the session, the lock screen and the login screen.
- No settings key and no prefs row: always on, like the other color work.
- Not in scope: swipe typing, a floating mode, new keys or a new suggestion strip, the keyboard's
  height or layout, and the screen keyboard Quick Settings tile.

## Colors
Use the roles of Andromeda's current scheme (`features/dynamicColor.js`, the same `c` roles map and
`layer()`/`rgba()` helpers the other rule builders use), from the light or the dark scheme to match
the shell's color scheme.

| Part | Light | Dark |
| --- | --- | --- |
| Panel (`#keyboard`) | surfaceContainer | surfaceContainer |
| Letter keys and space (`.keyboard-key`) | surfaceContainerLowest | surfaceBright |
| Letter key hover | primaryContainer at 16% over the key | same |
| Letter key pressed (`:active`, `:checked`) | surfaceContainerHighest | onSurface at 10% over the key |
| Function keys (`.keyboard-key.default-key`: Shift, Backspace, Enter, ?123/ABC, emoji, layout, hide) | secondaryContainer | secondaryContainer |
| Function key labels and icons | onSecondaryContainer | onSecondaryContainer |
| Function key hover / pressed | onSecondaryContainer at 8% / 10% over secondaryContainer | same |
| Key that is on (Shift on, Caps Lock `:latched`, the emoji panel's current category `:latched`) | primary, label onPrimary | same |
| Key that is on, hover / pressed | onPrimary at 8% / 12% over primary | same |
| Letter key labels | onSurface | onSurface |
| Keyboard focus ring (any key) | `inset 0 0 0 2px` primary, fill unchanged | same |

Enter uses the function key colors, as on Android. It is not accent-filled.

## Shape
- **Panel:** `border-radius: 28px 28px 0 0` (the radius of Andromeda's other sheets). It stays full
  width and docked to the bottom edge. Whatever is behind it shows through the two corners. Remove
  the stock 1 px inset top highlight (`box-shadow: none`).
- **Keys:** `border-radius: 12px`, no shadow (`box-shadow: none`), no border. Gaps stay the stock
  ones.
- **Labels:** letter keys use the regular weight (400) instead of stock bold; function key text
  (?123, ABC, =/<) uses medium (500). Font size and icon size stay stock.

## Shift on (one-shot)
Stock GNOME marks only Caps Lock (`:latched`). A single Shift switches to the `shift` level page
without marking its Shift keys. Android paints Shift as on in both cases, so Andromeda does too.

- New feature `features/screenKeyboard.js` (`ScreenKeyboardFeature`), listed in `extension.js` with
  modes `['user', 'unlock-dialog', 'gdm']` and no settings key.
- In `enable()`, patch `Keyboard.prototype._setActiveLevel` (exported by `ui/keyboard.js`). The
  override calls the original first. Then, if the feature is on, it removes the style class
  `andromeda-osk-shift-on` from the Shift keys of every layer in `this._layers` and adds it to
  `this._currentPage.shiftKeys[i].keyButton` when the active level is `'shift'`.
- Once the feature is off, the override only calls the original (stock code may still hold it).
- In `disable()`, restore the original method and remove the class from the current keyboard's keys
  (`Main.keyboard._keyboard`, when it exists and isn't disposed).
- `.andromeda-osk-shift-on` gets the "key that is on" colors above, including hover and pressed.

## Word suggestions (`.word-suggestions`)
The strip appears only when the input method offers words. Text is onSurface at the regular weight
(400) instead of stock bold. Buttons are pills (`border-radius: 999px`) with a transparent fill,
onSurface at 8% on hover and 12% when pressed, and the primary focus ring.

## Long-press accent popup (`.keyboard-subkeys-boxpointer`)
- The popup surface is the letter key color (surfaceContainerLowest light, surfaceBright dark), with
  a 1 px outlineVariant border.
- The popup's keys are transparent with onSurface labels. The key under the finger (hover or
  pressed) is primary with an onPrimary label.
- The stock rule already sets `-arrow-background-color`. Change only its value and the
  border color. Then check the popup screenshot for square corners behind the round popup (AGENTS.md
  gotcha). If they show, report it instead of working around it.

## Emoji panel
The emoji grid keys stay transparent (stock `.emoji-page .keyboard-key`). The bottom row
(categories, ABC) uses the function key colors, and the current category uses the "key that is on"
colors through `:latched`.

## Where the rules live
- **Dynamic color on:** a new `screenKeyboardRules(c, scheme)` in `features/dynamicColor.js`,
  added to the generated extension stylesheet next to the other rule builders, for light and dark.
  Its selectors must outrank the stock theme's (`#keyboard`, `.keyboard-key...`, including the
  stock `:focus`, `:active:hover`, `:checked:active` combinations). Check every stock state
  combination in the stock theme CSS and cover the ones that would otherwise show a stock gray.
- **Dynamic color off:** static fallback rules in `stylesheet.css`, scoped under
  `.andromeda-static-light` and `.andromeda-static-dark` like the other static fallbacks, with the
  same roles computed from the Google Blue (#4285f4) TonalSpot scheme. Generate the hex values with
  the vendored `lib/material-color-utilities`. Don't type them by hand.
- Confirm the keyboard actor is under the actor that carries `andromeda-runtime` /
  `andromeda-static-*` (Main.layoutManager.keyboardBox in uiGroup), so the scoped rules match.

## Display scale and Large Text
CSS only, in logical px. St scales it at 1, 1.667 and 2. Label sizes stay em-based, so Large Text
grows them as in stock. The patch sets no sizes.

## Testing
- Unit: a pure test for `screenKeyboardRules` (both schemes produce the listed roles for the panel,
  letter key, function key, latched and `.andromeda-osk-shift-on`), plus the Shift-on class logic
  against a stub keyboard with `_layers` / `_currentPage`.
- Probe: a step `screen-keyboard-theme` that turns `org.gnome.desktop.a11y.applications
  screen-keyboard-enabled` on through the probe's keyfile settings (never gsettings), opens the
  keyboard on the primary monitor, and checks the following:
  - `#keyboard`'s theme node background equals surfaceContainer and its top corner radius is 28.
  - A letter key's background equals the letter key role.
  - Shift (`.default-key`) equals secondaryContainer.
  - After switching to the shift level, the Shift keys carry `andromeda-osk-shift-on`.
  - Switching back removes the class.
  - Disabling the feature restores `_setActiveLevel` and leaves no class.

  Open the keyboard with completion suppressed for the styling check so Typing Booster cannot
  write back a stale copy of the isolated settings keyfile. Close the keyboard and restore the
  keyboard setting. Wait for palette and GTK reloads before capturing the color scheme and on
  both sides of restoring it. Under `PROBE_MODE=shots`, save the open keyboard in light and dark,
  and the accent popup. Add the step and the feature file to `tools/probe/coverage.json`.
- Check at `PROBE_SCALE=1|1.6666667|2 MONITOR=2560x1600`.
