# Post-mortem: Voice and Local AI (specs 43–45)

**Removed 2026-11-13.** The user canceled the voice assistant ("no more voice assistant") and asked
for all of its code, specs and entry points to be removed. Magic Pointer (Glint) keeps everything it
shared with Voice. The user didn't give one reason; this document reconstructs what went wrong from
the commits, the specs, the handover notes and the overnight QA log.

## In numbers

- **Time:** 11 hours, from spec 43 at 11-12 15:40 to the last Voice fix at 11-13 02:39.
- **Volume:** 65 commits and about 6,700 lines across two Python helpers, one feature, seven libraries,
  ten test files and three specs.
- **Spec churn:** 8 revisions of spec 43, plus spec 44 (Local AI, 2 revisions) and spec 45 (actions,
  never built).
- **Live without use:** it went live in `andromeda-stable` on the evening of 11-12. Every handover after
  that says it was unseen in a real session, and the user never confirmed using it there.
- **Disk:** about 141 GB of model, environment and cache data had built up, about 136 GB of which was deleted at removal (see "Data cleanup").
- **Damage:** one global OOM took down the user's real GNOME session (11-12 19:34).

## What it became

The spec started as **"Voice for Glint"**: a shortcut, a listening pill, on-device Whisper, a few
local commands, and a hand-off of the question to Glint's online assistant. Eleven hours later it was a
complete local assistant:

- **Hearing:** Whisper small on the NPU, with Silero VAD to detect speech.
- **Answering:** a local LLM, first Phi-4 mini, then Qwen 3.5 2B, then Gemma 4 E4B on the GPU, and
  finally Gemma on the CPU.
- **Current questions:** Wikipedia search, after DuckDuckGo started returning bot challenges.
- **Speaking:** Kokoro text-to-speech.
- **Conversation:** follow-up questions with automatic listening, and typed questions.
- **Entry points:** a top-bar button with its own icon, a mic in the app-drawer search field, and
  holding the launcher.
- **Polish:** start and stop chimes, and a popup with animated energy bands in both themes.
- **Still unbuilt at removal:** spec 45, which would let the model act (apps, settings, volume, timers,
  lock), and part 4 (dictation into Glint), the part closest to the original goal.

## What went wrong

### 1. The scope grew faster than anything was used
Each revision was written while the previous one was still being built or had just merged:

- **Spec timing:** Rev 2 (more entry points) came out at 16:59, before the user had heard one answer.
  Rev 3 (spoken answers) followed at 17:29, and spec 45 (actions) at 19:07, while Rev 4 was still being
  built.
- **The goal changed silently:** the original purpose, voice input for Glint, was dropped in spec 44
  Rev 1 ("Voice is local only"). No spec said that the goal had changed from "talk to Glint" to "be an
  assistant".
- **Effect:** every later decision optimized a product nobody had tried.

### 2. The model didn't fit the machine
This laptop has 15.5 GB of RAM, and the user's desktop, browsers and several agent sessions share it.

- **Memory:** Gemma 4 E4B held about 7 GB while loaded on the GPU, and about 5.7 GB charged on the CPU.
- **OOM crash:** at 19:34 on 11-12, a nested voice test plus a probe shell, another nested shell and
  Brave filled 8 GB of swap. The kernel killed Xwayland, and the user's real GNOME Shell aborted with it.
- **Mitigations:** the response was a memory guard, systemd scopes (6–7 GB caps), one helper at a time,
  `nice 10` and CPU-only defaults. Each one managed a design that didn't fit; none made it fit.
- **Disk:** compile experiments left 34 OpenVINO blobs of about 2.8 GB each in `ov-cache` (97 GB).

### 3. Answers were slow or wrong, and usually one of the two
- **Phi-4 mini (GPU):** segfaulted in OpenVINO, twice in a row.
- **Qwen 3.5 2B:** stated wrong facts ("15% of 80" → "120% … 800", a metric cup of 458 ml, the wrong US
  president). Under greedy decoding it looped ("I am a wall made of glass…" ×14).
- **Gemma 4 E2B:** fast, but wrong.
- **Gemma 4 E4B:** correct, but slow. The first word took about 15 s with web search, and the cold first
  answer about 21 s. While it generated, the shell dropped frames: 15–16 slow frames per answer, cut to
  4–5 by `nice 10`.

An assistant that is slower than typing the question into a browser has no reason to exist. That was
true for most of the feature's life, and no benchmark gate caught it. Spec 45 proposed a gate (≥90%
correct, ≤2 s), but it came last and was never applied to spec 44.

### 4. The platform fought every layer
Each of these problems took a fix and a commit, and none of the fixes made the product better:

- **OpenVINO GPU:** crashed because `intel_lpmd` confines the CPU set to cores without L3 cache. The
  helper was pinned to one core.
- **NPU:** compiles failed for the LLMs.
- **Audio capture:** `pw-record` wrote big-endian AU to stdout.
- **Whisper:** hallucinated "Mirror, mirror on the wall." on very short holds.
- **Web search:** DuckDuckGo started serving a bot challenge.
- **GNOME 51:** `addTopChrome` has no `affectsInputRegion`. Captured-event handlers were skipped under
  `pushModal`, which left Escape dead in a real shell.
- **Popup layout:** the popup jumped because of a pending-relayout natural height, and the answer was
  clipped by a stock `.osd-window` label margin.

### 5. The look was redesigned while the function was unproven
About half of the 65 commits are look and feel:

- **Glow:** four tuning passes in ten minutes, then a dark scrim, an equalizer and a four-band version.
- **Removed again:** at 19:00 the whole glow and scrim were removed for a single popup with bands inside.
- **More rounds:** a light-theme redesign with three mockups, 16 chime candidates over six rounds, and
  eight icon concepts.

This work was careful, but it polished a feature whose core loop (ask → correct answer in a few
seconds) never worked well.

### 6. It shipped before anyone verified it
- **Live without checks:** Voice went live in stable on 11-12 ("fast track to master") without a shell
  probe, by the no-probes-while-prototyping rule, and without anyone using it in a real session.
- **Overnight QA:** the first real pass, on 11-13, found 14 more bugs:
  - a canceled ask released the wrong request;
  - a reused systemd scope name made Voice unavailable for 30 s;
  - the start chime played before startup could fail;
  - Escape and click-outside were dead in the typed field;
  - the last line of an answer was clipped;
  - the shell janked while Gemma generated.
- **Handovers:** every handover carried the same note: "needs logout, unseen on screen".

### 7. Heavy tests ran in parallel on one laptop
Nested shells, probes, LLM benchmarks and Gemma loads ran at the same time as other agents' work.
That caused the OOM above, inotify exhaustion (one shell at a time overnight), memory-guard kills of
Voice's own test runs, and timing flakes elsewhere.

## What went right (and stays)

- **OpenVINO GPU crash:** the root cause (`intel_lpmd` + a multi-threaded GPU compile) and its write-up
  `docs/openvino-gpu-crash-report.md` also apply to Magic Pointer's vision helper.
- **Glint energy colors:** spec 13 Rev AN (one color family per assistant) came out of the Voice glow
  work and stays in Glint.
- **Nested test tooling:** headless mode, sample data, and Flatpaks that open inside the nested shell
  all stay.
- **Speech recognition:** Whisper small on the NPU reached 200–460 ms per utterance, so speech
  recognition was never the problem.

## Lessons for the next spec

1. **Budget before building.** A spec that loads a model states its RAM, disk and time-to-first-answer
   on this laptop next to everything else that runs. Build starts only after a benchmark meets the
   budget.
2. **One revision in use before the next.** A new Rev starts after the user has used the last one in
   their real session, not after it merges.
3. **Function before finish.** No mockups, sounds or icons until the core loop works at an acceptable
   speed and accuracy.
4. **Keep the goal at the top of the spec.** When a revision changes the goal (here "voice for Glint"
   became "a local assistant"), say so in the spec, and ask the user whether that is still what they
   want.
5. **Nothing reaches stable unseen.** At least one run in a real shell (probe or nested) before a
   feature goes live.
6. **Heavy AI tests run alone,** with `free -m` checked first and a memory guard running.

## What was removed

- **Specs:** 43, 44 and 45.
- **Helpers:** `andromeda-voice.py` and `andromeda-local-ai.py`.
- **Code:** `features/voice.js`, `lib/voice*.js`, `lib/launcherVoice.js` and `lib/localAiSearch.js`; the orphaned `lib/localAi.js` followed on 2026-11-13.
- **Assets:** the Voice icons and sounds.
- **Settings:** the `voice-*` and `debug-voice` keys, and the Voice group in preferences.
- **Entry points:** the top-bar button, the drawer mic and the launcher hold.
- **Shared code:** the energy effect's `row` kind and the Voice CSS in `dynamicColor`.
- **Tooling:** the `voice` probe mode and its helpers, the Voice and Local AI tests, and the Voice
  NOTICE entries.
- **Nested tests:** `tools/nested.sh --voice` became `--vision`, which links only what Magic Pointer
  needs.

## Data cleanup (2026-11-13, with the user's OK)

- **Deleted:** `~/.cache/andromeda-voice-test` (32 GB), `~/.local/share/andromeda/models/local-ai`
  (11 GB), `~/.local/share/andromeda/voice-venv` and `models/voice` (0.9 GB).
- **Trimmed:** `~/.cache/andromeda/ov-cache`, from 97 GB to 7.3 GB. The 38 compiled Gemma blobs
  (2.9 GB each) went; the Magic Pointer vision compiles and `vision-venv` stay.
- **Kept:** the orphaned dconf key `voice-local-web`, which is harmless.

The git branches `voice` and `qa13-voice` and the clean worktree `andromeda-wt-voice` are history only.
