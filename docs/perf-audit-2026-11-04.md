# Performance audit (Codex, read-only, master f6b12fd, 2026-11-04)

Line numbers refer to the audited revision, `f6b12fd`. Most links open files in the current tree.
For the removed backdrop code, run `git show f6b12fd:lib/roundedBlur.js` from a local checkout.
See [spec 23](specs/23-performance.md) for the decisions.

The largest wins are **replacing live backdrop capture on the login/lock screens, stopping radius animation in the desks overview, and reducing actor creation in Quick Insert**. Popup shadows also deserve attention: the custom shadow shader avoids Cairo blur, but performs substantial arithmetic across the entire shadow rectangle.

I read `AGENTS.md` first. No files changed. This is a source audit against the installed GNOME Shell **51.1**. I ran a standalone GJS JSON benchmark; rendering costs below are estimates, not GPU timings. The headless probe was not run because it requires D-Bus outside this read-only sandbox.

**Blur inventory and cost**

“Per repaint” below means whenever the effect participates in painting. It does not imply that an otherwise idle shell continuously renders.

| Site | Input, resolution and strength | Re-rendering and animation | Cheaper design; risk |
|---|---|---|---|
| Rounded backdrop implementation: [lib/roundedBlur.js:255](/../f6b12fdd9b3258a84988d8ab33cf7ffa35991e43/lib/roundedBlur.js#L255), [capture and passes:277](/../f6b12fdd9b3258a84988d8ab33cf7ffa35991e43/lib/roundedBlur.js#L277) | Captures **live stage content** beneath the actor at transformed device resolution. Capture textures reserve approximately 105% of each dimension. Sigma is `30 × view scale`. At scale 1: four downsample levels, three upsample passes; final mask samples the half-resolution result. | Calls `_blur()` on each eligible paint. **Every call executes the complete pass chain**, even when damage copying copied nothing. `state.valid` controls extra redraw requests; it does not cache the completed blur. Moving the actor invalidates its capture position and can request another full-stage redraw. | Replace wallpaper-only consumers with cached wallpaper textures. For remaining live consumers, return capture-dirty information and skip passes when unchanged. Risk: incorrect damage handling can expose stale pixels or feedback. |
| GDM prompt backdrop: [features/loginScreen.js:135](../features/loginScreen.js#L135), [blur attachment:370](../features/loginScreen.js#L370), [allocation:404](../features/loginScreen.js#L404) | The full-dialog `_scrim` uses rounded backdrop blur. Its intended input is the static exported wallpaper; without that asset, it captures the stock background. Same sigma and resolution rules as above. | Enabled while the authentication prompt is visible and power saving is off. Prompt fades, password animations and intersecting damage can therefore cause full-size blur work. | Render the wallpaper into a reduced-resolution blurred texture once; put that texture beneath the scrim and animate opacity. **Highest blur priority.** Risk: preserve wallpaper crop, monitor mapping and missing-export fallback. |
| Lock bouncer: [lib/bouncer.js:36](../lib/bouncer.js#L36), [features/lockScreen.js:797](../features/lockScreen.js#L797) | Live capture behind the password card. Usually wallpaper, with fading lock-screen content potentially present during transition. Card layout caps the stack at `1100 × 700 × theme scale`, subject to monitor limits: [layout:181](../features/lockScreen.js#L181). Sigma 30 DIP. | Re-blurs while the card paints, including its fade/48-DIP translation and password animation damage. Radius itself stays fixed. | Sample a rounded crop from the cached blurred wallpaper. Move its UV region with the card; animate the prepared layer. Risk: this changes the treatment of transient content overlapping behind the card. |
| Lock notifications: [features/lockScreen.js:450](../features/lockScreen.js#L450) | One independent live capture per source row. Column width is capped at **420 DIP**; collapsed rows have a 72-DIP minimum height, and expanded rows grow. Sigma 30 DIP. Conditional on `blur-enabled` and power saving. | Independent chain per painted row, including swipe translation, height changes and lock/bouncer transitions. | All rows sample the same monitor’s blurred wallpaper texture through their own rounded masks. Risk: maintain exact crop alignment during swipe and expansion. |
| Desks overview: [features/desksOverview.js:804](../features/desksOverview.js#L804), [radius updates:732](../features/desksOverview.js#L732) | One `Shell.BlurEffect`, `ACTOR` mode, per monitor. It blurs a separate **wallpaper actor**, not live windows. Radius ramps from 0 to approximately `36 × theme scale`, corresponding to sigma ≈18 at scale 1. | Radius changes invalidate the completed blur during overview progress. Once settled, unchanged ACTOR content can reuse its cached result. `_holdFirstFrame()` starts radius 1 to preallocate, but later downscale thresholds still change buffer sizes. | Keep a fixed final radius and crossfade sharp/blurred wallpaper layers. Risk: crossfading differs visually from progressively increasing radius; two prepared strengths could approximate it more closely. |
| Stock lock wallpaper: [features/lockScreen.js:924](../features/lockScreen.js#L924), [restoration:1054](../features/lockScreen.js#L1054) | The extension **disables** stock background effects while its lock feature is active. Restoring the feature returns GNOME’s wallpaper ACTOR blur, radius `90 × theme scale`, brightness 0.65. | No active stock wallpaper blur to optimize in the extension’s normal lock path. Stock static wallpaper can cache its result. | Preserve this suppression when replacing card blur. Otherwise the new cache could accidentally coexist with another full-screen effect. |
| Small media art: [features/media.js:54](../features/media.js#L54), [CPU blur:94](../features/media.js#L94), [preparation:167](../features/media.js#L167) | Static cover art narrower than 300 px is decoded to at most **32×32**, then receives three horizontal/vertical box-blur pairs, radius 2. It is subsequently enlarged to width 720. | CPU blur runs once per prepared art entry, not per frame. Async decode/encode surrounds it. Prepared entries are reference counted. | Already inexpensive: at most **122,880 channel-sample additions** for RGBA. A shared image-content upload could avoid the PNG encode/decode/file roundtrip, but this is lower priority. |
| Custom soft shadows: [lib/softShadow.js:188](../lib/softShadow.js#L188) | Analytic Gaussian shadow of a rounded rectangle; it does not sample underlying content. Standard blur 50 → sigma 25, radius 36. Banner layers use blur 24 and 6. | Evaluated whenever the effect paints. Size-independent pipelines avoid texture reallocation, but the fragment shader performs its integration again. Particularly relevant during popup height changes. | Cache an alpha shadow atlas and draw stretched edges/corners, excluding the covered center. Risk: match small geometries, scale, high contrast and existing paint extents. |
| Remaining St/Cairo shadow blur: [stylesheet.css:2155](../stylesheet.css#L2155), [2221](../stylesheet.css#L2221), [2270](../stylesheet.css#L2270) | End-session dialog, OSD and Wi-Fi dialog each retain `box-shadow: 0 10px 50px`. These blur an actor-sized shadow mask, not wallpaper. | Rasterized when the relevant style/size-dependent shadow cache needs rebuilding. Resizing is the concern; opacity animation alone should reuse cached paint. | Move them onto the cached shadow implementation. Risk is mainly clipping and visual parity. |

The custom shadow callers are:

- Quick Settings and power menu: `features/quickSettings.js:65,299`.
- Notification panel and banners: `features/notifications.js:215,860`.
- Calendar, clipboard and Tote: `features/calendar.js:42`, `features/clipboard.js:146`, `features/tote.js:84`.
- Quick Insert pill, results, category menu and tone menu: `features/quickInsert.js:198,224,469,679`.
- Media menu: `features/media.js:1316`.
- Magic Pointer prompt and answer: `features/magicPointerOverlay.js:212,720`.

The power-menu shadow uses blur 25/radius 20; Quick Insert’s category menu uses blur 28/radius 16. Other callers generally use the standard blur-50 layer, with their supplied corner radius.

I found no additional extension-defined St content blur or text-shadow blur. Quick Settings, ordinary notifications, calendar, clipboard, Tote, drawer and taskbar surfaces are opaque or translucent without content blur. CSS such as `inset 0 0 0 100px` has **zero blur radius**: the fourth length is spread. Magic Pointer’s large glow already uses gradient strips/border bands instead of a full-monitor Cairo blur: [features/magicPointerOverlay.js:181](../features/magicPointerOverlay.js#L181).

GNOME 51.1’s implementation confirms that ACTOR blur caches unchanged content, while setting radius clears the completed-blur cache. Its downscale calculation halves dimensions until radius is ≤12 or a dimension reaches the size threshold. [GNOME Shell 51.1 source](https://github.com/GNOME/gnome-shell/blob/51.1/src/shell-blur-effect.c)

**Estimated rendering work**

For the rounded implementation, let **A** be the reserved capture-texture area and **B** the visible actor area. At scale 1, its four down/three up passes produce:

- Blur-pass output: approximately **0.660 × A pixels**.
- Shader texture samples: approximately **4.285 × A**, plus **B** for the final masked draw.
- Capture copying: up to **A pixels**, depending on damage.
- Texture storage: approximately **4 × 1.332 × A bytes**, assuming RGBA8.

Examples, including the 5% reserve and rounding:

| Visible device size | Blur-pass pixels/repaint | Texture samples, including mask | Capture-chain storage |
|---|---:|---:|---:|
| 1920×1080 | 1.51 million | 11.88 million | 11.63 MiB |
| 3840×2160 | **6.04 million** | **47.51 million** | **46.50 MiB** |
| 1100×700 card | 0.56 million | 4.42 million | 4.32 MiB |

These exclude wallpaper drawing, capture-copy bandwidth, scrim overdraw and normal actor content. Each pass explicitly calls `framebuffer.flush()`: [lib/roundedBlur.js:169](/../f6b12fdd9b3258a84988d8ab33cf7ffa35991e43/lib/roundedBlur.js#L169). That is additional submission/dependency overhead, though it is not necessarily a blocking GPU wait.

For desks overview, a 1920×1080 actor at scale 1 uses approximately **480×270** blur buffers at its final radius, versus full actor dimensions while radius is ≤12. Thus the early transition can be more expensive than the final strongly blurred state. A two-pass blur alone processes roughly **4.15 million output pixels** at full resolution versus **259,200** at quarter dimensions; source, intermediate and final composition add work. Mutter implements the blur with horizontal and vertical passes. [Mutter source](https://github.com/GNOME/mutter/blob/main/clutter/clutter/clutter-blur.c)

The soft-shadow shader has **24 curved-cap integration samples per fragment**, each containing square-root/exponential work: [lib/softShadow.js:89](../lib/softShadow.js#L89). A 376×600 popup with the standard shadow draws approximately **578×802 = 464,000 fragments per repaint**, including the center later covered by its surface. That is about **11.1 million cap-sample evaluations** before accounting for another popup or banner.

**Recommended blur architecture**

Create a wallpaper-blur service with a bounded cache keyed by wallpaper identity/etag, crop mode, monitor geometry, scale and blur strength.

1. Render the wallpaper crop directly into a texture at **¼ dimensions**; try **⅛** for stronger blur. At 4K these are 960×540 and 480×270: **16× and 64× fewer pixels**.
2. Blur once with the correspondingly reduced radius. Keep the result at that resolution and upscale with linear filtering.
3. Let lock cards and notification rows sample regions of that texture through rounded masks. Animate opacity, translation and scale of prepared layers.
4. Invalidate on wallpaper replacement, content changes, crop/geometry changes and relevant scale changes. Handle slideshows/live wallpapers explicitly rather than continuously capturing the entire shell.
5. Share decoded wallpaper and preparation work between consumers in the same shell process.

Two qualifications matter:

- Lock/login use sigma 30 while desks uses approximately 17.82. Exact visual parity requires **two prepared outputs**, or an explicit decision to standardize strength.
- GDM is a separate process. It needs its own GPU upload/cache. A preblurred exported asset can share preparation across processes through the existing greeter asset pipeline at [tools/install-greeter-assets.js:28](../tools/install-greeter-assets.js#L28).

A fixed-radius `Shell.BlurEffect` on a reduced-size wallpaper source is a reasonable first implementation. Keep the source renderable through its consumers and verify cache reuse; merely setting a source actor invisible does not prepare its texture. A `Clutter.Clone` also is not, by itself, proof of a frozen snapshot.

A CPU-prepared pixbuf uploaded through `St.ImageContent` is another option. Use chunked idle work or a helper/native async operation. **An idle callback still executes JavaScript on the main thread**; GJS JavaScript cannot simply be moved into a `GLib.Thread` callback. [GJS asynchronous programming](https://gjs.guide/guides/gjs/asynchronous-programming.html)

**Other findings, ranked by expected visible impact**

1. **High: dynamic-color computation and synchronous file work can stall startup/theme changes.**  
   [Quantization: features/dynamicColor.js:130](../features/dynamicColor.js#L130) processes up to approximately 12,544 pixels into 128 clusters synchronously after async decode. [Application:1731](../features/dynamicColor.js#L1731) builds two or four schemes; [shell generation:1819](../features/dynamicColor.js#L1819) rewrites/recolors CSS before discovering unchanged output. [File helpers:1395](../features/dynamicColor.js#L1395) and [GTK application:1909](../features/dynamicColor.js#L1909) perform synchronous reads/writes on the main loop. Installing a new `St.Theme` at line 1849 invalidates theme state across the shell.\
   **Cost:** CPU quantization, CSS processing, disk latency and tree-wide restyling; no measured milliseconds. **Fix:** persist seed by wallpaper identity/etag, cache generated outputs by inputs, separate app-only changes, and serialize async file writes with existing etag protection. **Risk:** medium; preserve concurrent user edits, theme precedence and high contrast.

2. **High: Quick Insert constructs entire character categories and repeatedly reconstructs results.**  
   [_characterRows():637](../features/quickInsert.js#L637) creates every matching button. Empty-query Emoji contains **1,906 buttons**, their labels and roughly 318 row containers; Symbols contains **1,542 buttons**. [_updateResults():741](../features/quickInsert.js#L741) destroys all children, including after individual provider replies. Ranking also repeats sorting and recent-item searches.\
   **Cost:** thousands of GObjects, text layouts, signal connections and later destruction; likely substantially larger than JSON parsing. **Fix:** viewport virtualization or bounded pages, indexed search/recent lookup, and keyed section updates. **Risk:** medium; keyboard navigation, category headers and accessibility must survive virtualization.

3. **High on cold open: Quick Insert performs synchronous discovery before showing its UI.**  
   [features/quickInsert.js:183](../features/quickInsert.js#L183) scans providers on every open. [lib/quickInsertSources.js:30](../lib/quickInsertSources.js#L30) synchronously enumerates directories and reads keyfiles. [recentFiles():308](../lib/quickInsertSources.js#L308) loads/sorts the complete XBEL file and calls synchronous `query_exists()` for every URI.\
   **Cost:** scales with provider files and recent history; slow or unavailable file locations can dominate opening latency. **Fix:** cached async discovery, file monitoring, bounded recent results and async existence checks after displaying cached content. **Risk:** low–medium; tolerate stale entries and cancel late results.

4. **Medium–high with large history: notification hover triggers whole-list work.**  
   Hover/press/action signals route through [_queueSync():417](../features/notifications.js#L417). [_syncNotifications():825](../features/notifications.js#L825) visits every group and message; [_syncGroup():821](../features/notifications.js#L821) unconditionally calls `layout_changed()`. It also removes/re-adds some classes during ordinary synchronization. Lock-row translation notifications similarly rescan rows at [features/lockScreen.js:440](../features/lockScreen.js#L440).\
   **Cost:** O(total notifications) work for local interaction, followed by unnecessary layout. **Fix:** separate structural, timestamp and interaction dirty sets; use CSS pseudo-classes where possible; relayout only when geometry changes. **Risk:** medium around grouped arrivals/removals and swipe completion.

5. **Medium–high: Tote startup work and thumbnail arrivals can repeatedly rebuild its menu.**  
   [_scan():455](../features/tote.js#L455) enumerates directories in batches but starts a metadata query for every entry. Individual results call [_save():244](../features/tote.js#L244), and metadata/thumbnail results queue [_refresh():986](../features/tote.js#L986), which calls `menu.removeAll()`. Idle coalescing combines same-turn callbacks, but separate arrivals can each reconstruct the menu.\
   **Cost:** directory-size-dependent startup I/O, repeated settings work and actor churn. **Fix:** enumerate useful metadata together, bound concurrent thumbnail requests, batch persistence and reconcile rows by URI. **Risk:** medium; preserve drag-source ownership, focus and open context menus.

6. **Medium: drawer builds all app actors at enable, even while hidden.**  
   [features/appDrawer.js:172](../features/appDrawer.js#L172) immediately calls [_buildGrid():224](../features/appDrawer.js#L224). Each installed app gets a button, containers, icon and label. Refresh destroys the entire grid; search rendering also reconstructs result actors.\
   **Cost:** O(installed apps) startup and refresh work. **Fix:** retain keyed app actors, defer/budget initial population and virtualize large installations. Prewarm during genuine idle so latency is not simply moved to first open. **Risk:** medium; focus, search generation and enable/disable races.

7. **Medium: GDM synchronization mixes fade updates with structural/style work.**  
   [features/loginScreen.js:215](../features/loginScreen.js#L215) watches prompt opacity. [sync():332](../features/loginScreen.js#L332) then obtains session lists, assigns entry/message styles and queues dialog relayout.\
   **Cost:** this can repeat during a fade alongside the full-screen blur. **Fix:** split opacity propagation from session/model/style updates and compare effective styles before assignment. **Risk:** medium; verification and sensitivity changes must remain immediate.

8. **Medium for startup: session filtering happens after a large static import graph loads.**  
   [extension.js:7](../extension.js#L7) statically imports every feature before [mode filtering:94](../extension.js#L94). The reachable local static graph is approximately **115 JS modules, 1.75 MB, 39,112 lines**, including the broad [Material utilities barrel:17](../lib/material-color-utilities/index.js#L17). GDM consequently loads user-only code despite enabling only nine feature entries.\
   **Cost:** parsing, module evaluation, GI imports and class registration; no measured import time. **Fix:** import required Material modules directly; introduce mode-specific lazy feature loading with generation/cancellation guards. **Risk:** medium because startup ordering and stock-method patch timing matter.

9. **Medium for open-menu battery use: Tote polls every 30 ms.**  
   [lib/toteDragSurface.js:42](../lib/toteDragSurface.js#L42) wakes approximately **33 times/second** while Tote is open, even with a stationary pointer. Its unchanged-state fast path is good. Movement still performs row/ancestor geometry checks.\
   **Fix:** use cursor invalidation coalesced to one update per frame, plus existing geometry-dirty signals and explicit helper events. Preserve a narrowly scoped fallback where Wayland client input requires it. **Risk:** medium–high; drag handoff needs the existing probe coverage.

10. **Medium while media controls are visible: Cairo waveform repaint runs continuously.**  
    [features/media.js:783](../features/media.js#L783) advances the playing waveform and queues Cairo repaint each frame; [repaint:810](../features/media.js#L810) rebuilds/strokes its paths. Play ripples also repaint at [1122](../features/media.js#L1122).\
    **Cost:** one CPU raster/upload cycle per visible animated card per frame. **Fix:** a cached wave strip with translated phase and clipping, or a small shader; use transformed cached circles for ripples. **Risk:** medium visual work. Existing mapped/animation gating should be retained.

11. **Lower individually: allocation reads, layout animation and forced collection.**  
    [QS height animation:602](../features/qsDetails.js#L602) changes height for 400 ms, requiring repeated layout; frozen content plus animated clipping could reduce this. [lib/notificationMotion.js:42](../lib/notificationMotion.js#L42) reads the same row allocation three times during measurement. [Lock sampling:960](../features/lockScreen.js#L960) reads allocation again from an idle. [Soft-shadow geometry:148](../lib/softShadow.js#L148) retrieves allocation during paint-volume/paint work. Cache owned allocation results where possible.\
    [Desks:393](../features/desksOverview.js#L393) forces `System.gc()` after closing. Its comment records earlier **50–150 ms** GC-related paint stalls; that is historical project evidence, not my measurement. Reduce allocation churn before changing this workaround. **Risk:** medium; some fresh allocation reads, such as the window-menu anchor, intentionally prevent invalid geometry.

12. **Memory: image retention needs a byte budget.**  
    [Clipboard limits:20](../features/clipboard.js#L20) allow five recent items and 25 pins with up to 20 MiB per image: a theoretical **600 MiB** of encoded image data before copies/previews. Module-level pins survive feature disable. [entryCopy():39](../features/clipboard.js#L39) materializes image bytes into another `GLib.Bytes` whenever Quick Insert requests entries.\
    **Fix:** total byte budgets, lazy pin-image loading and immutable byte references/metadata-only search snapshots. **Risk:** low–medium; preserve insertion ownership and persisted pins. I found no confirmed unbounded actor/signal leak in the inspected cleanup paths. Wallpaper cache is single-entry, media art is reference counted, and shader templates/snippets are bounded.

The JSON concern is smaller than the UI work: `emoji.json` is **214,636 bytes**, `symbols.json` **76,414 bytes**. [Loading: features/quickInsert.js:139](../features/quickInsert.js#L139) is already async and lazy on first open. Standalone GJS measured first parses of **4.694 ms + 0.404 ms**, with warm medians **1.354 ms + 0.388 ms**, excluding I/O and decoding. Keep this lazy behavior; prioritize rendering and search indexes.

Other synchronous runtime I/O exists in charging-theme setup/copying, small greeter-palette loading, first-use logout-sound parsing and Magic Pointer’s web-request directory cleanup. Notably, [features/magicPointerOverlay.js:727](../features/magicPointerOverlay.js#L727) is `async` but still synchronously enumerates/deletes files. These should use async operations, but rank below the paths above. I found no explicit runtime `spawn_sync()` or `call_sync()` calls; the latter appears in probe code.

Polling also needs proportionate treatment:

- Notifications refresh the whole list every minute even while closed: [features/notifications.js:305](../features/notifications.js#L305). Refresh visible timestamps on open and while visible.
- Notification close/disable waits poll at 16 ms; Wi-Fi close waits at 50 ms. Replace with completion signals plus a bounded fallback.
- Battery attachment polls at 100 ms until the stock system item appears: [features/battery.js:345](../features/battery.js#L345). An absent item leaves it running indefinitely; use child-added/destroy signals.
- Media position ticking and password-shape animation already stop appropriately when inactive/unmapped. Weather’s 30-minute timer and Tote’s hourly expiry are low-priority wakeups.
- Battery, charging sound and Quick Settings create **eight battery-related proxy instances combined**, before power-saver watchers. A shared reference-counted battery model would reduce duplicate initialization and property processing.

**Prioritized implementation plan**

All tasks below include future probe work; none was implemented during this audit.

| Priority | Self-contained task and files | Acceptance check |
|---|---|---|
| **1** | Add bounded reduced-resolution wallpaper-blur cache: new `lib/wallpaperBlur.js`, `lib/wallpaper.js`, `extension.js`. | Probe concurrent consumers: one preparation per cache key, correct invalidation, bounded memory and no resources retained after release/disable. |
| **2** | Migrate lock cards, lock notifications and GDM scrim: `features/lockScreen.js`, `features/loginScreen.js`, `lib/bouncer.js`; extend greeter asset handling if using prebaked files. | User/GDM probes with exported and missing wallpapers. After preparation, password entry, fades and swipes cause **zero backdrop captures/reblurs**. Check crops at fractional/2× scale and power saving. |
| **3** | Replace overview radius ramp with fixed prepared layers: `features/desksOverview.js`. | During repeated open/close and gestures, radius remains constant and preparation count stays unchanged. Motion traces include input-to-first-paint delay, including the held first frame. |
| **4** | Cache shadow atlas; migrate remaining Cairo shadows: `lib/softShadow.js`, `stylesheet.css`, OSD/Wi-Fi/end-session features. | Warm popup resize performs texture draws without cap-integration shader work. Screenshot parity across scales, high contrast, banners and small/large menus; cache remains bounded. |
| **5** | Cache dynamic-color seeds/output and remove synchronous runtime disk operations: `features/dynamicColor.js`. | Warm enable reuses seed/output; app-only changes do not regenerate/reinstall shell CSS. Probe palette parity, concurrent-file-edit handling and enable/disable restoration. |
| **6** | Make Quick Insert discovery async and virtualize/reconcile results: `features/quickInsert.js`, `lib/quickInsertSources.js`. | Large recent-file fixture and complete character categories keep actor counts proportional to viewport/page size. Provider arrivals preserve focus/scroll; opening performs no synchronous directory/file checks. |
| **7** | Reduce startup imports and drawer construction: `extension.js`, direct Material imports, `features/appDrawer.js`. | GDM loads no user-only feature modules. A large app fixture populates within a frame budget; repeated refresh retains unchanged actors; disabling during pending initialization leaves no UI/hooks. |
| **8** | Scope notification updates and replace close-state polling: `features/notifications.js`, `features/lockScreen.js`, motion helpers. | With many notifications, hovering one group updates that group only. Closed tray has no minute sweep; rapid toggles/banner removal finish cleanup with zero owned sources/signals remaining. |
| **9** | Batch Tote metadata/persistence, reconcile rows and replace pointer polling: `features/tote.js`, `lib/toteDragSurface.js`. | Large Downloads fixture has bounded request concurrency and batched saves. Stationary open menu has no 30-ms timer; drag handoff, rapid Super, helper EOF and teardown probes pass. |
| **10** | Replace media waveform/ripple rasterization and bound clipboard image memory: `features/media.js`, `features/clipboard.js`, Quick Insert snapshot interface. | Playing media produces no per-frame Cairo waveform upload; hidden cards stop animation. Large image-pin fixtures remain within a defined byte budget and insert correctly after reopen/lock cycles. |

Run the existing user-session and GDM probes with screenshots and motion traces, then add counters for preparations, allocations, row creation and owned sources. Require the repository’s `state=1`, every step, `DONE`, and no `JS ERROR`/`CRITICAL` output. Use real hardware for GPU/frame-time conclusions: headless timings alone cannot establish the animation budget.
