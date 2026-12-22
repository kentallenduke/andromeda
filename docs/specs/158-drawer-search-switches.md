# 158 Switches for every drawer search section

User, 2026-12-21: lifted the feature freeze for three switches (open windows, desks, keyboard shortcuts) and moving the drawer's search
switches into one place. Not lifted: reordering sections, a second sort control (the grid menu has it).

- Settings › Appearance › App drawer has three rows: `Web search engine`, `Search results`, `Show recent apps`.
- `Search results` is a fold-out row (no switch of its own), subtitle `Choose what shows when you search in the app drawer`. It holds
  every search switch in the order the drawer shows the results: Translate (with its Translation voices row), Calculator, Dictionary, Open windows, Commands, Desks,
  Keyboard shortcuts, Web suggestions, Clipboard, notes and downloads. A fold-out row, not a separate page, because Settings
  search and links from the drawer already open and scroll to rows inside one.
- New keys, all b, default true: `drawer-search-windows` (`Open windows in search`), `drawer-search-desks` (`Desks in search`),
  `drawer-search-shortcuts` (`Keyboard shortcuts in search`). Each has a settings index entry. A change applies to results already on screen.
- Apps and Settings results have no switch. Files and other apps' results follow GNOME Settings › Search.
- Probe step `drawerSearchSwitches`: each of the three new sections shows, hides at once when switched off, stays hidden on a new search and comes back.

Opening a row inside a fold-out from Settings search or the drawer waits until the fold-out has finished opening, then scrolls to it.

Known limits:
- A window that opens while Open windows is off and the search text stays the same shows only after the next letter typed.
- The fallback Preferences window, used only when the Settings app can't open, finds `Search results` but not the switches inside it.
