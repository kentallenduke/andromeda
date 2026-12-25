# Spec 162: Screen saver

User, 2026-12-23, on the moving mockups: "This is perfect. Let's implement this". That lifts the feature freeze for this item only.
A moving picture with a small clock, the weather and the song that's playing, when the computer isn't in use. ChromeOS and the Googlebook
have the same thing (`ash/ambient`, `SmartDisplayPrebuilt`); no Google art, video or code is used.

On by default (`screen-saver-enabled`) with Prism & Ember (`screen-saver-scene`). Off, nothing here runs. Never on the login screen. We never write GNOME's lock, blank, dim or suspend settings.

Approved mockups: two web pages kept outside the repo, `index.html` (scenes) and `settings.html` (settings page and how it starts). They are the reference
for every look, motion and text below; when this file and they disagree on looks, the mockups win.

## Scenes

| Key value | Name | Drawn by | Pictures | Outside data |
|---|---|---|---|---|
| `dunes` | Dunes | shader | 4 | wind |
| `tea` | Tea Hills | shader | 2 | |
| `mountains` | Mountains | shader | 4 | |
| `seashore` | Seashore | shader over film | film + moon | |
| `sky` | Sky | shader | moon | weather |
| `galaxy` | Andromeda | shader | 2 | |
| `earth` | Earth | shader | 3 | place, date |
| `jupiter` | Jupiter | shader | 1 | |
| `prism` | Prism & Ember | shader | | |
| `overlap` | Overlap | actors | | |
| `photos` | Photos | actors | user's folder | |
| `drift` | Drift | actors | user's folder | |
| `clothesline` | Clothesline | shader wall + actors | user's folder | wind |

Forest was removed on 2026-12-24 (user). Its files stay in the published set 1, which older versions still download. Set 2 has no Forest files.

Tea Hills replaced Hills on 2026-12-24 (user). The user saw a moss waterfall and a wheat field (films), a crater lake and tea hills (photos) running and kept only the tea hills:
"don't move the grass at all, just the fog, and slowly. Follow the source image as much as you can. The day/night cycle is good". So midday is the photo itself, nothing but fog moves,
and the wind has no effect. "The fog should be rolling": two banks lie in the valleys, each behind the next ridge with a thin part spilling over it, billows turn over in slow whirls,
and the photo's own cloud churns above. A bank crosses the screen in about four minutes. Set 2 keeps the Hills files for older versions. Don't rebuild the other three.

- Every scene follows the clock (`uH`, 0 to 24). Shadows and light move smoothly with it; Earth uses the real sun position for its place and date.
- Wind (mph, from the weather Andromeda already has): below 6 Calm, below 18 Breezy, else Windy, with the mockup's `WIND` values and `blow()`.
  Without weather data: Breezy, a gust about every 30 s (user: "If not, no worries, we can do every 30 sec").
- Sky weather: Clear, Partly cloudy, Cloudy, Rain, Snow, Fog with the mockup's `WX` values. The sun and moon never show in Cloudy, Rain, Snow or Fog
  (user). Without weather data: Partly cloudy.
- Earth: centered on the weather location, else on the time zone's longitude at 35° north. No dot on the user's place, no Moon (user).
- Photos: one photo at a time from the folder, two upright photos side by side, 500 ms fade. Drift slides photos in from fully off screen.
  Clothesline: gusts bounce the line and swing the prints. Without a folder these use the user's Pictures folder; without any photo there, Prism & Ember shows.
- Small clock and weather bottom left, song top right, with a text shadow and never a box behind them (user). Overlap has its own big clock and shows neither.

## Settings

New page "Screen Saver" in Andromeda Settings, between Lock & Login and Hot corners, laid out as the mockup:

| Row | Key | Values (default first) |
|---|---|---|
| Live preview with a Preview button | | Preview starts the screen saver now, without locking. Disabled while the screen saver is off |
| Screen saver. "Show a moving picture when you’re not using your computer" | `screen-saver-enabled` | true |
| **When to start.** "Waits while a video plays or an app keeps the screen on" | | |
| Not in use for | `screen-saver-delay` (min) | 15, 30, 45, 60 |
| From the lock screen. "After you lock the computer yourself" | `screen-saver-lock-screen-delay` (s) | 5, 15, 30, 60, 0 = Same as above |
| Lock after 5 seconds. "Ask for your password when you come back later than that" | `screen-saver-lock` | true |
| **When to turn off the screen** | | |
| Plugged in. "How long the screen saver runs first" | `screen-saver-plugged-in-time` (min) | 60, 30, 120, 240, 0 = Never |
| On battery. "The screen turns off as usual" / "How long the screen saver runs first" | `screen-saver-battery-time` (min) | 0 = No screen saver, 5, 15 |
| (sentence under the group, as the mockup's `sum()`) | | |
| **Picture**: tiles by group Nature, Space, Andromeda, Your photos | `screen-saver-scene` | `prism` |
| Photo folder, Choose… (only with a Your photos scene) | `screen-saver-photo-folder` (URI) | empty |
| **Show on top**: Clock, Weather, Song that’s playing | `screen-saver-clock`, `-weather`, `-song` | true |

The preview at the top plays the scene's clip (`preview-<scene>.webm`) with the real clock, weather and song on top, following the switches.
GTK on Fedora has no media backend, so the preferences process decodes the clip itself with GStreamer (`appsink` to `Gdk.MemoryTexture`), off
while the page is hidden and with animations off. Without the clip it shows the tile's still. Preview sets `screen-saver-preview-requested`
(b, state key); the Shell clears it and starts, never locking for a preview.

When Screen Blank is set to Never and the switch has no user value, the row `screen-saver-never` under it says
"The screen saver doesn’t start by itself because Screen Blank is set to Never in GNOME Settings". Start anyway saves an explicit true.
The row disappears and the power summary returns. Both follow changes to Screen Blank and the switch live.

Tiles: `data/screen-saver/<scene>.jpg` (480x300), shipped in the extension. Only for a scene that needs downloaded pictures, the page
shows progress or an error with Try again (section Files).

The subtitle of "Lock after 5 seconds" is as in the table. The page also says, as a caption under the group: "With this off, the computer locks when the screen turns off."

## A. When it starts and stops

The saver is a longer version of stock's fade before blanking: the shield is modal and **not active** (`Main.screenShield._isActive` stays false), the state
`lib/lockBlank.js` already holds. gsd-power blanks the display on `ActiveChanged(true)` alone and ignores inhibitors there, so never call `_setActive(true)`
or `activate()` while a scene shows.

- **Screen Blank**: if GNOME’s `org.gnome.desktop.session` `idle-delay` is 0 and `screen-saver-enabled` has no user value,
  automatic starts wait on both the desktop and the lock screen. An explicit choice takes precedence. Preview still works.
  Changing this rule leaves a running saver or preview alone.
- **Pending**: enabled, automatic starts allowed, mode `user` or `unlock-dialog`, and the current power source has a running time (plugged in always; battery only when
  `screen-saver-battery-time` > 0). `power.js`-style UPower state, as Andromeda already reads it.
- **Desktop timer**: inhibitable `shield.idleMonitor.add_idle_watch(N min)`. While pending and unlocked, `ScreenShield._onStatusChanged(IDLE)` is swallowed, so
  GNOME's own idle-delay (5 min here) doesn't blank first.
- **Before it starts**: a 2 min idle watch while pending takes SessionManager inhibit flag **4** (suspend). Released on activity or when no longer pending.
  Never flag 8 here: it would pause our own timer. The stock dim still happens until the saver starts.
- **Start**: `shield._becomeModal()`; if that fails, do nothing and try again at the next idle. Then the cover at opacity 0, `shield._hidePointer()`,
  `add_user_active_watch`, inhibit flag **8** (idle; this also ends the dim), and drop flag 4 once 8's cookie is there. On an empty desktop, copies of the wallpaper cover the
  bars, icons and widgets over 1300 ms, then after 500 ms the wallpaper turns into the scene over 2600 ms. With windows open, everything fades together
  (2800 ms), so no window is moved. The scene settles from scale 1.05 over 3600 ms (3400 with windows open), and the clock, weather and song come in over 1200 ms,
  about 2 s after the scene starts to show (`lib/screenSaver/intro.js`). The start ends when the cover is opaque and the scene has settled
  (5400 ms, 3400 with windows open). A scene that loads late fades in over 600 ms. Activity during this: `shield.deactivate(false)`, session not locked.
- **Lock**: user, 2026-12-24: "yes but follow windows where it locks after 5 seconds of the lock screen". As on Windows, the session locks 5 s after the start is over
  (cover opaque, scene settled). The timer is monotonic. Earlier activity fades the saver out and returns to the desktop without a password.
  Suspend, the time limit and unplugging during those 5 s follow GNOME's own lock settings. If `screen-saver-lock` is on and GNOME allows locking,
  `shield.lock(false)` runs synchronously under the cover when the timer fires.
  LockBlank must not arm its own watch then. If `lock()` leaves the shield unlocked (no password, lockdown), go on unlocked.
- **From the lock screen**: while pending, LockBlank's watch fires after `screen-saver-lock-screen-delay` (0 = the desktop delay) and starts the saver
  instead of the 15 s blank. Only while locked and not active. Once the display has been off, stock rules apply until unlock. Not pending: today's 15 s blank.
  The big lock clock shrinks into the corner over 1900 ms while the wallpaper turns into the scene over 2600 ms.
- **End** on any key, pointer motion (more than 3 px; not a crossing from a relayout), button, touch or scroll. From start until the exit fade ends, a
  `Clutter.Event` filter stops KEY, BUTTON, TOUCH, SCROLL and MOTION events (never crossings), so the first key never lands in the password or a window.
  (`captured-event` doesn't work here: the shield's grab dispatches inside `uiGroup` and skips it.)
  Escape and media/brightness keys: volume and brightness keys still work and don't end it.
  Locked: `shield._dialog.activate()` under the cover, 250 ms fade, then the password entry gets focus. Unlocked: 250 ms fade, then `shield.deactivate(false)`.
- **Time limit** (wall-clock deadline, checked on a timeout and on resume), or unplugged with no battery time:
  locked: `shield._activateFade(shield._shortLightbox, 300)`; unlocked: the original `_onStatusChanged(PresenceStatus.IDLE)`, so GNOME's own lock and
  lock-delay settings apply. The cover goes once the lightbox is active. If neither turned the screen black within 2 s, `shield.activate(false)`.
- **While an unlock finishes** (stock has dropped the shield's grab but stays locked until its 250 ms slide ends; an unlock from outside, such as `loginctl` or a phone, takes
  this path): nothing blanks the screen and the saver doesn't start. Stock turns its lightboxes off before the slide and drops the wake watch after it, so one
  turned on in between stayed black over the unlocked desktop for good. LockBlank turns both off again when the unlock ends, and when it is released during the slide.
- **Extension rebase**: when the session locks, GNOME disables extensions that aren't allowed on the lock screen and re-enables every extension after them, Andromeda included.
  The opaque cover, the input filter, the idle inhibitor and the start time carry over to the new instance through a bridge with a 4 s fail-safe; the scene then fades in from black.
- **Sleep**: in LockBlank's `loginManager.emit` override, stop the saver without animation, and when locked `_activateFade(short, 0)` so the Shell's delay inhibitor is released.
- **Anything that goes wrong** (a scene throws, no first frame within 4 s, a draw error): next in the chain is Prism & Ember, then Overlap, then plain black. Locking, the time
  limit and the inhibitors don't depend on a scene: they run from the state machine, which never awaits one.
- Turning the extension or saver off, signing out and restarting Shell release both inhibitors (gnome-session drops them with our bus name on a crash).
  A late `Inhibit` reply is released at once.
- During a Shell extension rebase, a locked saver keeps its opaque cover and idle inhibitor for up to 4 s. The new instance resumes
  from the original start time and fades the reloaded scene in from black over 600 ms when animations are enabled.
  Input in the gap dismisses the saver and opens the empty password prompt.
- Known limits: apps that lock on `ActiveChanged` instead of logind's `LockedHint` lock only when the screen turns off. Between the usual idle time and the
  end of the saver's 5 s grace period the computer isn't locked; the settings page's times say so.

`lib/screenSaver/policy.js` is the pure state machine (events in, actions out, injected clock) with unit tests for every arrow above. LockBlank becomes shared and
refcounted (`acquireLockBlank()`), because the lock-screen feature can be off. `features/screenSaver.js` runs the actions.

## B. The cover

- One black stage-sized `Clutter.Actor` in `Main.uiGroup`, on top, `reactive` so nothing under it is picked. The scene fills the primary monitor; other monitors stay black
  (they show their wallpaper until it fades, when starting from an empty desktop).
- Re-raise after `child-added` on uiGroup, from a Meta later, but never above a visible shield lightbox. Monitor changes rebuild the scene for the new size.
- The shield's modal already holds unredirect. No extra hold. Notifications and OSDs stay under the cover, except the volume and brightness OSD.

## C. Drawing

`lib/screenSaver/host.js`: `new SaverHost({cover, monitor, settings, extension, data})`, `await host.load(sceneId)` (hidden first frame drawn), `host.start()`,
`host.stop()`, `host.destroy()`. It owns the scene, the overlay and the pacer.

A scene is a class with `static fps`, `async load(cancellable)`, `actor`, `tick(seconds, hour)`, `destroy()`. `tick()` may only set transforms, opacity and uniforms; never anything that queues a relayout.

- **Shader scenes** (`lib/screenSaver/shaderScene.js`): one `Cogl.Pipeline`, up to 4 mipmapped layers, `HEAD + SCENE_SHADERS[id]` as a FRAGMENT snippet with `MAIN` from
  `lib/screenSaver/shaders.js`, drawn into one `Cogl.Offscreen` and shown with `Clutter.TextureContent` on a plain actor. Own `uniform sampler2D` names are set with
  `set_uniform_1i(loc, layer)`. JPEG and PNG files decode with `GdkPixbuf.Pixbuf.new_from_stream_async`.
- **Pacing**: one `GLib.timeout_add` at the scene's fps. It skips a tick while the last frame hasn't been painted. No timelines or eases while a scene runs.
  Frame rates: 30 for Dunes, Clothesline, Drift, Prism & Ember, Jupiter and Overlap; 25 Seashore; 20 Tea Hills, Mountains, Sky, Earth and Galaxy; Photos 30 while zooming.
  On battery at most 15 (Seashore 25).
- **Size**: the monitor's physical pixels, at most 2.3 megapixels. If over 20% of ticks are skipped in 3 s, the size goes to 0.75, then 0.5, then the rate halves. Never back up in a run.
- **Garbage**: `tick()` creates no GObject or boxed wrapper. Reuse arrays for uniforms.
- **Overlay**: native St labels with `text-shadow`, sizes from the mockup's `.info` and `.song`. It moves by up to 8 px every minute (OLED).
- With animations off (reduced motion): one still frame just after each wall-clock minute boundary.

## D. The Seashore film

`screen-saver-film.js`, a separate `gjs -m` process, so a decoder fault can't take down a locked Shell: `filesrc ! matroskademux ! vp9dec ! videoconvert ! video/x-raw,format=I420 ! appsink`,
seamless loop, writing 3 slots of 1920x1200 I420 into one file in `$XDG_RUNTIME_DIR/andromeda/`. The Shell maps it and asks for the next frame over stdin; the answer on stdout is the slot number.
The Shell uploads Y, U and V as three R8 textures with `set_data`/`set_region` on textures it keeps, and the shader converts (BT.709, limited range). The scene keeps
`seashore.jpg` until the first film frame; if the helper exits or a plugin is missing it stays on that still; one restart per run. The helper exits when stdin closes.

The source is a handheld phone pan. Set 1 only followed the rock with a smoothed shift, so tilt (22 px across the picture) and shake (3.6 px) stayed in and the camera seemed to move
(user, 2026-12-24: "jittery"). Set 2 (2026-12-24) solves the camera's rotation for every source frame from the rock and the horizon, draws each frame into one level view and evens out the phone's exposure steps:
the rock stays within 0.14 px. The horizon still moves by up to 4 px, which is mostly swell.

## E. Photos

`overlap.js`, `photoScenes.js` (Photos, Drift, Clothesline) follow the mockup's `over()` in index.html line by line: same sizes (`cqw` = 1% of the monitor's width), times and formulas. Photos are found with an async enumerate of the
folder (JPEG, PNG, WebP, HEIF, JXL and AVIF by content type, subfolders to depth 3, at most 2000, shuffled), decoded off the main thread one at a time at the size they show at, honoring EXIF orientation. Each pass reshuffles the decodable files and starts with a different photo from the previous pass's last photo when possible. A failed decode drops that file for the run. Folder on an unmounted disk: Prism & Ember.

Photos prepares the next layer during the 30-second hold. The current layer stays visible until the next is ready. During the fade, the lower layer stays opaque, and the old photo textures are released after the fade. A portrait left over at the end of a pass displays alone. A one-photo folder stays on the same photo.

Drift decodes one spare ahead, not one that another card shows, and replaces a card only after it wraps fully off the screen. Clothesline keeps each print for the run. Each scene holds at most 12 decoded photos or photo textures, with one photo upload per idle.

## Files

The scene pictures don't ship in the extension (wallpaper rule: keep the download small). They are one set, version 3:

- Address: `https://github.com/kentallenduke/andromeda/releases/download/screen-saver-scenes-3/<file>`. A published set never changes. A new set gets a new number.
- On disk: `$XDG_DATA_HOME/andromeda/screen-saver/3/<file>`. Manifest in the extension: `data/screen-saver/scenes.json` (`{version, base, files: [{name, size, sha256}]}`).
- **When**: only while enabled and the chosen scene needs pictures from the set. Choosing such a tile, turning the switch on with that scene,
  or pressing Try again requests a check even if an older set said ready. These requests can use a metered connection.
  Choosing a scene that needs none stops a running download.
  At sign-in the saver checks automatically and downloads missing files at most once a day on an unmetered connection.
- Before checking the network, copy missing files from older numbered folders, newest first. Use only regular files of the manifest size
  and skip symlinks. The usual size and SHA-256 checks decide which files to keep. Failed copies and mismatches need a download.
  Unchanged scenes from older sets work offline.
- One file at a time into `<name>.part`, resumed with a Range request, size and sha256 checked, then renamed. Only `github.com` and its `*.githubusercontent.com` redirect, HTTPS only. A stalled transfer gives up after 30 s and retries when the network changes.
- A scene is usable once all its files are verified. Until then, or offline, the chosen scene falls back to Prism & Ember; the page keeps the choice and says "Downloading pictures… 45%" or "Couldn’t download the pictures. Try again".
- Turning the feature off keeps the files. Uninstall removes `$XDG_DATA_HOME/andromeda/screen-saver/`, older set numbers go after a newer set is complete.

`lib/screenSaver/sceneFiles.js`:
```js
export function needsPictures(scene);         // the scene uses files from the set
export function sceneReady(name);            // sync, from the last verify; name is a scene key value
export function scenePath(file);             // absolute path of a file of the set
export class SceneDownload {                 // GObject-free; runs in the Shell
    constructor({settings, changed});        // changed({state: 'idle'|'checking'|'downloading'|'ready'|'error', done, total, error})
    start({userAsked = false} = {});         // only for scenes that need pictures
    cancel();
    destroy();
}
export async function verify(cancellable);   // fills sceneReady(); size check each time, sha256 once per file mtime
export async function removeScenes();        // Uninstall
```
The preferences page is another process: the Shell mirrors the state in the string key `screen-saver-download` (`ready`, `error`, or `downloading 45`), and Try again sets `screen-saver-download-requested`.

| Scene | uD | uN | uC | uS |
|---|---|---|---|---|
| Dunes | dunes.jpg | dunes-map.png | moon.jpg | dunes-shape.jpg |
| Tea Hills | tea.jpg | tea-map.jpg (tea hill and beyond, the photo's cloud, beyond the forest hills) | | |
| Mountains | mountains.jpg | mountains-map.png | moon.jpg | mountains-shape.jpg |
| Seashore | film Y (still: seashore.jpg) | film U | moon.jpg | film V |
| Sky | | | moon.jpg | |
| Andromeda | galaxy.jpg | galaxy-stars.jpg | | |
| Earth | earth-day.jpg | earth-night.jpg | earth-maps.jpg | |
| Jupiter | jupiter.jpg | | | |

Also `seashore.webm`, `preview-<scene>.webm` for all 13, and `CREDITS.md`. Earth and Jupiter wrap horizontally (REPEAT); the rest clamp.

## Checks

`gjs -m tools/screen-saver-test.js` (policy, wind, sun position, palette, fallback chain), and probe step `screenSaver`:
first key and click reach neither the password nor a window; `GetActive` stays false; both inhibitors are gone after every way out, including `disable()` in the middle and a late reply;
activity in the intro or the grace period leaves the session unlocked; the next start gets the full grace period;
no desktop pixel in any frame around `lock()`; a throwing scene still locks and still blanks; unplugging before and during; the time limit locked and unlocked; a blank during the unlock slide; sleep locked and unlocked; a monitor change; scale 1, 1.667 and 2 with Large Text.

## Known limits
- With "Lock after 5 seconds" on, the saver uses its own 5 s timer instead of GNOME's lock-delay.
- Turning the lock off and on again by command while the saver runs starts the 5 s again. Settings can't do it, since using it ends the saver.
- Turning the feature off by command while the saver runs (Settings can't, since using it ends the saver) shows the lit desktop or lock screen instead of turning the screen off.
- With the Lock screen feature off, turning the saver off by command right after locking can leave the lock screen lit until the next idle event.
- A photo scene, Drift or Overlap that throws while painting (not while loading) isn't replaced by the next scene in the chain. Input, locking and the time limit still work.
- A Preview click in the moment after switching the saver on, before the Shell has loaded the feature, does nothing. The next click works.
- Volume and brightness pop-ups stay hidden during the short gap of an extension rebase. The keys still work.
- Turning the saver on from outside Settings while its page is open on a metered network downloads the pictures as if the switch had been pressed.

## Possible later: your own video

Not planned. The user asked for it on 2026-12-24 and canceled it the same day, but wanted the idea kept.

- A **Video** choice next to Photo Folder, with a file row. Any length: the film helper reads from disk one frame at a time, so a long video costs no more memory than a short one.
- The helper would need `uridecodebin` in place of its fixed VP9 chain, scaling to 1920x1200 with the edges cropped, no sound, and a loop with a short cross-fade.
- The scene is the film as it is, with no day and night grading. A file that is missing or can't be played falls back like any other scene.
- To settle first: codecs Fedora doesn't ship, HDR video, and battery use (a hardware decoder where there is one).

## *Rev 2* More start times, on battery by default, a smooth way back to the lock screen (user, 2026-12-25)
User: "'Not in use for' should have way more options and be a dropdown (1, 5, 10, 15, 30, 1 hour, 2, 4, 8, forever). On battery, screensaver should be
enabled by default. These should follow the GNOME rules", and "There are also no effects when coming from the screen saver to the lock screen. It should be a lot smoother".
Where this section and the ones above disagree, this one wins.

**Not in use for** is an `Adw.ComboRow` like the rows below it: 1, 5, 10, 15 (default), 30 minutes, 1, 2, 4, 8 hours, Forever.
`screen-saver-delay` has range 0 to 480, 0 = Forever. An older or custom value such as 45 stays and shows as its own entry, as the other rows do.
- Forever: the saver never starts by itself on the desktop. It isn't pending there, so GNOME's own dim, blank, lock and suspend run as usual and nothing is inhibited or swallowed.
  After the user locks the computer it still starts after `screen-saver-lock-screen-delay`; with that on "Same as above" it doesn't, and the stock 15 s blank applies. Preview works.

**On battery**: `screen-saver-battery-time` defaults to 5. GNOME's rules win there:
- The desktop timer is the shorter of the chosen time and GNOME's Screen Blank (`idle-delay`, when not 0).
- Flag 4 (suspend) is never taken on battery, and is released on unplugging.
- While the saver runs on battery, it ends no later than GNOME's Automatic Suspend would come (`sleep-inactive-battery-type` other than `nothing`, `sleep-inactive-battery-timeout`
  above 0, counted from the last input, not from the start of the saver). It ends like the time limit, which releases flag 8 so GNOME suspends.
- We only read these GNOME settings and never write them.

**Plugged in**: as before. The chosen time replaces Screen Blank, and suspend is held while waiting.

**Back to the lock screen** (locked exit, animations on): one movement of 700 ms, the start in reverse.
- The scene fades out over the lock screen's wallpaper with `INTRO_EASE` while it scales from 1 to 1.04 about its center. Its small clock, weather and song fade out in the first 200 ms.
- The dialog's own change from clock to password plays where it can be seen: it starts at the clock page and runs 500 ms after a 100 ms delay, so the clock lifts away as the password box comes in.
- The password entry has focus and the input filter ends after 250 ms, as before: the exit's look must never delay or swallow typing. What is left of the cover then is a
  non-reactive picture that finishes by itself. Locking, unlocking, sleep, a new start, `disable()` and an extension rebase remove it at once and leave the dialog on its final page state.
- If the login service hasn't asked its question yet, the handoff uses GNOME's preemptive input to keep keys typed while the password entry is hidden.
  A return to the clock or a swipe restores the stock stack's progress setter at the current position and lets the dialog finish the movement itself.
- Known limit: when a verification fails within the 250 ms before the handoff (a rejected fingerprint, say), keys typed before the retry asks its question can be lost.
  Stock GNOME also keeps the entry insensitive then.
- Back to an unlocked desktop, and with animations off: unchanged.

## *Rev 3* Prism & Ember follows the wallpaper (user, 2026-12-25)

"the prism and ember screensaver doesn't follow the time of day. Also the blurring is wrong"

`pal()` blended between stops all day and night, so 3 AM already looked like dawn. The shader never blurred what was behind the glass.

The user chose mockup B, "Like the wallpaper". This section wins over the older mockup for Prism & Ember.
As in spec 81, the four looks start at 06:00, 11:00, 17:00 and 21:00 local time. Each starts with a one-minute
smoothstep fade from the previous look, then holds until the next fade. The 21:00 look lasts through midnight to 06:00.

The glass blurs its backdrop analytically. It evaluates the panes behind it with wider edges at a point slightly closer
to the glass pane's center, enlarging the backdrop a little. This takes no extra pass or texture.

The Settings preview plays `data/screen-saver/prism.webm`, which ships with the extension: the published set's `preview-prism.webm` shows the old look, and
this scene moves there without a download now. The clip swings 1.8 s of scene time back and forth over 10 s, so it loops without a jump.

## *Rev 4* Prism & Ember has a betta (user, 2026-12-25)

User: "what if we instead used the betta fish variant? How would that look like with the fish floating by?", then after eight mockup rounds "Else everything else is good",
and "this screensaver should be the default one". It replaces the Prism & Ember scene in place, so the key value, the name and the default (`prism`) don't change.
Where this section and Rev 3 disagree, this one wins; the four looks and their one-minute fades stay.

- **Scene:** Andromeda Outline's look. Seven lit triangle outlines on the look's own colors, and a glass betta that swims freely in depth.
- **Fish:** a 3D mesh built in code (`lib/screenSaver/bettaMesh.js`), drawn with a depth test to its own picture, then laid over the scene. No picture file.
- **Motion** (`lib/screenSaver/betta.js`, pure and seeded): it cruises, hovers, looks around, comes to look at the viewer, and turns in tail strokes. Rules that always hold:
  - It never leaves the screen, fin tips included.
  - The five sharp triangles are solid glass at one depth. It gets behind them only by swimming round through the open water on the left or right, never through them.
  - Nearer is larger, from .40 to .77 of the mesh's size.
  - Its bubbles have depth, and are behind it whenever it faces away.
- **Refraction:** seen through a sharp triangle, the fish is squeezed at the edge and stretched just inside it, with a slight color split. No part of it is ever hidden or doubled:
  the bend ends before the inner corners, and where triangles overlap the picture goes through one after another.
- **Clock:** the triangles and the fish share one clock, the fish's own time, because the motion rules depend on where the glass is.
- **Shape of the screen:** the scene is composed on 1280x800 units. A screen narrower than 16:10 zooms out until all 1280 fit; a wider one shows more at the sides.
- **Speed:** 30 fps, on battery too (15 fps makes swimming stutter). The adaptive size applies to the scene; the fish's picture keeps its size.
- **Animations off:** one still, as for the other scenes.
- **Building the mesh** yields to the main loop, so starting the saver never blocks the Shell for more than a few ms at a time.
- **Settings:** the clip and still in `data/screen-saver/` show the new scene. In the clip the fish swims one circle in depth in 12 s, so it loops without a jump.
- **Shader programs:** Cogl finds a built program by its snippet objects, so the snippets are made once and shared by every start of a scene.

Measured on the user's laptop at 2560x1600 (scene 1918x1198), finished on the GPU: 6.6 ms a frame, 5.5 ms before; at the smallest adaptive size 2.5 ms, 1.4 ms before.
The first start in a session compiles the shaders and stops the Shell once for 200 to 270 ms on a slow core (105 to 115 ms before); later starts 15 to 18 ms.

Known limits:
- A graphics chip more than about 13 times slower than that laptop's can't reach 30 fps even at the smallest size; the rate then halves, as for the other scenes.
- On a portrait screen the whole scene shrinks to the width, so the fish is small.
