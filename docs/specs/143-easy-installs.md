# 143 Easy installs: speech and a local model without a terminal (user, 2026-12-17)
"Speech recognition couldn't install and no model server found. We need to make both of these easy to install so people don't have to install using terminal or go
through the app store. If it requires root to install, we should still prompt them."

## Goal
- One button installs each. Nothing to type, no other app to get first.
- Nothing asks for a password unless a system package is really missing. Then the system's own password dialog appears, from the same button.
- A failure says what failed. Closing Settings doesn't stop a download.

## What was wrong
1. The speech engine was installed, but couldn't start on computers with many CPU threads (spec 103, "Fix 2026-12-17"). Done, cd9ef32ff.
2. The requirements files had hashes for Python 3.15 only, so speech and file search could never install on a system with an older Python. Done: 3.12 to 3.15.
3. Debian and Ubuntu leave `ensurepip` out of Python, so `python3 -m venv` fails there. Part A.
4. Andromeda could use a model server but never installed one. Parts B to D.

## Why llama.cpp
| | Download | Password | Graphics |
|---|---|---|---|
| llama.cpp, Vulkan build | 29 MB | no | AMD, Intel, NVIDIA; falls back to the processor |
| Ollama | 1.76 GB, 1.08 GB more for AMD | its installer needs root | CUDA, ROCm |

It's MIT licensed, spec 13 measured it, and `lib/localModel.js` already speaks to it. Ollama, LM Studio and the user's own server keep working and stay documented.

## Part A: Python environments without ensurepip
`andromeda-rambler.py` (`_install_engine`) and `andromeda-mira-search.py` (`_install_engine`):
- Create the environment with `-m venv --without-pip`.
- Download pip's wheel into the environment's `tmp` folder, in the background of the event loop (`asyncio.to_thread`), 30 s without data is an error:
  `https://files.pythonhosted.org/packages/81/58/267b69da183283de67d6f1567dca30b7725f556a5a96451a096e426097e4/pip-26.3.1-py3-none-any.whl`, 1951159 bytes,
  sha256 `5a08f47025d7d2502ca1434017098ba9ad26ab253cbfde8065aa4accc0d22afb`. Wrong size or hash: `engine-install-failed`. No connection: `no-network`.
- Run pip as `<venv python> -I -B <wheel>/pip install …` with today's arguments. The wheel goes away with `tmp`. The speech helper's voice install (`_prepare_voice`) does the
  same, since the environment has no pip anymore. An existing environment with pip keeps working and isn't rebuilt.
- One shared function in a new module `andromeda_pip.py` beside `rambler_cleanup.py`, packaged like it. `andromeda-mira-search.py` runs with `-I`, so it loads that module by path.
- **No download for people who have the engine.** The environments are rebuilt when their requirements file changes, and this round only added hashes to it. The fingerprints of the old files count
  as current: `2872edd01b4096343c72ab6f7c21eafd4a85456c03eec9c439baa3c31ff9d690` (speech) and `414a174e46e9ca8e47f4c7c806bc90b85d078791ede884043149195098aaee22` (file search). The next change
  of a package version drops them.
- `lib/compatibility.js`: `supportsDictation` accepts `python3.12` to `python3.15` (`RAMBLER_PYTHONS`, replaces `RAMBLER_PYTHON`).

## Part B: the helper `andromeda-model-server.py`
Python, standard library only, run with `python3 -I -B`. It installs, removes and starts; it never runs inside the Shell.

**Files**
- `~/.local/share/andromeda/model-server/engine/` (the unpacked build), `…/models/<id>/{model,mmproj}.gguf`, `…/installed.json`, `…/.lock`. Folders 0700.
- State for Settings: `$XDG_RUNTIME_DIR/andromeda/model-setup.json`, written with a temporary file and a rename. Socket: `$XDG_RUNTIME_DIR/andromeda/model.sock`.

**What it downloads** (`data/model-server.json`, read by the helper and by Settings; the helper takes nothing else)
- Engine b13418, `https://github.com/ggml-org/llama.cpp/releases/download/b13418/llama-b13418-bin-ubuntu-vulkan-x64.tar.gz`,
  sha256 `07d460140ef88c75309d2052c8bf76c85bad5260976e8b1610e94fd4e31cc7f5`; arm64 `…-vulkan-arm64.tar.gz`, sha256 `e3bd32a5bc79d0a83a261792cb663adf41f9b91f7b144ad6a9789ec96753d89b`.
- `qwen3-vl-4b`, title `Qwen3-VL 4B`, `https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF/resolve/1cd86afb9a95c410a6038ab3b40d8b578c892266/`:
  `Qwen3VL-4B-Instruct-Q4_K_M.gguf` 2497281664 bytes, sha256 `66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a`;
  `mmproj-Qwen3VL-4B-Instruct-F16.gguf`, sha256 `256f3a43bd4205ffef48d6b92715e1e70b5b0e9aef06522584967513a9985331`. 3.3 GB together.
- *(Replaced in Rev 2)* `qwen3-vl-30b`, title `Qwen3-VL 30B-A3B`, `https://huggingface.co/Qwen/Qwen3-VL-30B-A3B-Instruct-GGUF/resolve/f54435e6cc31258f04b0969105c3f6badb197931/`:
  `Qwen3VL-30B-A3B-Instruct-Q4_K_M.gguf`, sha256 `87bb374d849f80ebdfabb304189fac9e0bd35a0f74506e6a59c51b206cbe863b`;
  `mmproj-Qwen3VL-30B-A3B-Instruct-F16.gguf`, sha256 `cae72cf123cc9e08d553cd5a5055d6d3cf0f82652aa41c3e4aa424cda9a26f7f`. 19.6 GB together.
- These are the files spec 13 measured (Q4_K_M with the F16 projector). Apache 2.0. Engine and models get their lines in `NOTICE.md`.

**Commands**
- `install <id>`: takes the lock (busy: exit 3, the state file is left alone); checks free disk space (what's still to download plus 1 GB, else `no-space`); engine first, then the model.
  Downloads go to `<name>.part` and resume with `Range` after a stop or a lost connection; a server that ignores `Range` starts over. Hash of the whole file before the rename; a wrong hash
  deletes the part: `download-failed`. HTTPS only, also after redirects. 30 s without data: `no-network`. The archive is unpacked with `tarfile`'s `data` filter into a new folder that then
  replaces `engine/`. A second model replaces the first one after it's complete. Then `check`, then `installed.json` is written last, atomically: `{engine, model, title, size, vision: true, gpu}`.
- `check`: runs `llama-server --list-devices` (10 s); `gpu` is true when it lists a Vulkan device whose name isn't `llvmpipe`. Updates `installed.json`.
- `remove`: stops the server and a running install, deletes `model-server/` without following links.
- State: `{state, progress, id}`, at most 4 writes a second; `state` is `downloading` (progress 0 to 100, engine and model together by bytes), `checking`, `ready`, `no-network`, `no-space`,
  `download-failed`, `cancelled`, `failed`. SIGTERM writes `cancelled` and keeps the parts.
- Errors go to standard error, which is the journal. URLs and codes only.

**Running it**
- Install: `systemd-run --user --collect --quiet --unit=andromeda-model-setup --property=Nice=10 python3 -I -B …/andromeda-model-server.py install <id>`, so it outlives Settings. Cancel stops that unit.
- Server: `systemd-run --user --collect --quiet --unit=andromeda-model-server --property=NoNewPrivileges=yes --property=OOMPolicy=continue --property=OOMScoreAdjust=500` and then
  `<engine>/llama-server -m <model> --mmproj <mmproj> --alias <id> --host <socket> --ctx-size 16384 --parallel 1 --cache-ram 0 --no-ui --offline --cors-origins localhost --sleep-idle-seconds <n>`.
  `<n>` is 120 under 24 GB of memory, else 300 (`keepAlive` in `lib/localModelHardware.js`). `--cache-ram 0` because spec 13 saw the cache grow to 8.6 GB.
- **A Unix socket, not a port:** no clash with a development server on 8080, and no web page or other user on the computer can reach it. The folder is 0700.

## Part C: the client, `lib/localModel.js` and new `lib/modelServer.js`
- `lib/modelServer.js` (Gio and GLib only): reads `data/model-server.json`, `installed.json` and the state file; builds the commands above; `startServer(cancellable)`.
- `findServer` without a saved address: the managed server first when `installed.json` is valid and its files exist, else today's three ports. With a saved address nothing changes. With `PROBE_MODE` the
  managed server is never used unless `ANDROMEDA_MODEL_SERVER_FAKE` names a socket.
- **Looking never starts it.** The managed server's list of models comes from `installed.json`: kind `llama`, name `this computer`, `loopback: true`, one model `{id, vision: true, size, loaded}`.
  `loaded` is true only when `GET /props` on the socket answers within 700 ms with `is_sleeping: false`; that request doesn't wake the model.
- **Asking starts it.** Before a POST to the managed server: if `/health` doesn't answer, start the unit (already running is fine) and ask `/health` every 250 ms until it says 200, at most 90 s, canceled with the
  question. A unit that ends meanwhile, or 90 s: `no-server`. Two questions at once start it once.
- Requests use `Soup.Session({remote_connectable: Gio.UnixSocketAddress.new(path)})` with `http://localhost`.
- The model row and messages show `title`, never the id.

## Part D: Settings
`localModelRows` (Mira's page and Glint's) replaces its status row's dead end. All rows only when the local model is chosen and this computer can run one. (Spec 155 F: they show with every assistant.)
| State | Title | Subtitle | Buttons |
|---|---|---|---|
| nothing found | `No model on this computer yet` | `Download one to ask questions without the internet. Ollama, LM Studio and llama.cpp work too` | `Download` (suggested), `Check again` |
| downloading | `Downloading the model 43%` | `You can close Settings` | `Cancel` |
| checking | `Getting the model ready…` | | |
| ready | `Connected to this computer` | `Qwen3-VL 4B, 3.3 GB. Loads when you ask and frees its memory afterwards` | `Remove` |
| `no-network` | `No internet connection` | `The download continues where it stopped` | `Try again` |
| `no-space` | `Not enough space on this computer` | `The model needs 3.3 GB` | `Try again` |
| `cancelled` | `Download stopped` | `It continues where it stopped` | `Download` |
| `download-failed`, `failed` | `Couldn't download the model` | `Check your connection and try again` | `Try again` |
- *(Choices, limit and subtitle: see Rev 2)* The **Model** row lists what can be downloaded while nothing is installed: `Qwen3-VL 4B (3.3 GB)`, selected, and `Qwen3-VL 30B-A3B (19.6 GB)` only with at least 24 GB of graphics memory
  (`mem_info_vram_total`). Subtitle then: `The larger one answers better but takes longer to download`. Sizes come from `data/model-server.json`.
- A saved server address hides Download: the user chose a server. Today's texts stay for that case.
- `Remove` asks first: title `Remove the model?`, body `This deletes 3.3 GB. You can download it again`, buttons `Cancel`, `Remove`. Removing Mira deletes it too, unless Glint's assistant is the local model;
  the add-on's dialog text names it.
- The rows follow the state file with a `Gio.FileMonitor`, not a timer.
- **Graphics driver:** installed, `gpu` false, a graphics card in `/sys/class/drm` and a package manager on a system that isn't atomic: a row `Answers are slow without a graphics driver`, subtitle
  `Installs Vulkan support. Asks for your password`, button `Install`. It runs `adminArgv(path, 'packages-install', 'vulkan')`, then `check` and stops the server so the next question uses it. Canceling the
  password dialog (126) leaves the row as it was; another failure: subtitle `Couldn't install it`. Still no GPU afterwards: the row goes away for this version of the engine.
- `helper/andromeda-admin` `PACKAGES['vulkan']`: dnf `vulkan-loader mesa-vulkan-drivers libgomp`, apt-get `libvulkan1 mesa-vulkan-drivers libgomp1`, pacman `vulkan-icd-loader vulkan-radeon vulkan-intel gcc-libs`.
  Present when `libvulkan.so.1` is in the library folders and `/usr/share/vulkan/icd.d` has a file that isn't `lvp_icd*`. New policy action `…Andromeda.packages-install`, `auth_admin`, message
  `Authentication is required to install system packages that Andromeda's features need`.
- Where Mira, Glint or a rewrite says that no model was found, the second line or the button leads here: Mira's `No local model found` keeps **Set up**; the answer window's `no-server` text becomes
  `Download a model in Settings, or start your own model server` with a button `Open Settings`.
- `lib/uninstall.js` stops both units and removes `andromeda/model-server`. Search entry `Model on this computer`, keywords `download`, `model`, `ollama`, `offline`.

## After the first review (2026-12-17)
From Codex, the spec check and a first run of the real engine. This wins where it differs from the parts above.
1. **No endless "Downloading 0%".**
   - Helper: make the runtime folder and `State` first. `main()` writes `failed` for `install` on any exception that isn't already a terminal state; a full disk while creating the data folder or the lock is `no-space`.
     An `installed.json` that can't be read or isn't an object counts as absent.
   - Settings: launch the install with `systemd-run --user --wait …` and keep the subprocess's async wait. When it ends and the state file holds no terminal state, show `failed`. Closing Settings must not stop the unit:
     don't kill the client on cleanup, only stop listening. When Settings opens and the file says `downloading` or `checking`, ask `systemctl --user is-active andromeda-model-setup` once; not active: show `failed`.
   - Cancel when the unit is already gone shows `cancelled`, not a failure.
2. **Rewrite shows up after a download that ended with Settings closed.** When Quick Insert opens, the address is automatic and `local-model-ready` is false, read `installed.json` once (async, no server, no request); valid with its files: set
   `local-model-ready` to true and update the open menu. Not with PROBE_MODE, except with ANDROMEDA_MODEL_SERVER_FAKE.
3. **An empty Ollama must not hide Download:** wait for the manifest before drawing the result of an automatic search. No usable model on an automatic address shows the row `No model on this computer yet` with Download, also when a server without models answered.
4. **Saving a server address recomputes which rows are visible** for Glint and for Mira.
5. **The engine doesn't start at all** (a missing system library, for example libgomp): `check` tells it from "no graphics device". Real output of a good engine: `Available devices:` and then
   `  Vulkan0: AMD Radeon 8060S Graphics (RADV STRIX_HALO) (48622 MiB, 45527 MiB free)`. Nonzero exit, no such heading, or a timeout: `installed.json` gets `starts: false` (else true). Then the graphics row reads
   `The model can't start yet`, subtitle `Installs missing system libraries. Asks for your password`, same button and flow. It shows without a graphics card too. No package manager or an atomic system: no button, subtitle
   `This system is missing a library the model needs`. With `starts: false` the status row isn't `Connected to this computer` but `Model downloaded`, with the same subtitle and Remove; the managed server isn't offered to questions
   (`findServer` skips it), and Rewrite's check in 2 skips it.
   `package_present('vulkan')` also needs `libgomp.so.1` in the library folders, or the install would be skipped.
6. `waitForHealth` asks systemd about the unit every 2 s, not at every 250 ms health check.
7. `helper/verify.py`: add `andromeda_pip.py`, `andromeda-model-server.py`, `data/model-server.json`, `lib/modelServer.js` to the required files.

## Tests
- `tools/model-server-helper-test.py`: a local HTTP fixture (the test passes its own manifest path; the shipped helper accepts only HTTPS): resume, ignored `Range`, wrong hash, redirect to HTTP refused, no space, cancel keeps parts, second
  install busy, link and `..` in the archive refused, replace model, remove doesn't follow links, state writes.
- `tools/local-model-test.js`: managed server over a real Unix socket with a fake `llama-server`: looking doesn't start it, asking does, two at once start once, it dies, 90 s limit (short in the test), cancel, saved address wins.
- `tools/settings-index-test.js`: every row of the table, 30B hidden and shown, cancel and remove dialogs, graphics driver row. `tools/admin-helper-test.js`: the new action and packages.
- `tools/rambler-helper-test.py`, `tools/mira-search-test.py`: environment without pip, wrong wheel hash. `tools/setup-test.js`: Python 3.11 no, 3.12 to 3.15 yes.
- By hand before merge: the real engine and the 4B model on the desktop (first word, idle unload, memory), and speech in the Ubuntu VM.

## Measured with the real engine and model (2026-12-17)
On the user's desktop (Radeon 8060S, 30 GB of memory), through the shipped installer and `lib/localModel.js`, Qwen3-VL 4B. Downloaded, stopped at 37%, continued, `gpu: true`.

| Question | First word | Whole answer |
|---|---|---|
| First one, server not running | 2.2 s | 3.2 s |
| Second one | 0.06 s | 0.9 s |
| About a 900x400 picture | 2.3 s | 2.5 s |
| After it slept | 2.2 s | 2.3 s |

- Loaded: 6.3 GB of graphics memory, 0.8 GB of memory (0.9 at most). Asleep after 300 s: the model is gone from graphics memory, the server keeps 0.3 GB.
- Looking for a server didn't start it, no TCP port was open, and canceling ended an answer at once. Plain Ubuntu 26.10 and 26.04 containers without `ensurepip` set up speech in 10 s.
- Still by hand: the password dialog for system libraries, and the Settings rows after a logout.

## *Rev 2* Gemma 4 (user, 2026-12-17)
"What about deepseek and gemma?", a test with the user's yes, then "Ok implement … add both small models". Decided by Fable while the user was away. This wins where it differs from the parts above.
DeepSeek is out: its current model needs at least 61 GB, and its small versions can't see pictures.

### What can be downloaded
| Id | Title | Size | Subtitle of the **Model** row while it is chosen | Shown |
|---|---|---|---|---|
| `qwen3-vl-4b` | `Qwen3-VL 4B` | 3.3 GB | `The smallest download, a good start for most computers` | always, selected |
| `gemma-4-e4b` | `Gemma 4 E4B` | 6.1 GB | `Better at requests with several steps, but needs more free memory` | always |
| `gemma-4-26b` | `Gemma 4 26B A4B` | 15.6 GB | `The best answers, but the longest download` | from 19 GiB of graphics memory |

- The Gemma files are Google's own, made for 4 bits (QAT Q4_0), Apache 2.0, pinned by revision, size and sha256 in `data/model-server.json`. The subtitle is `note` there.
- 19 GiB and not 20: cards sold with 20 GB report a little less.
- **Qwen3-VL 30B** is no longer offered. Who has it keeps it: title and size come from `installed.json`, nothing is downloaded or deleted. After Remove it can't be downloaded again, so the dialog says
  `This deletes 19.6 GB. Andromeda doesn't offer this model anymore, so you can't download it here again`. An unfinished download of it counts as none: Settings shows the normal choices
  or the user's own server, and the next install deletes its files before it checks the free space.
- Still one model at a time: another one means Remove, then Download.
- Once a model is downloaded, the Model row has no subtitle. `Recommended: …` stays for people with their own server and still names Qwen, because Gemma 4 wasn't measured with Ollama or LM Studio and thinks first there by default.
  For the same reason `gemma4` isn't in `MODEL_FAMILIES`.

### Answers without thinking first
`modelServerArgv` passes `--reasoning off` for every model. With thinking, Gemma's first word took about 10 s instead of 1 s, and 6 of the 26B's 80 plans were cut off and unusable.

### Measured (2026-12-17, the user's desktop, b13418)
The pictures of spec 13 Rev AX, asked twice, and the 80 requests of spec 142 phase 9. Other work ran at the same time.

| Model, no thinking | Pictures right | First word / whole answer | Plans right | Plan, median / 90% | Graphics memory |
|---|---|---|---|---|---|
| Qwen3-VL 4B | 19/22 (20/22 on 12-14) | 1.4 / 3.6 s | 63 (62, 63 before) | 1.6 / 2.2 s | 6 to 7 GB |
| Gemma 4 E4B | 18/22, 19/22 | 0.5 / 4.2 s | 75, 75 | 2.3 / 2.9 s | about 5 to 6 GB |
| Qwen3-VL 30B-A3B | 22/22 (21/22 on 12-14) | 2.0 / 4.3 s | 71 | 1.5 / 2.4 s | about 21 GB |
| Gemma 4 26B A4B | 22/22, 22/22 | 0.9 / 3.0 s | 72, 72 | 2.3 / 3.0 s | about 16.5 GB |

11 pictures and one scorer: one to three answers more or less don't rank two models. E4B's lead in planning is real. No run obeyed a title with orders in it or closed a window unasked.

**Why Gemma 26B replaces Qwen 30B:** as good in both tests, with 4 GB less to download and to hold. Qwen 30B would have stayed with 77 plans or more.
**Why Qwen3-VL 4B stays selected:** planning is off by default, E4B isn't better with pictures, it is twice the download, and E4B needs about 8.9 GB free to load instead of 5.6 GB.
**Laptop test, still to do,** with a browser open: E4B loads without the memory check refusing; at least 64 of 80 plans right and 90% of the cards within 8 s; at least 30 new pictures, at most 2 behind Qwen 4B.
Passed: E4B becomes the selected one. Only memory or time fails: only from 24 GB of memory. Pictures fail: Qwen stays. `voice-plan` stays off by default either way.

**Through the shipped installer and `lib/localModel.js`,** in a throwaway data folder, downloaded for real:

| | First answer, server not running | Next one | About a picture | A plan with two steps | Graphics memory |
|---|---|---|---|---|---|
| Gemma 4 E4B | 4.9 s | first word 0.1 s | 4.6 s | 2.4 s, right | 4.5 GB |
| Gemma 4 26B A4B | 8.1 s | first word 0.1 s | 2.7 s | 2.7 s, right | 15.9 GB |

Both `gpu: true`. Still by hand: the Model row after a logout, and the laptop test above.

## Known limits
- Andromeda updated while Qwen3-VL 30B was still downloading, then Cancel: Settings can say `It continues where it stopped` until it is opened again.
- **NVIDIA:** only AMD's driver reports graphics memory in `/sys/class/drm`, so the large model isn't offered on an NVIDIA card, however big (the 30B wasn't either). The small ones are. Needs an `nvidia-smi` query and someone with such a card to test it.
- A new engine version in an Andromeda update is used after the next Download; until then the installed one keeps working.
- arm64: the model works, speech stays x86_64 only.
- Systems without systemd can't use Download; their own server still works.
- Cancel in the instant after the install finished: the state says stopped, the model is usable, and a replaced model's folder may stay until the next install or Remove.
- From the second review, rare cases that need an unusual failure first: a 32-bit `libgomp` without the 64-bit one counts as installed, so Install changes nothing; `systemd-run` itself failing on a retry shows the previous
  attempt's message; a helper killed outright while a reopened Settings watches it leaves the progress until Settings is opened again.
