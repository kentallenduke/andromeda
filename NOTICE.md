# Andromeda

Copyright (C) 2026 Kent Duke

The combined Andromeda distribution is licensed under version 3 of the GNU General Public
License (GPL-3.0-only). Andromeda's own files are licensed under GPL-3.0-or-later.
See [LICENSE](LICENSE).

Andromeda is an independent project. It is not affiliated with or endorsed by Google;
Android, ChromeOS and Googlebook are trademarks of Google LLC.
Quick Share is a trademark of its respective owners; Swoop Share is not affiliated with or endorsed by Google or Samsung.

## Andromeda assets

| Component | Files | License |
|---|---|---|
| Andromeda OS sound theme | `sounds/andromeda-os/`, synthesized by Andromeda contributors | GPL-3.0-or-later |
| Andromeda OS cursor theme | Original artwork in `cursors/svg/` | GPL-3.0-or-later |
| Reset and Lap icons (spec 32) | `icons/andromeda-reset-symbolic.svg`, `icons/andromeda-lap-symbolic.svg` | GPL-3.0-or-later |
| Reminders checklist icon (spec 161) | Original artwork in `icons/andromeda-reminders-symbolic.svg` | GPL-3.0-or-later |
| News newspaper icon (spec 161) | Original artwork in `icons/andromeda-news-symbolic.svg` | GPL-3.0-or-later |
| Stocks trend icon (spec 161) | Original artwork in `icons/andromeda-stocks-symbolic.svg` | GPL-3.0-or-later |
| Swoop Share mark (spec 59) | `icons/andromeda-quick-share-symbolic.svg` | GPL-3.0-or-later |
| Glint suggestion chip arrow | `icons/magic-pointer-chip-symbolic.svg` | GPL-3.0-or-later |
| Scallop and Clover clock dials | `lib/widgets/clock.js` | GPL-3.0-or-later |

## Third-party components

| Component | Files | License |
|---|---|---|
| Material Color Utilities (Google) | `lib/material-color-utilities/` | Apache-2.0, see its `LICENSE` |
| [Caveat](https://github.com/googlefonts/caveat) | `fonts/Caveat-VF.ttf` | SIL OFL 1.1, Copyright 2014 The Caveat Project Authors, [license text](fonts/OFL-Caveat.txt) |
| [Fredoka](https://github.com/hafontia/Fredoka-One) | `fonts/Fredoka-VF.ttf` | SIL OFL 1.1, Copyright 2016 The Fredoka Project Authors, [license text](fonts/OFL-Fredoka.txt) |
| Android Open Source Project | Other adaptations from `android-17.0.0_r1` include battery sizes and colors in `features/battery.js` and values and behavior in `features/dynamicColor.js`, `features/lockScreen.js`, `features/statusBarFeature.js`, `features/swipeDismiss.js`, `lib/slider.js`, `lib/boldText.js` and `stylesheet.css`. | Apache-2.0, Copyright The Android Open Source Project, [license text](lib/material-color-utilities/LICENSE) |
| QR Code generator library (Project Nayuki) | `lib/qrcodegen/` | MIT, see its `LICENSE` |
| rquickshare `rqs_lib` (Martichou and contributors, [nozwock fork at `c9ac93f5`](https://github.com/nozwock/rquickshare/tree/c9ac93f5)) | Rewritten protocol port in `connect/quickshare/src/` (apart from the generated bindings below) and the sender sequence in `connect/daemon/src/quickshare/outbound.rs` | GPL-3.0-only, see [LICENSE](LICENSE) |
| [LocalSend protocol v2](https://github.com/localsend/protocol) | Independent implementation of discovery and receiving in `connect/daemon/src/localsend/` | Protocol reference |
| Google Nearby protocol buffers | Five unmodified `.proto` files in `connect/quickshare/proto/`: `device_to_device_messages.proto`, `offline_wire_formats.proto`, `securegcm.proto`, `securemessage.proto` and `ukey.proto`. Generated prost bindings in `connect/quickshare/src/proto/`: `location_nearby_connections.rs`, `securegcm.rs` and `securemessage.rs` | Apache-2.0, Copyright 2020 Google LLC, [license text](lib/material-color-utilities/LICENSE) |
| Chromium Nearby Sharing protocol buffer | Unmodified `connect/quickshare/proto/wire_format.proto` and its generated prost bindings in `connect/quickshare/src/proto/sharing_nearby.rs` | BSD-3-Clause, Copyright 2020 The Chromium Authors, [license text](#chromium-license) |
| Chromium holding space icon | `icons/tote-symbolic.svg` (from `ash/resources/vector_icons/holding_space.icon`) | BSD-3-Clause, below |
| Chromium beta channel icon | `icons/andromeda-bug-symbolic.svg` (from `ash/resources/vector_icons/channel_beta.icon`) | BSD-3-Clause, Copyright 2022 The Chromium Authors, [license text](#chromium-license) |
| Chromium Focus mode lamp icon | `icons/andromeda-focus-symbolic.svg` (from `ash/resources/vector_icons/focus_mode_lamp.icon`) | BSD-3-Clause, Copyright 2023 The Chromium Authors, [license text](#chromium-license) |
| Chromium desk preview packing | `lib/deskLayout.js` adapts [`ash/wm/overview/overview_grid.cc`](https://chromium.googlesource.com/chromium/src/+/8146efb2e33a99921ee3c7c744f081acb785626f/ash/wm/overview/overview_grid.cc) at `8146efb2`. | BSD-3-Clause, Copyright 2014 The Chromium Authors, [license text](#chromium-license) |
| GSConnect | `features/phone/notifications.js` adapts [`src/shell/notification.js`](https://github.com/GSConnect/gnome-shell-extension-gsconnect/blob/main/src/shell/notification.js). `schemas/org.gnome.shell.extensions.andromeda.phone.gschema.xml` adapts [`data/org.gnome.Shell.Extensions.GSConnect.gschema.xml`](https://github.com/GSConnect/gnome-shell-extension-gsconnect/blob/main/data/org.gnome.Shell.Extensions.GSConnect.gschema.xml). | GPL-2.0-or-later, Copyright GSConnect Developers, [upstream license text](https://github.com/GSConnect/gnome-shell-extension-gsconnect/blob/main/LICENSES/GPL-2.0-or-later.txt) |
| Unicode data | `data/emoji.json` is generated from Emoji 18.0 test data (`emoji-test.txt`, 2026-04-30; not committed) and [CLDR 49 English annotations](https://github.com/unicode-org/cldr/tree/release-49/common), with output limited to Emoji 16.0. `data/symbols.json` uses [UCD 18.0.0](https://www.unicode.org/Public/18.0.0/ucd/) `UnicodeData.txt` and `emoji/emoji-data.txt`. | Unicode-3.0, Copyright Unicode, Inc. (Emoji © 2026 and CLDR © 2001–2026). See the [copyright and permission notice](#unicode-license-v3) and [CLDR 49 license](https://github.com/unicode-org/cldr/blob/release-49/LICENSE). |
| [Open English WordNet 2025](https://github.com/globalwordnet/english-wordnet/releases/tag/2025-edition) | `data/dictionary/oewn-2025.bin` is an indexed subset of the release, with up to three senses per part of speech. Open English WordNet Community, derived from Princeton WordNet. | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), Copyright © 2019–present The Open English WordNet Team. See the [Princeton WordNet notices](#princeton-wordnet-notices). |
| Plymouth BGRT theme | `plymouth/andromeda.plymouth` adapts [`themes/bgrt/bgrt.plymouth.in`](https://gitlab.freedesktop.org/plymouth/plymouth/-/blob/main/themes/bgrt/bgrt.plymouth.in) as packaged in Fedora's `plymouth-theme-spinner-26.134.222-6.fc45`. | GPL-2.0-or-later, [Fedora package notice](https://packages.fedoraproject.org/pkgs/plymouth/plymouth-theme-spinner/), [license text](https://www.gnu.org/licenses/old-licenses/gpl-2.0.html) |
| GTK 3 Adwaita | `lib/appWindowShape.js` uses header bar corner selector lists from [`gtk/theme/Adwaita/gtk-contained.css`](https://github.com/GNOME/gtk/blob/gtk-3-24/gtk/theme/Adwaita/gtk-contained.css) on `gtk-3-24`. | LGPL-2.1-or-later, GTK contributors, [license text](https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html) |
| [GNOME Project](https://www.gnome.org/) Adwaita icon paths | `lib/qsIconMotion.js`, its matching Quick Settings SVGs in `icons/`, and `lib/sliderIconMotion.js` use and adapt symbolic paths from [Adwaita Icon Theme](https://gitlab.gnome.org/GNOME/adwaita-icon-theme). | LGPL-3.0, [license text](https://www.gnu.org/licenses/lgpl-3.0.html) |
| Screen saver tiles (spec 162) | `data/screen-saver/*.jpg`: small stills of the screen savers, made from changed versions of works by Luca Galuzzi ([Wan Caza dunes](https://commons.wikimedia.org/wiki/File:Libya_5230_Wan_Caza_Dunes_Luca_Galuzzi_2007.jpg)), Eric Kilby ([Rolling Tuscan Hills](https://commons.wikimedia.org/wiki/File:Rolling_Tuscan_Hills.jpg)), Chris Rycroft ([Redwood trees](https://commons.wikimedia.org/wiki/File:Redwood_trees_on_the_Boy_Scout_Tree_Trail_-_Flickr_-_chris.rycroft.jpg)), John Fowler ([Arc of the Galaxy](https://commons.wikimedia.org/wiki/File:Arc_of_the_Galaxy_-_Flickr_-_snowpeak.jpg)), Sarah Stierch ([Seaside Beach](https://commons.wikimedia.org/wiki/File:Seaside_Beach_-_October_2022_-_Sarah_Stierch_05.webm)), Brody Wesner, Askaniy Anpilogov and Björn Jónsson ([Jupiter map](https://commons.wikimedia.org/wiki/File:Jupiter_map_by_Askaniy.jpg)), Solar System Scope and NASA. The downloaded pictures come with their own `CREDITS.md`. | `dunes.jpg` CC BY-SA 2.5; `hills.jpg` CC BY-SA 2.0; `jupiter.jpg` CC BY-SA 3.0; `forest.jpg` and `mountains.jpg` CC BY 2.0; `seashore.jpg` and the clouds in `earth.jpg` CC BY 4.0; `galaxy.jpg` CC0; `photos.jpg`, `drift.jpg` and `clothesline.jpg` CC BY-SA 4.0; the rest GPL-3.0-or-later |
| MobileSAM ONNX models (Acly/MobileSAM) | Downloaded `mobile_sam_image_encoder.onnx`, `sam_mask_decoder_single.onnx` | MIT, [model repository](https://huggingface.co/Acly/MobileSAM); upstream [MobileSAM](https://github.com/ChaoningZhang/MobileSAM) is Apache-2.0 |
| PP-OCRv4 text detector (PaddleOCR, SWHL/RapidOCR) | Downloaded `ch_PP-OCRv4_det_infer.onnx` | Apache-2.0, [model repository](https://huggingface.co/SWHL/RapidOCR), [license text](lib/material-color-utilities/LICENSE) |
| CLIP ViT-B/32 int8 vision model (OpenAI, Xenova) | Downloaded `clip-vit-base-patch32_vision_int8.onnx`; the category vectors in `magic-pointer-classes.json` were computed with CLIP (`openai/clip-vit-base-patch32`) | MIT, [model repository](https://huggingface.co/Xenova/clip-vit-base-patch32), [license text](https://github.com/openai/CLIP/blob/main/LICENSE) |

Phone Link's Rust service implements the KDE Connect protocol independently. The GNOME Shell
notification integration and phone settings schema incorporate the GSConnect work credited above.

Andromeda's own code is GPL-3.0-or-later. The Quick Share protocol port is GPL-3.0-only,
so the combined distribution is GPL-3.0-only under [LICENSE](LICENSE). Third-party components
retain the terms listed in this notice.

The vision models are downloaded separately on first use, with the pinned SHA-256 hashes
in `magic-pointer-vision.py`. MobileSAM is by Chaoning Zhang and contributors; the ONNX
exports are provided by Acly. PP-OCRv4 is by the PaddlePaddle Authors, converted to ONNX
by the RapidOCR Authors (Copyright © 2021 RapidOCR Authors). No model weights are bundled
in this extension. OpenVINO is an optional, separately installed Apache-2.0 dependency.

Glint's Chromium helper (`magic-pointer-chromium.js`, `lib/chromiumBrowser.js`,
`lib/handoffScript.js` and `lib/webPopupRules.js`) controls a separately installed browser.
No Chromium browser or engine is bundled with Andromeda.

`plymouth/watermark-cachyos.png` is the CachyOS logo, rendered from the icon in
[CachyOS Hello](https://github.com/CachyOS/cachyos-welcome) (GPL-3.0-or-later). It's shown only on CachyOS.

Gemini, ChatGPT and Claude logos are trademarks of Google, OpenAI and Anthropic,
respectively. The Local model icon is Andromeda's own. The SVGs for the three
trademarks in `icons/assistants/` come from [Lobe Icons](https://github.com/lobehub/lobe-icons).

### Local answers (downloaded at runtime)

| Engine or model | Upstream source | Declared license |
|---|---|---|
| llama.cpp b13418, Vulkan build | [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp/releases/tag/b13418) | MIT |
| Qwen3-VL 4B, Q4_K_M and F16 projector | [Qwen/Qwen3-VL-4B-Instruct-GGUF](https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF) | Apache-2.0 |
| Gemma 4 E4B, QAT Q4_0 and projector | [google/gemma-4-E4B-it-qat-q4_0-gguf](https://huggingface.co/google/gemma-4-E4B-it-qat-q4_0-gguf) | Apache-2.0 |
| Gemma 4 26B A4B, QAT Q4_0 and projector | [google/gemma-4-26B-A4B-it-qat-q4_0-gguf](https://huggingface.co/google/gemma-4-26B-A4B-it-qat-q4_0-gguf) | Apache-2.0 |

### Speech models (downloaded at runtime, not shipped)

| Model | Upstream model cards | Declared license |
|---|---|---|
| OpenAI Whisper base.en and small.en | [openai/whisper-base.en](https://huggingface.co/openai/whisper-base.en), [openai/whisper-small.en](https://huggingface.co/openai/whisper-small.en) | Apache-2.0 |
| OpenVINO Whisper int8 and int4 conversions | [OpenVINO/whisper-small.en-int8-ov](https://huggingface.co/OpenVINO/whisper-small.en-int8-ov), [OpenVINO/whisper-base.en-int8-ov](https://huggingface.co/OpenVINO/whisper-base.en-int8-ov), [OpenVINO/whisper-small.en-int4-ov](https://huggingface.co/OpenVINO/whisper-small.en-int4-ov) | Apache-2.0 |
| OpenVINO Whisper large-v3-turbo int8 conversion | [OpenVINO/whisper-large-v3-turbo-int8-ov](https://huggingface.co/OpenVINO/whisper-large-v3-turbo-int8-ov) | MIT |
| Systran faster-whisper conversions | [Systran/faster-whisper-base.en](https://huggingface.co/Systran/faster-whisper-base.en), [Systran/faster-whisper-small.en](https://huggingface.co/Systran/faster-whisper-small.en) | MIT |
| Distil-Whisper distil-small.en | [distil-whisper/distil-small.en](https://huggingface.co/distil-whisper/distil-small.en) | MIT |

The speech engines are installed separately.

| Engine | License |
|---|---|
| `openvino-genai` | Apache-2.0, [upstream license](https://github.com/openvinotoolkit/openvino.genai/blob/master/LICENSE) |
| `faster-whisper` | MIT, [upstream license](https://github.com/SYSTRAN/faster-whisper/blob/master/LICENSE) |

### Translation voices (downloaded at runtime)

| Component | Source | License |
|---|---|---|
| sherpa-onnx and sherpa-onnx-core 2.0.4 | [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) | Apache-2.0 |
| Supertonic 3 int8 weights | [Supertonic 3](https://huggingface.co/Supertone/supertonic-3) | OpenRAIL-M |
| Kokoro int8 multilingual v1.1 weights | [sherpa-onnx TTS models](https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models) | Apache-2.0 |

### Princeton WordNet notices

The Open English WordNet 2025 release includes the following
[WordNet 3.1 notice](https://github.com/globalwordnet/english-wordnet/blob/2025-edition/WNDB_License.txt).

```text
This software and database is being provided to you, the LICENSEE, by
the Open English Wordnet team under the Creative Commons Attribution 4.0
International License (CC-BY 4.0).

Open English Wordnet 2023 Copyright 2023 by the Open English Wordnet team.

Permission to use, copy, modify and distribute this software and
database and its documentation for any purpose and without fee or
royalty is hereby granted, provided that you agree to comply with
the following copyright notice and statements, including the disclaimer,
and that the same appear on ALL copies of the software, database and
documentation, including modifications that you make for internal
use or for distribution.

WordNet 3.1 Copyright 2011 by Princeton University.  All rights reserved.

THIS SOFTWARE AND DATABASE IS PROVIDED "AS IS" AND PRINCETON
UNIVERSITY MAKES NO REPRESENTATIONS OR WARRANTIES, EXPRESS OR
IMPLIED.  BY WAY OF EXAMPLE, BUT NOT LIMITATION, PRINCETON
UNIVERSITY MAKES NO REPRESENTATIONS OR WARRANTIES OF MERCHANT-
ABILITY OR FITNESS FOR ANY PARTICULAR PURPOSE OR THAT THE USE
OF THE LICENSED SOFTWARE, DATABASE OR DOCUMENTATION WILL NOT
INFRINGE ANY THIRD PARTY PATENTS, COPYRIGHTS, TRADEMARKS OR
OTHER RIGHTS.

The name of Princeton University or Princeton may not be used in
advertising or publicity pertaining to distribution of the software
and/or database.  Title to copyright in this software, database and
any associated documentation shall at all times remain with
Princeton University and LICENSEE agrees to preserve same.
```

[Princeton WordNet 3.0 license](https://wordnet.princeton.edu/license-and-commercial-use)

```text
WordNet Release 3.0

This software and database is being provided to you, the LICENSEE, by
Princeton University under the following license. By obtaining, using
and/or copying this software and database, you agree that you have
read, understood, and will comply with these terms and conditions:

Permission to use, copy, modify and distribute this software and
database and its documentation for any purpose and without fee or
royalty is hereby granted, provided that you agree to comply with
the following copyright notice and statements, including the disclaimer,
and that the same appear on ALL copies of the software, database and
documentation, including modifications that you make for internal
use or for distribution.

WordNet 3.0 Copyright 2006 by Princeton University. All rights reserved.

THIS SOFTWARE AND DATABASE IS PROVIDED "AS IS" AND PRINCETON
UNIVERSITY MAKES NO REPRESENTATIONS OR WARRANTIES, EXPRESS OR
IMPLIED. BY WAY OF EXAMPLE, BUT NOT LIMITATION, PRINCETON
UNIVERSITY MAKES NO REPRESENTATIONS OR WARRANTIES OF MERCHANT-
ABILITY OR FITNESS FOR ANY PARTICULAR PURPOSE OR THAT THE USE
OF THE LICENSED SOFTWARE, DATABASE OR DOCUMENTATION WILL NOT
INFRINGE ANY THIRD PARTY PATENTS, COPYRIGHTS, TRADEMARKS OR
OTHER RIGHTS.

The name of Princeton University or Princeton may not be used in
advertising or publicity pertaining to distribution of the software
and/or database. Title to copyright in this software, database and
any associated documentation shall at all times remain with
Princeton University and LICENSEE agrees to preserve same.
```

### Material Symbols

Copyright Google LLC. The symbolic SVGs below adapt Material Symbols under Apache-2.0.
The vendored weight 400 source SVGs are in
`tools/icons/vendor/material-symbols-svg-400-0.48.3/`.
[License text](lib/material-color-utilities/LICENSE) (Apache-2.0; the same text is in the vendored source set)

| Andromeda icon | `@material-symbols/svg-400` 0.48.3 source |
|---|---|
| `icons/andromeda-add-to-home-symbolic.svg` | `outlined/add-fill.svg` |
| `icons/andromeda-all-desks-symbolic.svg` | `outlined/filter_none-fill.svg` |
| `icons/andromeda-application-symbolic.svg` | `outlined/apps-fill.svg` |
| `icons/andromeda-battery-category-symbolic.svg` | `outlined/bolt-fill.svg` |
| `icons/andromeda-bottom-panel-open-symbolic.svg` | `outlined/bottom_panel_open-fill.svg` |
| `icons/andromeda-cancel-symbolic.svg` | `outlined/cancel-fill.svg` |
| `icons/andromeda-center-items-symbolic.svg` | `outlined/align_horizontal_center-fill.svg` |
| `icons/andromeda-window-titles-symbolic.svg` | `outlined/subtitles-fill.svg` |
| `icons/andromeda-check-symbolic.svg` | `outlined/check-fill.svg` |
| `icons/andromeda-clock-symbolic.svg` | `outlined/schedule-fill.svg` |
| `icons/andromeda-close-symbolic.svg` | `outlined/close-fill.svg` |
| `icons/andromeda-compress-symbolic.svg` | `outlined/archive-fill.svg` |
| `icons/andromeda-contrast-symbolic.svg` | `rounded/contrast-fill.svg` |
| `icons/andromeda-copy-symbolic.svg` | `outlined/file_copy-fill.svg` |
| `icons/andromeda-desks-symbolic.svg` | `outlined/desktop_windows-fill.svg` |
| `icons/andromeda-desktop-symbolic.svg` | `rounded/desktop_windows.svg` |
| `icons/andromeda-drive-symbolic.svg` | `rounded/hard_drive.svg` |
| `icons/andromeda-expand-less-symbolic.svg` | `outlined/keyboard_arrow_up-fill.svg` |
| `icons/andromeda-expand-more-symbolic.svg` | `outlined/keyboard_arrow_down-fill.svg` |
| `icons/andromeda-file-shortcut-symbolic.svg` | `rounded/file_open.svg` |
| `icons/andromeda-folder-new-symbolic.svg` | `rounded/create_new_folder.svg` |
| `icons/andromeda-folder-shortcut-symbolic.svg` | `rounded/drive_file_move.svg` |
| `icons/andromeda-fullscreen-symbolic.svg` | `outlined/fullscreen-fill.svg` |
| `icons/andromeda-laptop-symbolic.svg` | `rounded/laptop_chromebook.svg` |
| `icons/andromeda-left-panel-open-symbolic.svg` | `outlined/left_panel_open-fill.svg` |
| `icons/andromeda-minimize-symbolic.svg` | `outlined/minimize-fill.svg` |
| `icons/andromeda-mobile-off-symbolic.svg` | `outlined/mobile_off-fill.svg` |
| `icons/andromeda-monitor-down-symbolic.svg` | `outlined/arrow_downward_alt-fill.svg` |
| `icons/andromeda-monitor-left-symbolic.svg` | `outlined/arrow_left_alt-fill.svg` |
| `icons/andromeda-monitor-right-symbolic.svg` | `outlined/arrow_right_alt-fill.svg` |
| `icons/andromeda-monitor-up-symbolic.svg` | `outlined/arrow_upward_alt-fill.svg` |
| `icons/andromeda-new-window-symbolic.svg` | `outlined/new_window-fill.svg` |
| `icons/andromeda-note-add-symbolic.svg` | `outlined/note_add-fill.svg` |
| `icons/andromeda-note-category-symbolic.svg` | `outlined/sticky_note_2-fill.svg` |
| `icons/andromeda-open-symbolic.svg` | `outlined/open_in_new-fill.svg` |
| `icons/andromeda-open-with-symbolic.svg` | `outlined/open_with-fill.svg` |
| `icons/andromeda-palette-symbolic.svg` | `outlined/palette-fill.svg` |
| `icons/andromeda-paste-symbolic.svg` | `outlined/content_paste-fill.svg` |
| `icons/andromeda-pause-symbolic.svg` | `rounded/pause-fill.svg` |
| `icons/andromeda-pin-symbolic.svg` | `outlined/keep-fill.svg` |
| `icons/andromeda-play-symbolic.svg` | `rounded/play_arrow-fill.svg` |
| `icons/andromeda-properties-symbolic.svg` | `outlined/info-fill.svg` |
| `icons/andromeda-remove-symbolic.svg` | `outlined/close-fill.svg` |
| `icons/andromeda-rename-symbolic.svg` | `outlined/edit-fill.svg` |
| `icons/andromeda-restore-symbolic.svg` | `outlined/fullscreen_exit-fill.svg` |
| `icons/andromeda-right-panel-open-symbolic.svg` | `outlined/right_panel_open-fill.svg` |
| `icons/andromeda-screenshot-symbolic.svg` | `outlined/screenshot_monitor-fill.svg` |
| `icons/andromeda-settings-symbolic.svg` | `outlined/settings-fill.svg` |
| `icons/andromeda-tablet-symbolic.svg` | `rounded/tablet_android.svg` |
| `icons/andromeda-tile-left-symbolic.svg` | `outlined/splitscreen_left-fill.svg` |
| `icons/andromeda-tile-right-symbolic.svg` | `outlined/splitscreen_right-fill.svg` |
| `icons/andromeda-trash-symbolic.svg` | `outlined/delete-fill.svg` |
| `icons/andromeda-translate-symbolic.svg` | `outlined/translate.svg` |
| `icons/andromeda-unpin-symbolic.svg` | `outlined/keep_off-fill.svg` |
| `icons/andromeda-upcoming-symbolic.svg` | `outlined/event_upcoming-fill.svg` |
| `icons/andromeda-visibility-symbolic.svg` | `outlined/visibility-fill.svg` |
| `icons/andromeda-widgets-symbolic.svg` | `outlined/widgets-fill.svg` |

| Andromeda icon | `@material-symbols/svg-600` 0.48.3 source |
|---|---|
| `icons/add-to-home-screen-symbolic.svg` | Rounded `mobile_arrow_up_right` |
| `icons/mobile-off-symbolic.svg` | Rounded `mobile_off` |
| `icons/phone-symbolic.svg` | Rounded `mobile` |

### Android Open Source Project sources

Copyright The Android Open Source Project. The following sources are Apache-2.0.
[License text](lib/material-color-utilities/LICENSE)

| Andromeda file | Source path | Tag or revision |
|---|---|---|
| `features/passwordShapes.js` | [`packages/SystemUI/res/drawable/bouncer_shape_1.xml`](https://android.googlesource.com/platform/frameworks/base/+/android-17.0.0_r1/packages/SystemUI/res/drawable/bouncer_shape_1.xml) | `android-17.0.0_r1` |
| `features/passwordShapes.js` | [`packages/SystemUI/res/drawable/bouncer_shape_2.xml`](https://android.googlesource.com/platform/frameworks/base/+/android-17.0.0_r1/packages/SystemUI/res/drawable/bouncer_shape_2.xml) | `android-17.0.0_r1` |
| `features/passwordShapes.js` | [`packages/SystemUI/res/drawable/bouncer_shape_3.xml`](https://android.googlesource.com/platform/frameworks/base/+/android-17.0.0_r1/packages/SystemUI/res/drawable/bouncer_shape_3.xml) | `android-17.0.0_r1` |
| `features/passwordShapes.js` | [`packages/SystemUI/res/drawable/bouncer_shape_4.xml`](https://android.googlesource.com/platform/frameworks/base/+/android-17.0.0_r1/packages/SystemUI/res/drawable/bouncer_shape_4.xml) | `android-17.0.0_r1` |
| `features/passwordShapes.js` | [`packages/SystemUI/res/drawable/bouncer_shape_5.xml`](https://android.googlesource.com/platform/frameworks/base/+/android-17.0.0_r1/packages/SystemUI/res/drawable/bouncer_shape_5.xml) | `android-17.0.0_r1` |
| `features/passwordShapes.js` | [`packages/SystemUI/res/drawable/bouncer_shape_6.xml`](https://android.googlesource.com/platform/frameworks/base/+/android-17.0.0_r1/packages/SystemUI/res/drawable/bouncer_shape_6.xml) | `android-17.0.0_r1` |
| `lib/widgets/badgeShapes.js`, `tools/generate-badge-shapes.js` | [`compose/material3/material3/src/commonMain/kotlin/androidx/compose/material3/MaterialShapes.kt`](https://android.googlesource.com/platform/frameworks/support/+/refs/heads/androidx-main/compose/material3/material3/src/commonMain/kotlin/androidx/compose/material3/MaterialShapes.kt) | `androidx-main` |
| `lib/widgets/badgeShapes.js`, `tools/generate-badge-shapes.js` | [`graphics/graphics-shapes/src/commonMain/kotlin/androidx/graphics/shapes/RoundedPolygon.kt`](https://android.googlesource.com/platform/frameworks/support/+/refs/heads/androidx-main/graphics/graphics-shapes/src/commonMain/kotlin/androidx/graphics/shapes/RoundedPolygon.kt) | `androidx-main` |
| `features/battery.js` | [`packages/SystemUI/src/com/android/systemui/statusbar/pipeline/battery/shared/ui/BatteryFrame.kt`](https://android.googlesource.com/platform/frameworks/base/+/android-17.0.0_r1/packages/SystemUI/src/com/android/systemui/statusbar/pipeline/battery/shared/ui/BatteryFrame.kt) | `android-17.0.0_r1` |
| `features/battery.js` | [`packages/SystemUI/src/com/android/systemui/statusbar/pipeline/battery/shared/ui/BatteryGlyph.kt`](https://android.googlesource.com/platform/frameworks/base/+/android-17.0.0_r1/packages/SystemUI/src/com/android/systemui/statusbar/pipeline/battery/shared/ui/BatteryGlyph.kt) | `android-17.0.0_r1` |
| `icons/andromeda-resize-symbolic.svg` | [`libs/WindowManager/Shell/res/drawable/user_aspect_ratio_settings_button.xml`](https://android.googlesource.com/platform/frameworks/base/+/android-17.0.0_r1/libs/WindowManager/Shell/res/drawable/user_aspect_ratio_settings_button.xml) | `android-17.0.0_r1` |
| `lib/taskbarOverflow.js` | [`quickstep/src/com/android/launcher3/taskbar/TaskbarOverflowView.java`](https://android.googlesource.com/platform/packages/apps/Launcher3/+/2ba372343bc0afa81e30d6d3e80925c4e9971e6b/quickstep/src/com/android/launcher3/taskbar/TaskbarOverflowView.java) | `2ba37234` |
| `features/media.js` | [`packages/SystemUI/src/com/android/systemui/media/SquigglyProgress.kt`](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android13-release/packages/SystemUI/src/com/android/systemui/media/SquigglyProgress.kt) | `android13-release` |
| `features/media.js` | [`packages/SystemUI/res/values/dimens.xml`](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android13-release/packages/SystemUI/res/values/dimens.xml) | `android13-release` |
| `lib/screenCapture.js` (shelf dismissal) | [`packages/SystemUI/src/com/android/systemui/screenshot/ui/ScreenshotAnimationController.kt`](https://android.googlesource.com/platform/frameworks/base/+/67946e080d00b61a95b985e141c500d41e731de7/packages/SystemUI/src/com/android/systemui/screenshot/ui/ScreenshotAnimationController.kt) | `67946e08` |

The five unmodified fingerprint Lottie files below are vendored in
`tools/icons/vendor/aosp-android-17.0.0_r1-lottie/`.
[Runtime animation sources](animations/SOURCES.md)

| Vendored file | Source path | Tag | Also shipped in `animations/` |
|---|---|---|---|
| `fingerprint_dialogue_error_to_fingerprint_lottie.json` | [`packages/SystemUI/res/raw/fingerprint_dialogue_error_to_fingerprint_lottie.json`](https://android.googlesource.com/platform/frameworks/base/+/android-17.0.0_r1/packages/SystemUI/res/raw/fingerprint_dialogue_error_to_fingerprint_lottie.json) | `android-17.0.0_r1` | Yes |
| `fingerprint_dialogue_error_to_unlock_lottie.json` | [`packages/SystemUI/res/raw/fingerprint_dialogue_error_to_unlock_lottie.json`](https://android.googlesource.com/platform/frameworks/base/+/android-17.0.0_r1/packages/SystemUI/res/raw/fingerprint_dialogue_error_to_unlock_lottie.json) | `android-17.0.0_r1` | — |
| `fingerprint_dialogue_fingerprint_to_error_lottie.json` | [`packages/SystemUI/res/raw/fingerprint_dialogue_fingerprint_to_error_lottie.json`](https://android.googlesource.com/platform/frameworks/base/+/android-17.0.0_r1/packages/SystemUI/res/raw/fingerprint_dialogue_fingerprint_to_error_lottie.json) | `android-17.0.0_r1` | Yes |
| `fingerprint_dialogue_fingerprint_to_success_lottie.json` | [`packages/SystemUI/res/raw/fingerprint_dialogue_fingerprint_to_success_lottie.json`](https://android.googlesource.com/platform/frameworks/base/+/android-17.0.0_r1/packages/SystemUI/res/raw/fingerprint_dialogue_fingerprint_to_success_lottie.json) | `android-17.0.0_r1` | — |
| `fingerprint_dialogue_fingerprint_to_unlock_lottie.json` | [`packages/SystemUI/res/raw/fingerprint_dialogue_fingerprint_to_unlock_lottie.json`](https://android.googlesource.com/platform/frameworks/base/+/android-17.0.0_r1/packages/SystemUI/res/raw/fingerprint_dialogue_fingerprint_to_unlock_lottie.json) | `android-17.0.0_r1` | Yes |

### Chromium license

```
Copyright 2014 The Chromium Authors
Copyright 2015 The Chromium Authors
Copyright 2020 The Chromium Authors
Copyright 2023 The Chromium Authors

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * Neither the name of Google LLC nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### Unicode License v3

```text
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 1991-2026 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```

Screen capture (spec 36) uses original Window and Partial glyphs in
`icons/andromeda-capture-window-symbolic.svg` and
`icons/andromeda-capture-region-symbolic.svg` (simple #bebebe paths).

Stash uses the original Clear glyph in `icons/andromeda-clear-list-symbolic.svg`.

The filled weather symbols in `icons/weather/` are original Andromeda drawings (2026-11-12),
using a shared 48-unit canvas and soft color gradients. No Google weather artwork is bundled.

## Andromeda Connect Rust dependencies

The following inventory is generated offline by `tools/connect-licenses.sh` from
all vendored crate manifests, including build and target-specific dependencies.
License expressions preserve upstream alternatives; cargo-deny checks the selected
licenses against `connect/deny.toml`. Source distributions use the separate
`andromeda-connect-vendor-1.tar.zst` archive; vendored crates are not committed.
Upstream copyright notices and license texts remain in each crate's directory.
The RPM installs those notices under its license directory.

| Crate | Version | Declared license |
|---|---|---|
| asn1-rs | 0.7.2 | MIT OR Apache-2.0 |
| asn1-rs-derive | 0.6.0 | MIT OR Apache-2.0 |
| asn1-rs-impl | 0.2.0 | MIT/Apache-2.0 |
| async-trait | 0.1.92 | MIT OR Apache-2.0 |
| autocfg | 1.5.1 | Apache-2.0 OR MIT |
| base64 | 0.23.1 | MIT OR Apache-2.0 |
| bit-vec | 0.9.1 | Apache-2.0 OR MIT |
| bitflags | 2.13.2 | MIT OR Apache-2.0 |
| bumpalo | 3.20.4 | MIT OR Apache-2.0 |
| bytes | 1.12.1 | MIT |
| cc | 1.11.2 | MIT OR Apache-2.0 |
| cfg-if | 1.0.5 | MIT OR Apache-2.0 |
| data-encoding | 2.11.1 | MIT |
| der-parser | 10.0.0 | MIT OR Apache-2.0 |
| deranged | 0.5.9 | MIT OR Apache-2.0 |
| displaydoc | 0.2.7 | MIT OR Apache-2.0 |
| endi | 1.1.1 | MIT |
| errno | 0.3.15 | MIT OR Apache-2.0 |
| fastrand | 2.5.0 | Apache-2.0 OR MIT |
| find-msvc-tools | 0.1.15 | MIT OR Apache-2.0 |
| futures-core | 0.3.34 | MIT OR Apache-2.0 |
| futures-io | 0.3.34 | MIT OR Apache-2.0 |
| futures-task | 0.3.34 | MIT OR Apache-2.0 |
| futures-util | 0.3.34 | MIT OR Apache-2.0 |
| getrandom | 0.2.17 | MIT OR Apache-2.0 |
| getrandom | 0.4.3 | MIT OR Apache-2.0 |
| hex | 0.4.3 | MIT OR Apache-2.0 |
| itoa | 1.0.19 | MIT OR Apache-2.0 |
| js-sys | 0.3.107 | MIT OR Apache-2.0 |
| lazy_static | 1.5.1 | MIT OR Apache-2.0 |
| libc | 0.2.191 | MIT OR Apache-2.0 |
| linux-raw-sys | 0.12.1 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT |
| log | 0.4.35 | MIT OR Apache-2.0 |
| memchr | 2.8.3 | Unlicense OR MIT |
| memoffset | 0.9.1 | MIT |
| minimal-lexical | 0.2.1 | MIT/Apache-2.0 |
| mio | 1.2.5 | MIT |
| nom | 7.1.3 | MIT |
| num-bigint | 0.4.8 | MIT OR Apache-2.0 |
| num-conv | 0.2.2 | MIT OR Apache-2.0 |
| num-integer | 0.1.47 | MIT OR Apache-2.0 |
| num-traits | 0.2.19 | MIT OR Apache-2.0 |
| oid-registry | 0.8.1 | MIT OR Apache-2.0 |
| once_cell | 1.21.4 | MIT OR Apache-2.0 |
| ordered-stream | 0.2.0 | MIT OR Apache-2.0 |
| pem | 4.0.0 | MIT |
| pin-project-lite | 0.2.17 | Apache-2.0 OR MIT |
| powerfmt | 0.2.1 | MIT OR Apache-2.0 |
| proc-macro2 | 1.0.107 | MIT OR Apache-2.0 |
| quote | 1.0.47 | MIT OR Apache-2.0 |
| r-efi | 6.0.0 | MIT OR Apache-2.0 OR LGPL-2.1-or-later |
| rcgen | 0.14.10 | MIT OR Apache-2.0 |
| ring | 0.17.14 | Apache-2.0 AND ISC |
| rusticata-macros | 4.1.0 | MIT/Apache-2.0 |
| rustix | 1.1.6 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT |
| rustls | 0.23.46 | Apache-2.0 OR ISC OR MIT |
| rustls-pki-types | 1.16.0 | MIT OR Apache-2.0 |
| rustls-webpki | 0.103.17 | ISC |
| rustversion | 1.0.23 | MIT OR Apache-2.0 |
| serde | 1.0.229 | MIT OR Apache-2.0 |
| serde_core | 1.0.229 | MIT OR Apache-2.0 |
| serde_derive | 1.0.229 | MIT OR Apache-2.0 |
| serde_json | 1.0.154 | MIT OR Apache-2.0 |
| serde_repr | 0.1.21 | MIT OR Apache-2.0 |
| sharded-slab | 0.1.7 | MIT |
| shlex | 2.0.1 | MIT OR Apache-2.0 |
| signal-hook-registry | 1.4.8 | MIT OR Apache-2.0 |
| slab | 0.4.12 | MIT |
| socket2 | 0.6.5 | MIT OR Apache-2.0 |
| subtle | 2.6.1 | BSD-3-Clause |
| syn | 2.0.119 | MIT OR Apache-2.0 |
| syn | 3.0.10 | MIT OR Apache-2.0 |
| synstructure | 0.13.2 | MIT |
| tempfile | 3.27.0 | MIT OR Apache-2.0 |
| thiserror | 2.0.21 | MIT OR Apache-2.0 |
| thiserror-impl | 2.0.21 | MIT OR Apache-2.0 |
| thread_local | 1.1.10 | MIT OR Apache-2.0 |
| time | 0.3.55 | MIT OR Apache-2.0 |
| time-core | 0.1.9 | MIT OR Apache-2.0 |
| time-macros | 0.2.32 | MIT OR Apache-2.0 |
| tokio | 1.54.1 | MIT |
| tokio-macros | 2.7.2 | MIT |
| tokio-rustls | 0.26.6 | MIT OR Apache-2.0 |
| tracing | 0.1.44 | MIT |
| tracing-attributes | 0.1.31 | MIT |
| tracing-core | 0.1.36 | MIT |
| tracing-journald | 0.3.2 | MIT |
| tracing-subscriber | 0.3.23 | MIT |
| uds_windows | 1.2.1 | MIT |
| unicode-ident | 1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 |
| untrusted | 0.9.0 | ISC |
| uuid | 1.29.2 | Apache-2.0 OR MIT |
| valuable | 0.1.1 | MIT |
| wasi | 0.11.1+wasi-snapshot-preview1 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT |
| wasm-bindgen | 0.2.130 | MIT OR Apache-2.0 |
| wasm-bindgen-macro | 0.2.130 | MIT OR Apache-2.0 |
| wasm-bindgen-macro-support | 0.2.130 | MIT OR Apache-2.0 |
| wasm-bindgen-shared | 0.2.130 | MIT OR Apache-2.0 |
| windows-link | 0.2.1 | MIT OR Apache-2.0 |
| windows-sys | 0.52.0 | MIT OR Apache-2.0 |
| windows-sys | 0.61.2 | MIT OR Apache-2.0 |
| windows-targets | 0.52.6 | MIT OR Apache-2.0 |
| windows_aarch64_gnullvm | 0.52.6 | MIT OR Apache-2.0 |
| windows_aarch64_msvc | 0.52.6 | MIT OR Apache-2.0 |
| windows_i686_gnu | 0.52.6 | MIT OR Apache-2.0 |
| windows_i686_gnullvm | 0.52.6 | MIT OR Apache-2.0 |
| windows_i686_msvc | 0.52.6 | MIT OR Apache-2.0 |
| windows_x86_64_gnu | 0.52.6 | MIT OR Apache-2.0 |
| windows_x86_64_gnullvm | 0.52.6 | MIT OR Apache-2.0 |
| windows_x86_64_msvc | 0.52.6 | MIT OR Apache-2.0 |
| winnow | 1.0.5 | MIT |
| x509-parser | 0.18.1 | MIT OR Apache-2.0 |
| yasna | 0.6.0 | MIT OR Apache-2.0 |
| zbus | 6.3.0 | MIT |
| zbus_macros | 6.3.0 | MIT |
| zbus_utils | 6.1.0 | MIT |
| zcheapstr | 1.2.0 | MIT |
| zeroize | 1.9.1 | Apache-2.0 OR MIT |
| zmij | 1.0.23 | MIT |
| zruntime | 0.2.3 | MIT |
