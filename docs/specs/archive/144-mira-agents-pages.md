# 144 Mira and Agents get their own Settings pages (user, 2026-12-17)
"Axing andromeda addons altogether and moving Mira and Agents to the left side of the andromeda settings." For v52. Replaces the Add-ons page in specs 140 and 142.

## What the user sees
- No Add-ons page. The sidebar has **Mira** and **Agents** right after Glint: Top Bar, Appearance, Home screen, Glint, Mira, Agents, Devices, Sounds, Keyboard,
  Lock & Login, Hot corners. Both always show, on or off. The same order in the GNOME Extensions window.
- Icons: Mira `andromeda-voice-symbolic`, Agents `andromeda-agents-symbolic`, Glint `magic-pointer-cursor-symbolic` (the top bar's glyph, was `input-mouse-symbolic`).
  Glint's two notification sources use the same glyph. `input-mouse-symbolic` stays for real mice.
- The word "add-on" is gone from everything Andromeda shows, except the Firefox add-on, which is one. It stays as a search keyword.

## The page
The first group is always there, with one row (`name` = the feature id, `voice` or `agents`):
- prefix: the feature's icon, 20 px; title `Mira` / `Agents`; suffixes: the Experimental tag, then one button.
- Off: button **Turn on**. Subtitle as on the old list, including `found()` ("Both are on this computer"), checked each time the page is mapped while off.
  Under it the dim footnote `Experimental features can still change or break.` Nothing else.
- On: button **Turn off**, the normal subtitle, no footnote, and the feature's groups below in today's order.
- The old bottom Remove button and its group are gone.

**Turn on** runs `module.add()` as Add did, then sets the key; the groups appear in place. While it runs the button is insensitive. If it fails: the key stays off and
the subtitle shows the error message, or `Couldn't turn on Mira`.

**Turn off** asks first. Heading `Turn off Mira?`, body from `removeBody` as today (fallback `This turns off Agents and disconnects any plugins it added.`),
responses `Cancel` (default, close) and `Turn off` (destructive). Then today's removal: `module.remove()`, key off, groups gone. While it runs the button is insensitive
and leaving the page or closing the window is refused, as today. If it fails the feature stays on and the subtitle shows the error, or `Couldn't turn off Agents`.
The error goes away when the page is next built or the button is pressed again.

The key can also change from outside the page (uninstall, reset): the page follows it.

## How
- `lib/addons.js` keeps its name and exports (internal). Order: Mira, then Agents. Each entry gets `pageName` (`mira`, `agents`). `page` stays the module path.
- Setting keys don't change: `addon-voice`, `addon-agents`.
- The pages are `Adw.PreferencesPage`s made in `createPreferencesPages`, so both windows take them like any other. No pushed subpage for the feature itself.
- `createPage(context)` in both modules becomes `createGroups(context)`, returning the array of groups. `context.page` is the page they go on (Agents needs it to find the
  NavigationView for its Change page).
- The module is imported and the groups built when the page is mapped or deep linked with the key on, once at a time; two requests share one build. They are removed, and the
  context's cancellable cancelled, when the key goes off, when the window's `destroy()` runs, and when the Settings app switches to another sidebar page (so plugin
  status and Recent access are fresh on the next visit). A build that finishes after that is thrown away. Pushing the Change page unmaps the page and must not clear it.
- Starting a search or following a link pops the Change page but keeps the groups of the page that stays visible.
- The GNOME Extensions window has no page-switch hook; there the groups stay until off or close.

## Links and search
- `lib/settingsIndex.js`: Mira's entries get page `mira`, pageTitle `Mira`; Agents' get `agents`, `Agents`. Ids, keywords and requirements stay.
  Entry `addon` goes away if nothing needs it: the page name says which feature it is.
- `features/voice.js` opens `mira/<row>`, `features/agents.js` opens `agents/agents`.
- Until the next login the old Shell code still asks for `add-ons/<row>` from the updated Settings app. Both windows turn that into the page that has that row
  (`voice-ask` -> `mira`); `add-ons` alone, or an unknown row, opens `mira`. One shared helper in `lib/settingsIndex.js`.
- A link to a row of a feature that is off opens its page and focuses the first row.
- `lib/whatsNew.js`, December 16 items: `Add it in Settings > Mira, then…` -> `Turn it on in Settings > Mira, then hold Super+M…`; `An add-on for your coding agents` ->
  `See your coding agents in the top bar`, `Turn on Agents in Settings > Agents to see your…`; `Off by default, in Settings > Agents. …`.

## Checks
- `tools/settings-index-test.js`, `tools/addons-test.js`, `tools/settings-app-test.js`, `tools/voice-feature-test.js`: page order, icons, both states, Turn on and Turn off
  with success and failure, cancel, leaving during a build, refused navigation while turning off, old `add-ons/` links, a link to a feature that is off.
- Probe by `tools/probe/select.sh`. Pictures, taken by hand outside the probe, of both pages on and off, light and dark, and of the sidebar with the Glint glyph, at 1.667.

## Leaving a page while something runs
A started Connect or Disconnect finishes after the page is left, and the page reads the state again once it's done.

## Known limits
- Mira, Download for file search: leaving the page in the second or two before the helper has started drops the request. The Download button is still there.
- In the GNOME Extensions window, closing it during the few seconds Turn off runs can end the process before the plugins are disconnected. Andromeda Settings refuses the close.
- In the GNOME Extensions window a Turn off error stays until the button is pressed again, because the groups aren't rebuilt there.
