# 22 Magic Pointer on-device vision (NPU) (user request 2026-11-03)

"For magic cursor, can you make it take advantage of the device's NPU if it has one?"
The Googlebook finds objects under the pointer from a screen capture with on-device ML
(segmenter + OCR clusters, see spec 13), not accessibility. Do the same, preferring the NPU.

## Runtime and devices
- Helper process `magic-pointer-vision.py` (Python 3, OpenVINO + numpy; Pillow optional),
  JSON lines over stdin/stdout like `magic-pointer-helper.js`; spawned lazily by
  `features/magicPointerOverlay.js`, killed in disable(). Never imported by the shell.
- Interpreter: `python3` with `import openvino` (Fedora `python3-openvino`); if that fails,
  the helper replies `{"ready": false, "reason": ...}` and Magic Pointer keeps using AT-SPI
  only. Developers can point the setting `magic-pointer-vision-python` (s, default '') at
  another interpreter (e.g. a venv with the pip wheel).
- Device order: setting `magic-pointer-vision-device` (s, choices auto/npu/gpu/cpu/off,
  default auto). auto = first of NPU, GPU, CPU in `Core().available_devices`. NPU needs
  static shapes: reshape the encoder to [1024,1024,3] and OCR det to [1,3,640,640] before
  compiling. Use `CACHE_DIR` = ~/.cache/andromeda/ov-cache so NPU/GPU blobs compile once.
  Report the device actually used in the hello line.
- Prefs (Magic Pointer group): "On-device vision" row: combo Auto/NPU/GPU/CPU/Off, subtitle
  shows the detected device ("Using Intel NPU" / "NPU not available: install
  intel-npu-driver" / "OpenVINO not installed") from the helper's hello.

## Models (downloaded on first use, ~49 MB, to ~/.local/share/andromeda/models)
Pinned URL + SHA-256; download in the helper with urllib, verify, atomic rename; refuse a
mismatch. Licenses go in NOTICE.md.
- MobileSAM encoder (MIT, Acly/MobileSAM):
  https://huggingface.co/Acly/MobileSAM/resolve/main/mobile_sam_image_encoder.onnx
  580f5fb648ea1062c0aabc26217aed56921985f03f0cbbd852bba81d760cc749 (28157093 bytes).
  Input `input_image` HWC float RGB 0-255, longest side 1024, zero-padded; output
  embeddings [1,256,64,64].
- MobileSAM decoder (MIT): .../resolve/main/sam_mask_decoder_single.onnx
  93915fc7c993ab9d59ab8c9ccd3bce37f7509c81ab4150a74abd4d2abbd8570d (16501323 bytes).
  Inputs image_embeddings, point_coords [1,N,2] (in the 1024 frame), point_labels [1,N],
  mask_input zeros [1,1,256,256], has_mask_input [0], orig image size [2] (h,w).
- PP-OCRv4 text detection (Apache-2.0, SWHL/RapidOCR):
  https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx
  d2a7720d45a54257208b1e13e36a8479894cb74155a5efe29462512d42f49da9 (4745517 bytes).
  Input NCHW 0-1 normalized (ImageNet mean/std), output probability map; threshold 0.3,
  connected components -> boxes, unclip ~1.5x height; merge boxes on the same line
  (vertical overlap > 50%, gap < 1 line height) into line clusters.
Measured on this laptop's CPU (OpenVINO 2026.4): encoder 330-440 ms, OCR det 25-58 ms.

## Flow
1. Overlay open: capture the pointer's monitor (Shell.Screenshot.screenshot_area into a
   PNG in $XDG_RUNTIME_DIR/andromeda, 0600, deleted after the helper read it), send
   `{"op": "encode", "id", "path", "scale"}`. The helper encodes (SAM) and runs OCR det,
   replies `{"op": "encoded", "id", "ms", "textLines": [[x,y,w,h], ...]}`.
2. Hover: while an encoding for the current capture exists, each coalesced pointer
   position (one per frame at most, drop stale) sends `{"op": "segment", "id", "x", "y"}`;
   the helper runs the decoder with that point (label 1), thresholds the best mask, returns
   its bounding box in monitor logical px. If the pointer is inside an OCR line box, prefer
   the line box (text snaps to whole lines, as on the Googlebook). Discard boxes smaller
   than 12 px or larger than 90% of the monitor; then fall back to AT-SPI's element.
3. Combination with AT-SPI: if both exist, take the smaller box that contains the pointer.
4. Everything stays local; nothing from vision leaves the machine (only the user's chosen
   selection goes to the assistant, as today).
## Probe
`PROBE_MODE=magic-pointer` (or the existing section): stub the vision helper with a fake
script that replies fixed boxes; check hover uses the vision box when inside it, falls back
to AT-SPI when the helper reports ready=false, coalesces segment requests to <= 1 per
frame, deletes capture PNGs, kills the helper on disable. A standalone test
`tools/vision-test.sh <python>` runs the real helper on a probe screenshot with
device=cpu and checks it returns a box for a known UI element and text lines.

## Rev 2 (2026-11-09)

GPU compiles use f32: on the Intel iGPU, f16 produced 80,789 OCR pixels above 0.3
against 9,299 on CPU. With f32 the output matched CPU (mean absolute difference 0.00000).

Known issue, not fixed by f32: `compile_model` on the GPU occasionally segfaults inside
OpenVINO 2026.4.1 (`IStreamsExecutor::Config::update_executor_config`), with the same stack
at f16 and f32. Seen 3 times in about 60 helper starts; a restart works.

`tools/vision-test.sh` generates its own screenshots and checks each real device kind:
always CPU, plus GPU when listed; NPU selection and fallback are checked without real NPU inference.

## Rev 3 (2026-11-09)

The helper now treats a string `EXECUTION_DEVICES` as one device, as returned by the NPU
plugin. On this laptop the NPU encodes in about 210-250 ms, against about 305 ms on the GPU
and 400 ms on the CPU, and matches CPU results to within a pixel. The real inference test
also runs NPU when the compiled Auto handshake selected it.

The Magic Pointer page has a "Vision processor" row for debugging (Auto, NPU, GPU, CPU).
Its subtitle reads the last helper status and never spawns the helper.

## Rev 4 (2026-11-09) Suggestion chips that fit the selection

User request: "dynamic suggestions based on the content magic pointer picks, e.g. Nano Banana for pictures if Gemini is selected or 'what's the solution' for math problems", then "I'm fine with you starting the classifier and picture-or-text".

The three chips under a single selection depend on what was selected and on the assistant. Everything stays on the device. Multiple selections keep today's Compare chips and are not classified. The wording is ours: never copy Google's prompts.

### Measured on this laptop (Core 5 320, 2026-11-09)
CLIP ViT-B/32 int8 with zero-shot category vectors, 104 generated crops with the rule below: 76 right, 18 generic, 10 wrong. Five of the wrong ones were photos read as `ui`, which now give generic chips. That leaves four equations read as code and one table read as `ui` (generic). The crops were generated, so real accuracy is still unknown.

Preprocessing plus inference on the CPU: median 54 ms, worst 150 ms. On the NPU this int8 model returned an all-zero vector, and compiling for the GPU hit the crash in Rev 2 twice in a row. **The classifier always runs on the CPU, whatever the Vision processor setting says.**

Text detection alone can't identify a picture: photos on a simulated 2560x1600 screen had coverage from 0 to 1. Very low coverage does rule out text (every text crop was at least 0.25), which is how it is used below.

### Model and category data
- `CLASSIFIER_MODEL` in `magic-pointer-vision.py`, separate from `MODELS`: `clip-vit-base-patch32_vision_int8.onnx`, https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/vision_model_int8.onnx, SHA-256 `0ab0c1b3ace708e539633af1744d5a95247fe4e14d3e08ff197ef82a6cb9bd93`, 88648877 bytes, MIT. Input `pixel_values`, reshaped to [1,3,224,224]; output `image_embeds`. Add it to NOTICE.md beside the others.
- `magic-pointer-classes.json` (already in the repo, next to the helper) holds one unit vector per category: `math`, `code`, `data`, `prose`, `foreign`, `picture`, `ui`. `tools/vision-classes.py` regenerates it. The helper needs no text model or tokenizer.

### Helper
1. Keep the RGB capture as `self.image` during `encode`. Drop it when an encode starts and on `clear`.
2. After the hello line, start one daemon thread. It finds or downloads the model through the same checked download path as `MODELS` (share the code), reads the category file, compiles on `CPU` with `{"CACHE_DIR": <the ov-cache>, "PERFORMANCE_HINT": "LATENCY"}`, then assigns `self.classifier` as its last step. It never writes to stdout. A failure of any kind leaves `self.classifier` as `None` and object selection working. With `ANDROMEDA_VISION_MODELS` set, a missing classifier model is such a failure and never a download. `model_paths()` and the existing models behave exactly as today.
3. New request `{"op": "classify", "id", "key", "x", "y", "width", "height"}` with the rect in the same monitor-logical frame as `segment`. Reply, always, with `{"op": "classified", "id", "key", "category": <string or null>, "confidence": <number or null>, "coverage": <number>, "ms"}`. It never emits `op: "error"`, because the overlay treats an error with the current id as a dead helper: catch everything and reply with `category: null`. Also `null` when the id isn't the current capture, the classifier isn't ready, or the clamped crop is under 16 capture pixels on a side.
4. Decision, exactly as measured:
   - `coverage`: the fraction of the rect covered by the union of `self.lines`, using a boolean mask in logical pixels.
   - Crop the capture. With `f = int(max(h, w) / 224)`, if `f > 1`, shrink by averaging `f`x`f` blocks (trim the remainder). Scale with the existing `resize()` so the long side is 224 (other side `max(1, round(...))`). Center on a 224x224 canvas filled with the per-channel median of the shrunk image's first and last rows. Normalize with mean (.48145466, .4578275, .40821073), std (.26862954, .26130258, .27577711), CHW float32. No Pillow.
   - Unit-normalise the embedding, `scores = 100 * (vectors @ embedding)`, softmax in a way that can't overflow.
   - If `coverage < 0.10`, zero `math`, `code`, `prose`, `foreign` and renormalise.
   - If the top probability is at least 0.50, the category is its name. Otherwise `picture` when `coverage < 0.10`, else `null`.

### Chips
New `lib/magicPointerChips.js` with no Shell imports, exporting `chipLabels(category, providerId, selectionCount)`:

| Category | Chips, in order |
|---|---|
| `math` | What's the solution? / Solve this step by step / Explain how this works |
| `code` | Explain this code / Find bugs in this / Suggest improvements |
| `data` | Explain this data / What stands out here? / Summarize the key numbers |
| `prose` | Summarize this / Explain this / Translate this |
| `foreign` | Translate this / Summarize this / What language is this? |
| `picture` | image chip / What is this? / Find similar |
| anything else, `ui`, `null` | What is this? / Explain this / Find similar |

Image chip: Gemini "Edit this with Nano Banana", ChatGPT "Edit this image", Claude "Describe this in detail". Two or more selections return today's three Compare chips.

### Overlay
`features/magicPointerOverlay.js`, in `_refreshPrompt`:
- Build the three chips as today with the generic labels, at opacity 0 and with `reactive` and `can_focus` false, so the prompt's height and position never change afterwards and a chip can't move under the pointer.
- Reveal runs today's entry eases, after setting each chip's label, `accessible_name`, `reactive` and `can_focus`. A click sends the chip's current label.
- A single selection remembers its result on the item (`item.category`, `undefined` until answered, `null` is an answer), so a refresh or a restored draft reveals at once with no new request.
- Reveal at once, with generic labels, when nothing can answer: more than one selection, device `off`, `_visionUnavailable`, or no helper.
- Otherwise send `classify` as soon as the current capture is encoded (from `_refreshPrompt`, or from the `encoded` reply if the selection came first) and arm a 300 ms `GLib` timeout from the moment the chips were built. Whichever comes first, the matching `classified` reply or the timeout, reveals. A reply with a stale `key` or arriving after the reveal is ignored, though a reply for a still-selected item may be stored on it for the next refresh.
- Each `_refreshPrompt` cancels the previous wait. `close()`, `_stopVision()`, `_visionFailed()` and `destroy()` remove the timeout. A helper that dies during the wait reveals generic chips if the overlay is still open.
- No new settings key or prefs row: the Vision processor row already turns vision off.

### Tests
- `tools/vision-test.py` (fakes, no model): the decision rule at both thresholds and the low-coverage zeroing, coverage on overlapping lines, the crop shrink and pad, `classify` returning `null` for a stale id, an unready classifier and a tiny rect, an exception inside classification giving `null` and never `error`, and `magic-pointer-classes.json` holding seven 512-long vectors of length 1 within 0.001.
- `tools/probe/magic-pointer-vision.js` answers `classify`, with the category and delay controllable from the probe, and the probe's existing Magic Pointer vision section checks: chips hidden and unreactive before the reply; Gemini with `picture` gives the Nano Banana chip first, Claude none; `math` gives "What's the solution?"; two selections send no `classify`; a reply slower than 300 ms leaves generic chips and is ignored; a stale key is ignored; vision off reveals generic chips at once; a refresh sends no second request; the timeout is gone after close.

A selection remembers the capture it came from. A draft restored before its answer arrived keeps generic chips, because the helper now holds a newer capture than the selection's pixels.

## Rev 5 (2026-11-29) The Vision processor row is current

On the desktop the user installed `python3-openvino`, but the Magic Pointer page's "Vision processor" row kept saying
"OpenVINO not installed". The row only reads `$XDG_RUNTIME_DIR/andromeda/vision-status.json`, which the Shell writes
when Glint starts the vision helper, so it shows the last result from before the install. The Shell also latches a
failed hello (`_visionUnavailable`) for the whole session, so Glint wouldn't retry until a setting changed or the user
logged out. The helper's `--hello-only` check (imports OpenVINO and lists devices, no models; 0.15 s here) and
`visionCommand(path, settings, true)` already exist; the prefs row lost its caller in the preferences cleanup (84f9dba2).

- **Prefs** (`prefsPages.js` `_visionDeviceRow`): run the hello-only check when the row is built and on every
  `changed::magic-pointer-vision-device` and `changed::magic-pointer-vision-python`: `Gio.Subprocess` of
  `visionCommand(this.path, settings, true)` with `STDOUT_PIPE | STDERR_SILENCE`, `communicate_utf8_async` with a
  `Gio.Cancellable`. A new check cancels the previous one; row `destroy` cancels it too. Skip it while the device is `off`.
  Parse the first stdout line as JSON; a spawn error, non-JSON or empty output counts as "no fresh result". Prefs never
  writes the status file.
- **Subtitle rule** as a pure exported function in `lib/magicPointerVision.js`,
  `visionRowSubtitle(saved, fresh, requested, python)`, where `saved` is the parsed status file (or null) and `fresh`
  the hello-only reply (or null). `sync()` and the file monitor both call it with the latest fresh result:
  - `requested === 'off'` → `visionSubtitle({}, 'off')`.
  - saved matches when `saved.requested === requested` and `(saved.python ?? '') === python`.
  - fresh not ready → `visionSubtitle(fresh, requested)` (for example "OpenVINO not installed").
  - fresh ready, saved matches and `saved.hello.ready` → `visionSubtitle(saved.hello, requested)` (the device the
    Shell actually used, including a fallback).
  - fresh ready, saved matches, saved not ready and its reason starts with `OpenVINO not installed` → `visionSubtitle(fresh, requested)`
    ("Detected CPU"): that failure is out of date.
  - fresh ready, saved matches, any other saved failure → `visionSubtitle(saved.hello, requested)`: a real runtime
    failure (timeout, inference error) stays visible.
  - fresh ready, saved missing or not matching → `visionSubtitle(fresh, requested)`.
  - no fresh result → today's behavior: saved matching → `visionSubtitle(saved.hello, requested)`; saved not matching →
    `Applies the next time Glint opens`; no saved status → the row's default subtitle.
  The row's default subtitle stays while the first check runs.
- **Shell** (`features/magicPointerOverlay.js`): when a hello is `ready: false` with a reason starting with
  `OpenVINO not installed`, also set `this._visionMissing = true`. When Glint opens, if `_visionMissing` is set, clear it
  and `_visionUnavailable` so that open tries the helper again (a fast failing Python start, only after that failure).
  The settings-change handler clears `_visionMissing` along with `_visionUnavailable`. Other failures stay latched as today.
- Tests: unit cases for every branch of `visionRowSubtitle` in `tools/magic-pointer-setup-test.js` (it already loads
  `lib/magicPointerVision.js`), plus one for the Shell retry if the overlay has a test double that can reach it;
  otherwise say so.

## Rev 6 (2026-11-29) Name the NPU's vendor

On the desktop (Strix Halo) the Vision processor row said "Intel NPU found, but this OpenVINO build has no NPU support.
Using CPU". The NPU there is AMD's XDNA (`/dev/accel/accel0`, driver `amdxdna`, PCI vendor `0x1022`). `npu_reason()`
treats any `/dev/accel*` node as an Intel NPU that OpenVINO failed to load, but OpenVINO's NPU plugin only drives Intel
NPUs, so no OpenVINO build would help there.

- **Helper** (`magic-pointer-vision.py`): new `npu_vendors(root=Path("/sys/class/accel"))` returns the set of vendors of
  the `accel*` entries under `root`: read `<entry>/device/vendor` (`0x8086` → `"intel"`, `0x1022` → `"amd"`, anything
  else or unreadable → `"other"`). If `root` has no `accel*` entries but `/dev/accel/accel*` or `/dev/accel0` exists,
  return `{"other"}`. `npu_reason(error="", vendors=None)` uses `npu_vendors()` when `vendors` is None:
  - `ZE_RESULT_ERROR_UNSUPPORTED_FEATURE` in `error` → unchanged ("Intel NPU found, but its compiler isn't installed").
  - `"intel"` in vendors → unchanged ("Intel NPU found, but this OpenVINO build has no NPU support").
  - `"amd"` in vendors → "AMD NPU found, but OpenVINO only supports Intel NPUs".
  - `"other"` in vendors → "NPU found, but OpenVINO only supports Intel NPUs".
  - empty → "No NPU on this device".
  Every existing caller keeps its call; nothing else in the device order or fallback changes.
- Nothing changes in `lib/magicPointerVision.js`: an OpenVINO `NPU` device is always Intel, so "Using Intel NPU" stays right.
- Tests (`tools/vision-device-test.py`): drive `npu_vendors` with a temporary sysfs-like directory (Intel, AMD, an unknown
  vendor, an unreadable `vendor` file, and empty with and without a `/dev/accel` node, patched), and assert each
  `npu_reason` message, including the AMD one end to end through a `requested == "npu"` hello on a CPU-only Core.

## Rev 7 (2026-11-29) Faster image preparation

Measured on the desktop (Strix Halo, OpenVINO CPU, 4K capture): an encode request takes ~170 ms wall, of which
inference is only ~41 ms (encoder 34-37, OCR det 3-4). PNG decode is 62 ms and the two numpy `resize()` calls (to the
encoder's 1024 side and to OCR's 640x640) 47 ms; Pillow does the same two resizes in 29 ms. A segment request spends
9.4 ms of its 15 ms upscaling the 256x256 logits. The user chose this over an AMD NPU backend (not built: the CPU
already runs the encoder in 34 ms, and AMD's Linux stack is ~8.5 GB, Ubuntu-only and needs per-machine compiles).

- **Helper** (`magic-pointer-vision.py`): when Pillow imports, the encoder resize (`encode`, `resize(image, resized_h,
  resized_w)`) and the OCR resize use `PIL.Image.fromarray(image).resize((w, h), Image.BILINEAR)` on the uint8 RGB
  capture, then `np.asarray(..., np.float32)`. The OCR path resizes RGB and flips to BGR afterwards (`[:, :, ::-1]` on
  the 640x640 result), never on the 4K array. Pillow's bilinear filter antialiases when it shrinks; that's intended (the
  numpy path aliases on a 4K capture). Put this in one helper, e.g. `resize_rgb(image, height, width)`, that falls back
  to today's `resize()` when Pillow is missing (Pillow stays optional, spec Runtime section).
- The segment's logits upscale uses Pillow mode `F` (`Image.fromarray(float32 2-D)`, `BILINEAR`) when available, with
  the numpy fallback. Upscaling doesn't antialias, so it should match `resize()` closely; the test pins the tolerance.
- Unchanged: `resize()` itself, the classifier's block-average shrink + resize (`classifier_input`, Rev 4), `read_png`.
- Tests (`tools/vision-test.py`): `resize_rgb` with and without Pillow (patch `sys.modules["PIL"] = None` as existing
  tests do): shape, dtype float32, value range, and that a flat-color image stays flat; RGB→BGR order on the OCR input;
  logits upscale Pillow vs numpy within a stated `atol` and the same `> 0` mask on a smooth test field (allow a 1-px
  boundary difference if needed, and say so). The existing classifier tests must still pass unchanged.
- Measure the preprocessing before and after on a 4K capture and report both.

## Rev — Trace taskbar idle paints with Large Text (2026-12-07)

At scale 1.667 with Large Text, the taskbar idle probe recorded short bursts of stage paints while the clock text stayed fixed.
Set `PROBE_TASKBAR_IDLE_TRACE=1` to record repaint regions and actor changes during wallpaper settling and the idle sample.
The trace marks the start of each two-second sample so it can distinguish a late transition from a new redraw.

## Rev 8 (2026-12-20) The compile cache drops blobs nobody reads (user request: "make this light on resources")
OpenVINO never deletes a blob from `~/.cache/andromeda/ov-cache`; a model, device, compile setting or OpenVINO change leaves the old one behind (the classifier's blob alone is about 350 MB).

Change, in `magic-pointer-vision.py`: `prune_cache(cache)` deletes each regular file directly in the cache directory whose newer of access and modification time is more than 14 days old (`CACHE_UNUSED_SECONDS`). Folders and links stay; errors are ignored. `load_classifier()` calls it as its last step, after `self.classifier` is set, so every blob this helper compiled from or wrote has just been read or written. A classifier failure skips it.

Test: `tools/vision-test.py` keeps a blob read a day ago and one written 13 days ago, deletes one neither read nor written for 15 days, and keeps a folder.

Known limit: on a `noatime` mount a blob's access time never moves, so a blob older than 14 days is deleted after it is read and compiled again on the next start (one slower start every two weeks).
Known limit: if a second helper (another monitor's Glint) reads a blob between the age check and the delete, that blob is compiled again on its next load.
