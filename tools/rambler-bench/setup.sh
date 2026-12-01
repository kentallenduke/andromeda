#!/bin/bash
set -euo pipefail

# OpenVINO IRs (checked on Hugging Face 2026-11-30); faster-whisper models come through download_model.
ov_repos=(OpenVINO/whisper-base.en-int8-ov OpenVINO/whisper-small.en-int8-ov OpenVINO/whisper-small.en-int4-ov OpenVINO/Qwen3-0.6B-int4-ov OpenVINO/Qwen3-1.7B-int4-ov)
ggml_models=(ggml-base.en.bin ggml-small.en.bin ggml-small.en-q5_1.bin)
venv=${RAMBLER_BENCH_VENV:-$HOME/.cache/andromeda-rambler-bench/venv}
models=${RAMBLER_BENCH_MODELS:-$HOME/.cache/andromeda-rambler-bench/models}

case "${1-}" in
    '')
        python3 -m venv --system-site-packages "$venv"
        "$venv/bin/python" -m pip install faster-whisper openvino-genai huggingface_hub
        ;;
    fetch)
        if [[ ! -x $venv/bin/python ]]; then
            echo "Run $0 first to create the benchmark venv." >&2
            exit 1
        fi
        hub_cli="$venv/bin/huggingface-cli"
        if [[ ! -x $hub_cli ]]; then
            hub_cli="$venv/bin/hf"
        fi
        mkdir -p -- "$models"
        "$venv/bin/python" - "$models" <<'PY'
import sys

from faster_whisper.utils import download_model

for model in ('base.en', 'small.en', 'distil-small.en'):
    download_model(model, cache_dir=sys.argv[1])
PY
        "$hub_cli" download ggerganov/whisper.cpp "${ggml_models[@]}" --local-dir "$models"
        for repo in "${ov_repos[@]}"; do
            "$hub_cli" download "$repo" --local-dir "$models/${repo##*/}"
        done
        ;;
    *)
        echo "Usage: $0 [fetch]" >&2
        exit 2
        ;;
esac
