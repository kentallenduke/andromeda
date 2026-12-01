# Rambler dictation benchmark

1. From `tools/rambler-bench`, run `./setup.sh && ./setup.sh fetch`. Verify the OpenVINO repo IDs in `setup.sh` before fetching.
2. On the laptop, run `./record.sh ~/rambler-clips`. Follow the prompts and run it again to resume.
3. Activate the venv with `source "${RAMBLER_BENCH_VENV:-$HOME/.cache/andromeda-rambler-bench/venv}/bin/activate"`. Set `models=${RAMBLER_BENCH_MODELS:-$HOME/.cache/andromeda-rambler-bench/models}`.
4. Check `free -m` before each heavy bench. Run them one at a time, never on a machine running another benchmark or a nested shell.
5. Run `./bench.py --clips ~/rambler-clips --engine faster-whisper --model base.en`.
6. Run `./bench.py --clips ~/rambler-clips --engine ov-genai --device NPU --model "$models/whisper-base.en-int8-ov"`.
7. With `whisper-cli` on `PATH`, run `./bench.py --clips ~/rambler-clips --engine whisper-cpp --model "$models/ggml-base.en.bin"`.
8. Read the gate in the summary. Pass requires every `prompts.tsv` clip, empty results for silence, engine latency (ASR + cleanup) p90 ≤ 1.0 s for clips up to 20 s, WER ≤ 8%, exact + near ≥ 85%, and peak RSS ≤ 800 MB. Measure release-to-insert latency in a nested shell with Dictation running. See the [Dictation spec](../../docs/specs/103-dictation.md#budget-and-gate-phase-0). Use `--json OUT` to save results or `--llm OV_MODEL_DIR` to measure an optional rewrite.
