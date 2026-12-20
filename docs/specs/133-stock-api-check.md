# 133 — Stock Shell API check

User (2026-12-14): asked what the weakest part of Andromeda is, agreed it is how much it depends on GNOME Shell's private
code, and asked for this spec, to be built on the desktop.

Dev tooling only. Nothing here ships in the extension, adds a key or changes a feature.

## Why
Andromeda patches stock Shell code in about 84 places across 29 files and uses about 73 different private stock fields
(`_name`). A GNOME point release can break any of them, and today nothing finds out until the user signs in:
- **51.1 → 51.2 (2026-12-14):** `LoginDialog._user` became a getter-only property backed by `_userName`.
  `features/loginScreen.js` still wrote `_user`, the write threw, and GDM showed its stock look. The hotfix shipped as version 43 (2b6634e81).
- **Also in 51.2:** the overview rebuilds on every monitor change, so ours loses its prebuild after docking. The method we patch
  (`_updateWorkspacesViews`) didn't change; what changed was the stock code that calls it (`WorkspacesDisplay._init` connects
  `monitors-changed`). Fixed in version 55: our patch ignores a stock call that is neither an overview entry nor on screen
  (`features/desksOverview.js`), and our own handler rebuilds in idle.
  Known limit: a monitor unplugged in the moment between a swipe's start and the overview mapping is not rebuilt, so that
  overview can show the removed monitor's view until it closes (as on 51.1). Fix later by exempting active overview gestures.
- **GNOME 50 is unsupported.**

The check compares Andromeda's source with the stock Shell JS of a given version and reports these cases before anyone signs in.
The watcher in Part D runs it when the installed gnome-shell RPM changes, so a break is reported before the user restarts into the new Shell.

## Ground rules
- **Python 3, stdlib only,** run with `python3 -I`, in the style of `tools/check-imports.py` (regex and brace matching; no new
  dependency, no npm). Code lives in `tools/stock-check/`.
- **One token pass** (`scan()` in `check.py`) reads each file before any regex does. It decides a regex literal or a division from
  the previous token, treats a reserved word after `.` or `?.` and in a member-name position as a name, and knows what each brace
  is (block, function, method or arrow body, class body, object literal, template interpolation). Where the grammar inserts a
  semicolon at a line break (after an expression the next token can't continue, after `break` or `continue` with or without a label,
  after a bare `return`, `yield` or `debugger`, or after an arrow function's block body), that one decision ends the open expressions.
  It makes the next slash eligible to start a regex, the next brace a block and the next `function` or `class` a declaration.
  Checks 1 and 3 share the pass. It hides comments and literals,
  and lists the kind of each brace, the return expressions of each function body, the body of each arrow function, the right
  side of each `=`, and the function declarations. No new edge case goes into a regex over raw source.
  An unmatched parenthesis, bracket or brace, or an unterminated block comment, stops check and diff mode before patch collection.
  The error names the source path and the opener's line, or the closer's line if it has no opener.
- **Stock trees** go in `~/.cache/andromeda-stock/<version>/` (the `ui/`, `gdm/`, `misc/`, `extensions/` folders of
  `/org/gnome/shell/`). Never under `/tmp`, which is RAM.
- **Network:** only `kojipkgs.fedoraproject.org`, only in `fetch.sh`, with plain anonymous requests. No user data in any request.
- **Output:** one line per finding, `ERROR|WARN <our file>:<line>: <message> (<stock file>)`. Exit 1 if there is any ERROR.
  An exception while reading or analyzing a source file reports an error with its path and the line being analyzed. File-level
  failures use line 1. Analysis failures exit 1 in both check and diff modes.
- **Sources checked:** `extension.js`, `prefs.js`, `features/`, `lib/` (except bundled third-party code, as in `check-imports.py`), and
  the other top-level `*.js` that `tools/lint.sh` lints. Not `tools/`; the probe extension is test code.

## Part A — Stock trees and the import check (commit 1)
**`tools/stock-check/extract.sh [--from <libshell.so | rpm>] [<version>]`**
- With no `--from`: reads `gnome-shell --version` and extracts `/usr/lib64/gnome-shell/libshell-*.so` with `gresource`
  (installed at `/usr/bin/gresource`). It keeps every resource under `/org/gnome/shell/` that ends in `.js`.
- With an RPM: `rpm2cpio | cpio` the `libshell-*.so` into a temp dir, extract it, then delete the temp dir, also on failure.
- If the tree for that version exists already, nothing happens.

**`tools/stock-check/fetch.sh <version>`** accepts any numeric version, including versions outside Andromeda's support range. It lists `https://kojipkgs.fedoraproject.org/packages/gnome-shell/<version>/`, takes the highest release, downloads its
x86_64 RPM into `~/.cache/andromeda-stock/rpms/`, and runs `extract.sh --from` on it.

**`tools/stock-check/check.py [--stock <version>]...`** runs the checks below. By default it checks against every cached tree whose
major version is listed in `metadata.json` `shell-version` (51.x for version 45), and it says which versions it used.

**Check 1, imports:**
- Every static `import … from 'resource:///org/gnome/shell/<path>'`: the file exists in that version → else ERROR.
  Static named, wildcard and namespace re-exports follow the same dependency rules.
- Named imports (`{A, B as C}`): each name is exported by that file → else ERROR.
- Namespace imports (`import * as NS`): every `NS.Name` used in our file is exported → else ERROR. This covers `ModalDialog.ModalDialog`
  and uses inside template interpolations.
- Dynamic `await import('resource:///…')`: the same checks, but WARN, since such an import can be behind a version test.
- Exports: `export class/function/const/let/var`, `export {…}`, and `export const X = GObject.registerClass(…)`.

**Check 2, patched members.** Find every patch site:
- `<anything>.overrideMethod(T, 'name', …)`,
- `T.prototype.name = …`, `NS.T.prototype.name = …`, `Object.defineProperty(T.prototype, 'name', …)`, and the named entries
  in a literal `Object.defineProperties(T.prototype, …)` map,
- audited instance assignments, including menu and BoxPointer methods, `Notification.activate`, calendar event sources,
  Quick Settings layout methods and rfkill's `Indicator._sync`, and `TilePreview.open` and `close`,
- the feature-local helpers that do the same thing, such as `this._patch(obj, 'name', …)` in `features/desksOverview.js`.
  Grep for them all and list them in `check.py`; don't guess.

For each new direct instance override, put `// stock: <module> <class>` directly above the assignment and add its
file and receiver/member selector to `ANNOTATED_INSTANCE_PATCHES` in `tools/stock-check/check.py`. Add an inventory fixture
that exercises the selector with and without the annotation. The annotation admits a new site immediately, and the selector
keeps it in the inventory if the annotation is removed. The annotation attaches to the patch expression on the following line
across both call and assignment collection. Writes and calls inside its inline callback have their own receiver. Use the known
helper inventory for computed names and annotations on helper calls when the receiver comes from the caller.

Check 2 and diff mode report an uncovered assignment when the checker resolves the receiver to a known `Main` instance
(including a local constant alias) or a local constant constructed from a stock Shell import, the cached class has that instance
method, and the value is an inline function, arrow or a local binding to one. Audit receivers that require runtime type information
when adding the annotation and selector.

Then resolve `T` to a stock class:
- `T` or `NS.T` imported from `resource:///org/gnome/shell/…` → that module's class `T`.
- `Main.<field>` (for example `Main.messageTray`, `Main.panel`) → a small table in `check.py` from Main field to (module, class),
  filled in only for the fields we patch.
- Otherwise (a local variable, `display`, `target`): the site needs a one-line annotation directly above it:
  `// stock: ui/workspacesView.js WorkspacesDisplay`. A site that can't be resolved and has no annotation is an ERROR, so new
  patch sites can't skip the check. Commit 1 adds the annotations for every site that exists today.

Find the member in the class body, for both `class X extends Y {` and `GObject.registerClass(class X extends Y {`. It can be a method,
`async` method, `get`/`set` accessor, `static` method or a `vfunc_*`. If it isn't there, walk up `extends Y` through the stock module's
own imports.
- Not found anywhere in the stock chain → ERROR. Use WARN for stock API absences in a module reached only through a dynamic
  import, as in check 1.
- At the GI end of the chain, Check 2 and diff look for `ease` and `easeAsync` on `Clutter.Actor` and `St.Adjustment` in
  `ui/environment.js`. This also covers calls on Shell subclasses such as `OverviewAdjustment`. If a known assignment disappears,
  Check 2 reports it missing and diff reports its removal.
- For other GI members, a name starting with `_` is an ERROR. Other names are looked up in `tools/stock-check/native.txt`
  (`<our file> <stock class>.<member> <library>`): a listed one is counted as unchecked and shown with `--verbose`, any other is an ERROR, because
  a public Shell method that GNOME renamed or removed looks just like a native one. An entry that matches nothing is a WARN.

### Instance override and GI audit for 51.1 and 51.2

The instance inventory covers the rfkill replacement and the SoundPlayer wrapper. Teardown restores use the installation's
target when they put its saved function or descriptor back. The table lists the remaining instance sites outside class-member lookup.

| Site | What determines the target |
| --- | --- |
| `features/qsEdit.js` `_observe()` | The live tile supplies the descriptor. The editor walks its actual prototype chain for the selected property and its aliases, and installs a setter only when it finds both accessors. A single Shell class declaration cannot describe those per-tile GObject descriptors. |
| `features/qsDetails.js` close tracing | The `callback` being wrapped belongs to a live GJS signal connection record in `menu._signalConnections`. GJS creates those records when a signal is connected. The cached Shell tree has no class member for the record's callback. |
| `lib/inputMethodFocus.js` and `features/clipboardEmptyPaste.js` | `_currentFocus`, `_purpose` and `_cursorRect` are own fields assigned during stock `InputMethod` initialization and from its registered vfuncs. The observers inspect and replace the live descriptors. The Shell class declares no such members for Check 2 to compare. |
| `lib/desktopStartup.js` `queueMappedDeferredWork()` | The temporary scalar `mapped` descriptor shadows a native Clutter property. Mutter and the GJS bindings supply the property. The cached Shell JavaScript has neither its declaration nor an installed function to inspect here. |

Both cached trees produce the same 40 unchecked entries, the ones in `native.txt`. Counts in parentheses include separate installs or restores for the
same member. Check 3 still inspects the replacement functions at these sites.

| Source | Unchecked members | Declaration or runtime provider |
| --- | --- | --- |
| `features/desksOverview.js` | `Workspace.set_scale`, `Workspace.vfunc_navigate_focus`, `WorkspacesDisplay.vfunc_key_focus_in`, `Bin.get_preferred_height`, `Dash.get_preferred_height`, `Text.set_input_interceptor` | St and Clutter actor methods and vfuncs |
| `features/desksWindows.js` | `WindowPreview.allocate`, `WindowPreview.vfunc_allocate` | Native Shell/Clutter allocation APIs |
| `features/dynamicColor.js` | `ThemeContext.set_theme` (2 sites) | St theme context |
| `features/fullscreenFront.js` | `Display.get_monitor_in_fullscreen` | Mutter display API |
| `features/qsDetails.js` | `Grab.dismiss`, `Stage.set_key_focus`, `Actor.remove_action`, `Stage.get_actor_at_pos` | Clutter grab and actor APIs |
| `features/qsEdit.js` | `Actor.hide`, `Actor.show` | Clutter actor APIs |
| `features/screenCapture.js` | `LayoutManager.emit`, `Screenshot.composite_to_stream`, `Tooltip.show`, `Global.get_window_actors`, `MemoryOutputStream.steal_as_bytes` (2 sites) | GObject signal emission, native Shell and Clutter methods, and Gio streams |
| `features/taskbar.js` | `Dash.get_preferred_height` | Native actor measurement API |
| `lib/bluetoothQuiet.js` | `Client.emit` | GObject signal emission on a GnomeBluetooth client |
| `lib/desktopStartup.js` | `Bin.get_transformed_position` | Native actor geometry API |
| `lib/ejectHelp.js` | `WindowTracker.get_app_from_pid` (2 sites) | Shell window tracker API |
| `lib/panelEdges.js` | `Panel.vfunc_get_preferred_height` | Native actor measurement vfunc |
| `lib/reducedMotionHold.js` | `Settings.reduced-motion`, `Settings.reducedMotion`, `Settings.reduced_motion` (2 sites each) | St registers the property, and GJS supplies the JS aliases |
| `lib/sessionCleanup.js` | `UiActor.destroy` | Native actor lifecycle API |
| `lib/shellSounds.js` | `SoundPlayer.play_from_file` (2 sites) | Mutter sound player API |
| `lib/uiGroupStop.js` | `UiActor.set_child_above_sibling` | Native actor stacking API |
| `lib/windowResize.js` | `WM.completed_size_change` | Shell window manager API |

These native and GJS-provided members have no implementation in the cached Shell JavaScript trees. Their declarations,
vfuncs, signals and property aliases come from the native libraries and their bindings.

**Wire-in:** `tools/lint.sh` runs `check.py` against all cached trees listed by the metadata. The checker reports when none are cached. Lint must stay offline and must not extract anything.

## Part B — Writes and changes between versions (commit 2)
**Check 3, getter-only writes.** Collect every assignment to a private name on our side: `<expr>._name =` (also `+=`, `-=`,
`||=`, `&&=` and `??=`), with `this._name =` included inside the functions we install as patches (from check 2), where `this` is the
stock object. This includes named functions returned by override factories, including ones passed to patch helpers, and descriptor
`value`, `get` and `set` functions. The factory scan follows returns inside control-flow blocks and skips returns in nested
functions and in object or class methods, whatever their names. The installed regular function and the arrows that inherit
its receiver use the stock object as `this`. Factories, nested regular functions and methods have their own receiver scopes.
For each write, look in every stock class of that version for a `get _name()` with no `set _name()` in the same class. Each such
write → ERROR, naming the stock class.
- Our own classes can write a field that happens to share a name with a stock getter-only one. List those in
  `tools/stock-check/allow.txt` as `<name> <our file> <our class> <reason>`. An entry that matches nothing → WARN.
- In 51.2 only six private names are getter-only: `_app`, `_playing`, `_roleToService`, `_useAutoLocation`, `_user`,
  `_workspacesOnlyOnPrimary`. Expect very few hits.
- Don't use `this._x =` from our own feature classes. That is most of the 90k lines and would bury the real hits.

### Supported subset and fail-closed rule

Check 3 accepts an installed value only when every expression that supplies it has one of these forms.

- An inline regular function, arrow or object method. Parentheses around an accepted expression are allowed.
- A name bound to a function declaration or an initialized declarator. Lookup uses the nearest lexical binding, including
  function, block, loop header and body, parameter, catch, class and import scopes. An unbraced loop body ends the loop's
  scope after its one statement. Every declarator binds its own name. A class binds a class name only when it has an explicit
  name. An assignment anywhere in the binding's scope
  disqualifies it, including compound assignments, updates, destructuring assignments and `for…in` or `for…of` heads.
  Destructured, uninitialized, parameter, catch, class and import bindings cannot supply the value.
- A plain dot read from a local object literal. The holder must meet the same binding rules and every reference to it must
  be a plain dot read. Reassignments, member writes, calls through the holder (including optional calls and tagged templates),
  computed or optional access, aliasing, passing, spreading and returning the holder are errors. The literal must have
  unambiguous members and use the default prototype. Its selected value, shorthand binding or method goes through the same check.
- A conditional expression without a function literal in its test, or a logical selection using `||` or `??`. Both
  alternatives must be accepted. Sequence expressions, assignment expressions and scalar results do not supply patches.
- The factories passed to `overrideMethod` and audited patch helpers. A factory must be a synchronous, non-generator
  function declaration, function expression or arrow. A concise arrow's expression must supply an accepted installed value.
  A block factory must end with a top-level `return` of an accepted value, and every earlier return belonging to the
  factory must also supply an accepted value. The checker applies this syntactic rule without following control flow.
  A factory's bare first parameter named `original` is allowed when it is the unchanged stock function. The `_wrapStateEase`, shade reveal
  `_hook` and Quick Settings details trace `hook` calls resolve to the replacement in their known helper body. Quick Settings
  motion trace calls name the stock targets, and Check 3 follows the value assigned through the receiver and member parameters
  in `MotionTrace.hook()`.
  Arbitrary calls, including calls with inline callback or factory arguments, are errors.
- A saved read of the same stock member, or its descriptor from `Object.getOwnPropertyDescriptor` with the same receiver
  and key. A descriptor can be a literal with `value`, `get` and `set` functions, shorthand names or methods, or spread
  that saved descriptor. The flags `configurable`, `enumerable` and `writable` do not supply replacement functions.
  `Object.defineProperties` takes a literal map of descriptors and `Object.assign` takes literal maps of installed values.
- Audited storage used by the checkout. The named feature fields in `PATCH_FIELDS` have one assigned function or saved
  value, plus optional null resets. Dynamic Color's `patch.wrapper` comes from its single literal assignment and
  Notification Overflow's `hook.dispatch` from its single member assignment. Their paired `original` fields, cross-method
  storage, End Session Dialog's saved method map and reduced-motion hold's indexed saved descriptors use explicit restore rules.
  Local restores resolve through the lexical binding and must read the same stock member. The audited BoxPointer restores
  can save the original own method with a null arm when it has no own method.

Check 3 reports `unanalyzable patch expression: <reason>` at an unsupported value, initializer, binding reference,
factory return or map entry. For assignments, patch helpers and all three Object APIs, a declarator initialized to a
recognized prototype stays in the patch inventory. The checker unwraps parentheses around the initializer. Resolution
requires a `const` binding with no writes to the binding and a valid prototype source. A mutable or reassigned alias
gets an unresolved-target error from Check 2 even with an annotation. Check 3 still inspects the installed values there.

Every installed regular function, method, descriptor accessor, block arrow and concise arrow uses the same span for
containment checks. The span covers default parameters as well as the body. Nested regular functions and methods
have their own receiver in both places. Arrows inherit their enclosing receiver. Private `this` writes in computed
class keys, field initializers or static blocks inside an installed span produce an unanalyzable-expression error.

**Check 4, what changed: `check.py --diff <old> <new>`.** For every resolved patch target from check 2:
- For a patch that picks from fallback names, match the selection expression against either the written receiver or its
  resolved prototype. Resolve the first name present in each version before comparing members and callers.
- **Member changed:** compare the member's source in the two versions (whitespace and comments normalized). Print it as changed,
  removed or moved to another class at each affected patch site, including multiple sites in one file.
- **Caller changed:** list the functions in the same stock file whose text mentions the member's name and that changed between the two
  versions. When the active fallback name changes, compare the same set of names on both sides and report only changed caller text.
  The 51.2 overview case is a caller change.
- **Class changed:** if the class's `_init`/`constructor` changed, print it once, since a field we read may have moved.

The output is a review list for a person. A completed diff exits 0.

## Part C — Watcher (commit 3)
**`tools/stock-check/run.sh`:**
1. Extracts the installed version.
2. Runs checks 1–3 against it.
3. If an older tree is cached, runs check 4 from the newest older version.
4. Writes `~/.cache/andromeda-stock/report-<version>.txt` and prints its path.

It checks the dev checkout it lives in, which should be on master.

**`tools/stock-check/install-watch.sh [--remove]`** installs (or removes) two user systemd units in `~/.config/systemd/user/`:
- `andromeda-stock-check.path`: `PathChanged=/usr/lib64/gnome-shell` (rpm replaces the library by rename, so the directory changes).
- `andromeda-stock-check.service`, a oneshot. It first waits until `/usr/lib64/gnome-shell/libshell-*.so` hasn't changed for 60 s,
  so the transaction is done. If `gnome-shell --version` matches the last stamp in `~/.cache/andromeda-stock/checked`, it stops. Otherwise it runs `run.sh`.
  Its timeout is 15 min.

It's also enabled for `default.target`, so it runs once at login and catches updates that happened while the session was off.

When the version is new, it sends one notification (`notify-send`, app name "Andromeda dev"). Each message is a single sentence:
- `GNOME Shell ${version} breaks ${count} of Andromeda's stock patches.`
- `GNOME Shell ${version} is compatible with Andromeda's stock patches.`
- `${count} patched stock functions changed in GNOME Shell ${version}.` This one is sent only when check 4 found something.

Clicking the notification opens the report. The notification helper records the checked version after `notify-send` exits successfully.
A failed notification leaves the version unstamped so the next login can retry.

**Login-screen probe (`--probe`, off by default; see Open questions).** After the checks, run
the login group in lane `s1` through `SESSION_MODE=gdm tools/probe/runprobe.sh <fresh dir>`. It uses only the primary
`andromeda-heavy.lock` slot with a 10 min `timeout` and rechecks `MemAvailable` immediately after acquiring the slot. The probe
starts only at 1 GB or more. It runs `/usr/bin/gnome-shell`, which is already the new version after the
update, so it shows the new version's runtime errors before the user restarts. Add its result to the report and the notification.

**Release step:** before each nightly push, run `run.sh`. Also run `check.py` against every cached tree for the versions in
`metadata.json`. Add this to the release steps in `docs/specs/README.md` → Workflow.

## Tests
Add `tools/stock-check-test.py` and add it to `PYTHON_TESTS` in `tools/unit_suite.py`. It uses small fixture
stock trees and our-side files written to a temp dir, which it deletes in `finally`. Cases:
- Missing module (static → ERROR, dynamic → WARN), missing named export, missing namespace member.
- Patched method present, inherited from a stock parent class, inherited from GI (skipped), and missing.
- `registerClass` form, and an annotated site that can't otherwise be resolved; an unannotated one that can't be resolved → ERROR.
- The exact 51.2 case: a patch function doing `this._user = item.user`, and a `dialog._user = null` write, against a class with
  `get _user()` only → ERROR. The same against a class with a plain field → clean. An `allow.txt` entry silences it.
- Anonymous classes with computed members or private fields leave named replacement lookup intact. A truncated override, a mismatched
  closer, a stray closer and an unterminated block comment report their source location in both checks and diff mode.
- Holder calls, computed access and spreads fail closed. Both arrow forms catch class writes in their bodies or defaults.
  Factories reject async and generator forms, method syntax, and blocks that lack a final top-level return. Parenthesized
  prototype aliases reach all patch forms, and unstable aliases stay unresolved while their replacement values are checked.
- The instance inventory fixture checks annotated targets, missing annotations, and changes to the patched members, including
  a rename of rfkill's `Indicator._sync`. A separate case reports an uncovered assignment to a stock method.
- Check 3 catches getter-only writes in a renamed motion-trace wrapper and a Quick Settings replacement whose name used to
  identify a saved function. The annotation fixture checks a descriptor call and an instance assignment with inline callback writes.
- Check 4 covers member, caller and constructor changes, unchanged members, and a fallback switch when the installation uses
  a prototype alias and the test spells out the prototype. The easing fixture checks direct and inherited Shell assignments
  on GI prototypes, including their removal in Checks 2 and 4.

## Acceptance (manager, on the desktop)
1. `tools/run-unit-tests.sh && tools/lint.sh` pass.
2. **Regression:** extract 51.1 and 51.2 (`fetch.sh` for whichever isn't installed). Run `check.py --stock 51.2` against a checkout of
   `6b181295b^` (before the hotfix): check 3 reports both `_user` writes in `features/loginScreen.js`. On master, 0 ERRORs.
3. **Default trees:** lint checks cached GNOME 51 trees. Fetching or checking a specific cached version is still available.
4. **Check 4:** `check.py --diff 51.1 51.2` lists the `LoginDialog` change. Its "caller changed" list includes the stock code behind the
   overview rebuild on monitor change.
5. **Watcher:** touch a copy of the path unit's target in a test path (point the unit at a test folder with an environment
   override, never at `/usr`), see one notification and a report, and check that a second trigger with the same version does nothing.
   Then `install-watch.sh --remove` leaves no units behind.
6. Every master finding at acceptance gets fixed in its own commit, or written up for the user. Per the user's rule, nothing is
   quietly deferred.

## Not in this spec
- Fixing the 51.2 overview prebuild (`if (!this.visible) return;` was proposed in the `desksOverview.js` patch).
- Private fields we only **read** on stock objects. We usually can't tell an object's stock class from our code, so the check could
  only confirm that the name appears somewhere. That is too weak to be worth the noise; revisit only if a read breaks.
- Behavior changes that leave every name in place. Check 4 points at them; a person reads them.

## Open questions for the user
- Should the login-screen probe run by default after each gnome-shell update? It takes a few minutes of CPU in the background.
  The default here is off.

## Start here (desktop)
- The 51.1/51.2 trees used while writing this spec were laptop-only copies. Rebuild the trees with `extract.sh` / `fetch.sh`.
- First run `hostname` and `gnome-shell --version`. The desktop may be on a different 51.x than the laptop.
- Brief Codex one commit at a time (A, B, C), with `tools/codex-run.sh`. Check each commit with `spec-checker` and `tools/review.sh`.

## Build notes

- Checks 1–3 found zero errors and warnings on 51.1 and 51.2. `6b181295b^` already has
  the descriptor guard. The two unguarded `_user` writes at `087588f6a^` pass check 3
  on 51.1 and both fail on 51.2. Check 4 shows the getter transition and the new
  monitor-change call from `WorkspacesDisplay._init` to `_updateWorkspacesViews`.
- GNOME 50 is unsupported.
- The offline fixtures cover Fedora release selection, resource extraction and
  the watcher workflow, including report opening, version deduplication and unit
  removal. Set `ANDROMEDA_STOCK_WATCH_DIR` when rendering the units to watch a
  different library directory. The opt-in probe uses the login group in lane `s1`.
- For the historical regression, pass `--root <fixture> --check 3` with the
  source path. The full unit run reached 261 passes, with the private D-Bus
  socket blocked by the sandbox and Connect vendoring absent. Lint passed its
  stock check and ESLint, then failed on a laptop-only path in this spec, since removed.

### Version 45 follow-up (2026-12-15)

- Check 2 verifies the annotated window menu, drag cursor, Quick Settings layout and menu dimming overrides. Fixtures cover each
  override with and without its annotation and stock member.
- Check 3 fixtures cover concise and block factory bodies, returns inside control flow, nested functions and patch helpers.
- Static named, wildcard and namespace re-exports make their targets required even when a dynamic import also reaches them.
  The lexer keeps braces in regex literals from closing template interpolations, including literals at the start of an arrow
  expression body. Fixtures cover regex literals and division inside template interpolations.
- Review round 2: the hand lexer is replaced by the token pass in Ground rules. Its comment and literal spans, function
  declarations, return expressions and arrow bodies were compared with acorn 8.19 (from the ESLint npx cache, as a one-off
  check, not a dependency) over both stock trees, every JS file in the checkout and two files of edge cases: no difference.
  A parser was not adopted: lint, the unit test and the watcher must run with Python alone, and that acorn rejects the valid
  `a?.return / b / c`. Fixtures cover keywords as property and method names before `/`, regex literals after keywords,
  operators and control heads, parenthesized, comma, conditional and logical returns, factories passed by name, and methods
  named like keywords in object literals and classes.
- Review round 3: line-break statement ends now feed brace and declaration context (a `{}` after a bare `return` is a block),
  `results()` replaces the name-only return reader, initializers and assigned replacements go through it, and receiver scopes
  replace "every function inside the argument". The acorn comparison now also covers the kind of every brace and the right side
  of every `=`, over the same files plus a third edge-case file and every new fixture: no difference. On the checkout the
  installed functions are the same 214 plus four descriptor `get`/`set` methods.
- Check 3 resolves replacement values through the supported forms above. Regression fixtures cover unbraced loop scope,
  reassigned holders, member returns from factories, unannotated prototype aliases and receiver scope in default parameters.
- The diff reports a fallback member switch and lists callers whose source changed. A fixture keeps an unchanged caller
  out of the report across a switch.
- The watcher stamps a version when the notification is delivered (`notify-send --print-id`), so an open notification
  no longer repeats the checks.
