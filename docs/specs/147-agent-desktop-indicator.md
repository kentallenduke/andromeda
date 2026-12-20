# 147 A program is using your desktop

User (2026-12-17): "if an agent is taking over the desktop/computer, should we have an indicator that shows this?" They picked mockup A: "A is good, but if there are a lot of top bar items, make sure that it won't break this. The pill should ideally move to the left if items push it."
Mockups: https://claude.ai/artifact/CJQi4nfYFsGwyZxVfVuiSJ. For v54. Product questions were answered by fable-solver on 2026-12-17 (marked F).

This is a sign for programs that ask GNOME for control. It isn't protection against malware, and no text may suggest that it is.

## 1. What counts as control
Tested on GNOME 51.1 in a nested shell.
- `global.backend.get_remote_access_controller()`, signal `new-handle`. A handle of GType `MetaRemoteDesktopSessionHandle` is **control**. `MetaScreenCastSessionHandle` alone is plain sharing: no Andromeda sign, GNOME's icon only.
- Control that includes a screen emits its cast handle and then its control handle in one C call. A cast is **linked** to a control handle when it arrived immediately before it in the same main loop turn: remember the last cast handle and clear it from a `GLib.idle_add`, not from a promise.
- `handle.stop()` ends a session at once. There is no pause and no app name.
- Nothing is shown when `global.backend.is_headless()`: that whole session is a remote login (F). The nested tests run headless, so they need a way past this: the feature takes the value through its constructor's `options.headless`, and the probe sets it.

## 2. Who it is
Any doubt ends in "unnamed".
1. On a control handle, introspect `/org/freedesktop/portal/desktop/session` on `org.freedesktop.portal.Desktop` (never auto-start it), then each child. A child `1_3` is the bus name `:1.3`; its children are session tokens. Drop tokens that start with `gtk` (GTK's own inhibit monitors) and owners left without a token. Get each owner's pid from the bus and its start time from `/proc`.
2. The nearest agent among the caller's ancestors counts; two owners with different agents are unnamed. Use `callerProcesses()` and `chooseCaller()` from spec 141, moved out of `features/agentAccess.js` into `lib/callerProcess.js` so they work with Agents off.
3. Else exactly one owner, resolved to an installed app by its cgroup scope (`app-flatpak-<id>-…`, `app-gnome-<id>-…`) and `Shell.AppSystem`, not in the TerminalEmulator category and not a general runtime (the spec 141 list): that app's name.
4. Exactly one owner, and it is `Xwayland`: **X11** (below).
5. Else unnamed. Never show a raw process name. `xdg-dbus-proxy`, `bwrap` and `flatpak` are unnamed, unless the scope gives a Flatpak id.

Owner and token pairs that already belong to another live control session are left out, so an open X11 session doesn't blur the name of the next one.

**X11 (tested 2026-12-17, decided by Claude).** A program that fakes input the X11 way (`xdotool`, Steam) gets its access through Xwayland: one Allow dialog, then one control session owned by Xwayland that stays open after the program quits (still open 11 s later, when the test ended). It says nothing about who acts or when, so "is using your desktop" would be untrue for hours. Instead:
- Pill: `X11 apps can control your desktop`, for as long as the access is open. That is exactly what was granted.
- Light: the first 10 s, and for as long as the Agents add-on reports an agent working. Otherwise none, so Steam doesn't light the screen all day.
- The floating pill in fullscreen (section 5) only while the light shows.
- Card: `An older app asked for this. Access stays open for every X11 app until you press Stop.`

A session without a portal owner may have bypassed the approval dialog, so it is never assumed to be the user's own remote login (F).
The pill waits for the name at most **300 ms** after the handle, then shows as unnamed and changes when the name arrives.

| Kind | Pill | Light | Fill / ink |
|---|---|---|---|
| Claude | `Claude is using your desktop` | yes | `#F5C26B` / `#2A1B00` |
| Codex | `Codex is using your desktop` | yes, white | `#FFFFFF` / `#1F1F1F` |
| Named app | `${app} is using your desktop` | no | `#FF913C` / `#2B1200` |
| Unnamed | `A program is using your desktop` | yes, `#FF913C` | `#FF913C` / `#2B1200` |
| X11 | `X11 apps can control your desktop` | first 10 s, or while an agent works | `#FF913C` / `#2B1200` |
| Several sessions | `${count} programs are using your desktop` | yes, `#FF913C`, if any of them would have one alone | `#FF913C` / `#2B1200` |

App names go through `plainName()`, at most 24 characters in the pill.

## 3. The pill
- A `PanelMenu.Button` in the primary top bar, added as `${uuid}-agent-control`. 24 px high, radius 12, 13 px (9.75 pt) weight 600, heights in em like the Agents chip so it grows with Large Text. Padding 3 px before the emblem and 6 px after Stop; gaps 5 px.
- Agent: a 20 px ring around an 11 px mark, as in the Agents chip (same 1.4 s turn, still with animations off or on battery saver). App or unnamed: `andromeda-desktop-symbolic`, 16 px, 8 px padding before it.
- **Stop**: 4 px shorter than the pill (20 px by default and 16 px in the compact bar), radius 10, ink and fill swapped, 12 px weight 600, a 9 px square and `Stop`. It grows with Large Text, up to the space inside the bar. Its click area is the full bar height. It never hides and never shortens.
- While it shows, the Agents chip leaves out the controlling agent's "working" state; needs-you and finished still show there.
- Fades in and out over 150 ms; no slot arrival (spec 88).
- After the last control session ends: neutral pill (`#3A3A44` / white, check 16 px) for **4 s**: `Claude’s access ended`, `${app}’s access ended`, `X11 access ended`, or `Desktop control ended` for unnamed or several. A new control handle replaces it at once and is never delayed or merged. Never write "revoked" or "blocked": a program with a saved grant can start again without asking (F).

### Placement
`Main.panel._centerBox` is not used: spec 55's layout takes it as the limit for the tray, so icons would overflow while there is still room. The pill is a child of `_rightBox` that `PanelOverflowLayout` treats separately, like the dots: not in `_items()`, not in the preferred width, no arrival.
1. **Overflow first.** While the pill is visible, the space for the tray shrinks by the pill's *short* width + 16 px. Only what doesn't fit then goes into the dots.
2. **Room.** `L` = end of the left box + 16 px; `R` = inner edge of the innermost visible tray item or dots − 16 px.
3. **Form.** Long text only if it fits between `L` and `R` for both the final tray and the tray as it is drawn now, so it doesn't flip while a slot animates. Otherwise the short form: emblem, name, Stop (`Claude`, `${app}`, `X11 apps`, `A program` or `${count} programs`).
4. **Position.** Centered on the monitor, clamped: `x = round(clamp(center − w/2, L, R − w))`. `R` uses the edge as drawn, so the pill follows spec 88's slot animation without its own.
5. Right-to-left mirrors all of it.

With a centered clock, the pill stays on the tray side of the clock.

The form is applied outside allocation (`Meta.later_add(BEFORE_REDRAW)`, as `_setHidden` does). Both labels always get a box. If the short form alone doesn't fit, it keeps its size and starts at `L`. With `panel-overflow-enabled` off it is an ordinary innermost item.
Put the arithmetic in `lib/panelOverflow.js` as a pure `pillPlacement({left, right, rightNow, center, long, short})` returning `{form, x, width}`, in left-to-right coordinates.

### Card
The pill's menu, 360 px wide, radius 32, padding 16, gaps 14, with the Agents popup's surface and shadow. From the top:
- 40 px plate with the mark (18 px), the pill's sentence (10.5 pt weight 600), `Started just now` / `Started ${minutes} min ago` (9 pt). The time is computed when the card opens.
- What it can do, from what GNOME reports and never more (F): with a linked cast or the screen hint from section 7, `It can see your screen and use the pointer and keyboard.`, else `It can use the pointer and keyboard.` Then, always, `It may also read what you copy.` Never say that it can't see the screen.
- Unnamed, and `org.gnome.desktop.remote-desktop.rdp` or `.vnc` has `enable` on: `Desktop Sharing is on in Settings, so this may be your own remote connection.`
- Buttons, 40 px, radius 20, sharing the width: `Show ${name}` (neutral; only when spec 140's `_target()` or the app has a window) and **Stop** (the pill's fill and ink).
- `Or press` and the bound keys, read from the setting.
- Several sessions: one row per session with its name and its own Stop; the main button is `Stop all`.

## 4. The light
On every monitor: a frame 2 px wide in the fill color that follows the screen corner radius, and four strips 34 px deep fading from 45% to 0. The gradient strips sit directly below the panel box and the frame stays above it. Both use non-reactive top chrome without struts and remain visible in fullscreen (section 5). The frame and strips fade together over 250 ms when the light starts or normally ends. Lock, disable and monitor changes remove the old light immediately.

## 5. Fullscreen
**Decided 2026-12-17** on the user's word to use the recommended option: an exception to spec 24 Rev 15, for this light only.
- Agents, unnamed programs and several sessions (every case with a light in section 2): the **light stays** over fullscreen windows for as long as the control lasts. The controlling program can press F11 itself, so it must not be able to remove its own warning.
- Named apps have no light, so nothing stays over their fullscreen windows.
- The pill hides with the bar. When control starts on a monitor in fullscreen, and every time a window enters fullscreen during control, a floating copy shows 8 px below the top of that monitor for **4 s**, with `${keys} to stop`. This goes for named apps too.
- `global.compositor.disable_unredirect()` is held only while the floating pill shows, or while the light shows and some monitor is in fullscreen. One hold for both, paired with `enable_unredirect()` in every exit path, `disable()` included. The cost is direct scanout during that time only; with nothing in control, games are unaffected.
- The build adds the exception to the fullscreen guard in `AGENTS.md` and to spec 24.

## 6. Stop
- Pill, card and shortcut call `stop()` on every control handle, then on the linked casts still open. An unrelated screen share keeps running. No confirmation.
- A Stop error leaves the warning and binding active for any control that remains live. Stop still reaches the remaining handles.
- Key `agent-control-stop-shortcut`, `as`, default `['<Super><Control>Escape']`, with a row on the Shortcuts page: `Stop desktop control`. Super+Shift+Esc from the first mockup is Mutter's `cancel-input-capture` (F).
- `Main.wm.addKeybinding(…, Meta.KeyBindingFlags.NON_MASKABLE | Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, Shell.ActionMode.ALL, …)`, added at the first control handle and removed at the last `stopped` and in `disable()`. `NON_MASKABLE` keeps it working when a window blocks shortcuts. An empty or unusable value falls back to the default. Editing the shortcut during control replaces the binding and updates the card and any floating pill.

## 7. Around it
- **GNOME's sharing icon** hides (`statusArea.screenSharing.container.visible = false`) starting at the first control handle, including the wait of up to 300 ms for the pill, if every handle in `screenSharing._handles` is a control handle or a linked cast. Otherwise it shows; `disable()` restores it. When control ends within GNOME's own five-second minimum, the icon stays hidden until that minimum is over.
- **Sessions already running at enable.** A cast directly before a control in GNOME's retained list gives that control the screen text in its card. Only a live pair (section 1) links a cast for Stop and stock icon ownership. Mutter ends its own linked cast when the control session stops.
- **Spec 141 prompts.** The controlling program could click them, so while any control session runs neither dialog opens and the call is refused with "The user can't be asked right now". An open one closes as refused when control starts (F).
- **Spec 141's one-shot tools** change only the Agents chip, for 4 s and without light: `Claude opened Files`, `Claude opened a file`, `Claude switched desks`, `Claude switched windows`, `Claude closed a window`, `Claude changed a setting`. Reading tools change nothing here; they are in Recent access.
- **Lock screen.** The session survives a lock, so the pill and Stop show there as an ordinary right-side item: no card, no Show, no light. Modes `['user', 'unlock-dialog']`.

## 8. Files and settings
`features/agentControl.js` (`AgentControlFeature`), `lib/remoteControl.js` (pure: linking, naming rules, texts), `lib/callerProcess.js` (moved from 141), `features/panelOverflow.js` and `lib/panelOverflow.js` (placement), `lib/panelOrder.js` (`agent-control`, innermost), `features/agentAccess.js`, `features/agents.js`, `stylesheet.css`, `extension.js`, the schema, `prefsShortcuts.js`. Always on: key `agent-control-enabled` (true) without a row, listed under "Simpler preferences" in the README.

## 9. Checked before building (2026-12-17, nested shell)
1. **Owner after a real Allow**: a host program's portal session leads to its own pid while its control handle is live. The Flatpak case isn't tested; its owner is expected to be `xdg-dbus-proxy`, found by its scope.
2. **X11 input**: see section 2.
3. **Idle timer**: injected input resets it, both ways. The screen doesn't lock by itself while a program keeps acting. Recorded as a limit.
4. **Linking**: control with a screen gives the cast handle, then the control handle, 10 ms or less apart; both stop together. X11 gives a control handle alone.
5. `GObject.type_name_from_instance(handle)` gives the GType name.

6. **The whole path with the finished feature**, through the real Allow dialog: the pill names the program; Stop in the pill ends the session with Quick Settings open, and the program's next call is refused (`Invalid session`); the shortcut works on the lock screen; turning the feature off leaves the session alive with GNOME's icon back, and turning it on again finds it; killing the portal clears everything; X11 access outlives the program, its light goes after 10 s, and after Stop the next X11 input asks again.

## 10. Build and tests
- Branch `147-agent-desktop-indicator` (wt/147). 146 adds a second update chip to the bar: check the pill beside both.
- Neon: `lib/remoteControl.js`, `lib/callerProcess.js`, `pillPlacement()` and their tests, CSS, prefs row. Codex: `features/agentControl.js`, the layout, 140/141 changes. Codex reviews all of it, plus spec-checker.
- Unit: every naming rule including two owners, a `gtk` token, a runtime and `Xwayland`; linking; placement with room, sliding, short, overflow, too narrow, and an animating edge.
- Probe area `agentControl` with fake handles and one real Mutter session: scale 1, 1.667, 2, Large Text, right-to-left, light and dark; each placement state, card, Stop ending the session, shortcut, fullscreen (light stays, the hold on unredirect is released on every exit), lock, disable() during control; no "Can't update stage views" and no CRITICAL. Put the pictures beside the mockups before handing over.
- By the user after a logout: one real Claude or Codex computer-use session: the name, the light, Stop and the shortcut.

## Known limits
- Tools that fake input through `/dev/uinput` (ydotool) and programs that press buttons over the accessibility bus raise no handle and show nothing.
- A program that calls Mutter directly, and GNOME's own remote login, are unnamed.
- Names come from processes and can be faked or wrong. Example: OBS holds a portal session and then an unnamed program takes control: it reads "OBS is using your desktop", without the light.
- An agent that only watches the screen shows GNOME's icon, not this pill.
- The screen doesn't lock by itself while a program keeps acting: GNOME counts its input as the user's.
- An X11 tool is never named, and an agent that works through one without the Agents add-on gets the light for 10 s only. The pill stays.
- A shortcut set to a key the keyboard doesn't have still counts as set: the card shows it and the default isn't bound. The settings page only offers keys that exist.
- If the feature is turned off and on while an ordinary share runs next to a control session, the card can keep saying the program sees the screen after that share ends.
- The pill and light appear in screenshots and recordings, the agent's included.
- If Shell can't register the Stop shortcut, the pill and card still offer Stop. The card omits the key labels.
