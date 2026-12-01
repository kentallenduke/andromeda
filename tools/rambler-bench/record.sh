#!/bin/bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
    echo "Usage: $0 <clips-dir>" >&2
    exit 2
fi
if ! command -v pw-record >/dev/null; then
    echo 'pw-record is required (install the PipeWire tools).' >&2
    exit 1
fi

prompts=$(dirname "$(realpath "$0")")/prompts.tsv
mkdir -p -- "$1"
clips=$(realpath -- "$1")
staging=$(mktemp -d -- "$clips/.recording.XXXXXX")
recorder=
set -m # Let the background recorder receive SIGINT.

stop_recording() {
    kill -INT "$recorder" 2>/dev/null || true
    local status=0
    wait "$recorder" || status=$?
    recorder=
    [[ $status == 0 || $status == 130 ]]
}

cleanup() {
    if [[ -n $recorder ]]; then
        stop_recording || true
    fi
    rm -rf -- "$staging"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

ask() {
    printf '%s ' "$1"
    IFS= read -r answer || exit 0
}

duration() {
    python3 - "$1" <<'PY'
import sys
import wave

try:
    with wave.open(sys.argv[1]) as audio:
        frames = audio.getnframes()
        if frames == 0 or len(audio.readframes(frames)) != frames * 2:
            raise ValueError('empty or incomplete recording')
        print(f'{frames / audio.getframerate():.2f} s')
except (OSError, EOFError, ValueError, wave.Error) as error:
    sys.exit(f'Could not read recording: {error}')
PY
}

{
    IFS= read -r header <&3
    while IFS= read -r row <&3; do
        IFS=$'\x1f' read -r id kind topic spoken expected <<< "${row//$'\t'/$'\x1f'}"
        if [[ -s $clips/$id.wav ]]; then
            if [[ $kind == silence && -f $clips/$id.expected.txt && ! -s $clips/$id.expected.txt ]] ||
                [[ -s $clips/$id.expected.txt && ( $kind == free || ( $kind == scripted && -s $clips/$id.spoken.txt ) ) ]]; then
                continue
            fi
        fi
        printf '\n%s\n' "$id"
        if [[ $kind == scripted ]]; then
            printf 'Read this aloud, naturally:\n%s\n' "$spoken"
        elif [[ $kind == silence ]]; then
            printf '%s\n' "$topic"
        else
            printf 'Ramble about this for 10–30 s:\n%s\n' "$topic"
        fi

        while true; do
            ask 'Press Enter to start, or q to quit.'
            [[ $answer != q ]] || exit 0
            [[ -z $answer ]] || continue
            pw-record --rate 16000 --channels 1 --format s16 "$staging/$id.wav" &
            recorder=$!
            ask 'Recording. Press Enter to stop, r to restart, or q to quit.'
            if ! stop_recording; then
                echo 'pw-record failed.' >&2
                exit 1
            fi
            [[ $answer != q ]] || exit 0
            if [[ $answer == r ]]; then
                rm -f -- "$staging/$id.wav"
                continue
            fi
            if ! length=$(duration "$staging/$id.wav"); then
                rm -f -- "$staging/$id.wav"
                continue
            fi
            printf 'Duration: %s\n' "$length"
            while true; do
                ask 'Press Enter to keep it, r to re-record, or q to quit.'
                case "$answer" in
                    '') break ;;
                    r) rm -f -- "$staging/$id.wav"; continue 2 ;;
                    q) exit 0 ;;
                esac
            done

            if [[ $kind == free ]]; then
                while true; do
                    ask 'Type the clean text you meant:'
                    [[ $answer =~ [^[:space:]] ]] && break
                done
                expected=$answer
            elif [[ $kind == scripted ]]; then
                expected=${expected//\\n/$'\n'}
                printf '%s\n' "$spoken" > "$staging/$id.spoken.txt"
                mv -- "$staging/$id.spoken.txt" "$clips/$id.spoken.txt"
            fi
            if [[ $kind == silence ]]; then
                : > "$staging/$id.expected.txt"
            else
                printf '%s\n' "$expected" > "$staging/$id.expected.txt"
            fi
            mv -- "$staging/$id.expected.txt" "$clips/$id.expected.txt"
            mv -- "$staging/$id.wav" "$clips/$id.wav"
            break
        done
    done
} 3< "$prompts"
