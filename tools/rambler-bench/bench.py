#!/usr/bin/env python3
"""Benchmark Rambler transcription and cleanup on recorded WAV clips."""

import argparse
from array import array
import csv
from dataclasses import dataclass
import json
import math
import multiprocessing
import os
from pathlib import Path
import re
import resource
import shutil
import statistics
import subprocess
import sys
from time import perf_counter
import unicodedata
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from rambler_cleanup import INITIAL_PROMPTS, SAMPLE_RATE, clean, passes_audio_gate, pcm_samples


_ENGINES = ('faster-whisper', 'ov-genai', 'whisper-cpp')
_CER_LANGUAGES = frozenset(INITIAL_PROMPTS)
_LLM_PROMPT = ('Rewrite this dictated text as the speaker meant it. Remove fillers and false starts, apply '
               'self-corrections, fix punctuation. Do not add or change facts. Output only the text.\n\n')
_CPP_NOTE = ('whisper.cpp timings include CLI startup, model reload, and WAV reading. '
             'Peak RSS is the highest of the CLI runs (Linux child-process rusage).')
_LOAD_TIME = re.compile(r'load time\s*=\s*(\d+(?:\.\d+)?)\s*ms')
_WORD = re.compile(r"[^\W_]+(?:['’][^\W_]+)*")
_DIGITS = re.compile(r'\d+(?:,\d{3})*(?:\.\d+)?')


@dataclass(frozen=True)
class Clip:
    path: Path
    expected: str
    spoken: str | None
    kind: str


def _reference(path):
    reference = path.read_text(encoding='utf-8').strip()
    if not _WORD.search(reference):
        raise ValueError(f'{path}: expected a nonempty text reference')
    return reference


def _prompt_kinds():
    with Path(__file__).with_name('prompts.tsv').open(encoding='utf-8', newline='') as prompts:
        return {row['id']: row['kind'] for row in csv.DictReader(prompts, delimiter='\t')}


def load_clips(directory):
    kinds = _prompt_kinds()
    clips = []
    for path in sorted(directory.glob('*.wav')):
        kind = kinds.get(path.stem, 'free')
        expected_path = path.with_suffix('.expected.txt')
        if kind == 'silence':
            if expected_path.read_text(encoding='utf-8').strip():
                raise ValueError(f'{expected_path}: expected an empty silence reference')
            clips.append(Clip(path, '', None, kind))
            continue
        spoken_path = path.with_suffix('.spoken.txt')
        spoken = _reference(spoken_path) if kind == 'scripted' or spoken_path.exists() else None
        clips.append(Clip(path, _reference(expected_path), spoken, kind))
    if not clips:
        raise ValueError(f'No WAV clips found in {directory}')
    return clips


def read_wav(path):
    try:
        with path.open('rb') as stream, wave.open(stream) as audio:
            if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) != (SAMPLE_RATE, 1, 2):
                raise ValueError('expected a 16 kHz mono signed 16-bit PCM WAV')
            frames = audio.getnframes()
            pcm = audio.readframes(frames)
            if not frames or len(pcm) != frames * 2:
                raise ValueError('empty or incomplete WAV')
    except (EOFError, ValueError, wave.Error) as error:
        raise ValueError(f'{path}: {error}') from error
    return pcm, frames / SAMPLE_RATE


def words(text):
    return [word.replace("'", '').replace('’', '') for word in _WORD.findall(text.casefold())]


def characters(text):
    return [ch for ch in unicodedata.normalize('NFKC', text).casefold() if ch.isalnum()]


def score_units(text, language='en'):
    return characters(text) if language in _CER_LANGUAGES else words(text)


def error_rate(actual, reference, language='en'):
    ref = score_units(reference, language)
    return edit_distance(score_units(actual, language), ref) / len(ref) if ref else None


def edit_distance(first, second):
    previous = list(range(len(second) + 1))
    for row, left in enumerate(first, 1):
        current = [row]
        for column, right in enumerate(second, 1):
            current.append(min(previous[column] + 1, current[-1] + 1,
                               previous[column - 1] + (left != right)))
        previous = current
    return previous[-1]


def correctness(actual, expected, language='en'):
    if actual.casefold().split() == expected.casefold().split():
        return 'exact'
    if edit_distance(score_units(actual, language), score_units(expected, language)) <= 1:
        return 'near'
    return 'wrong'


def _meaning_changed(actual, expected):
    def numbers(text):
        return [number.replace(',', '') for number in _DIGITS.findall(text)]

    def capitalized(text):
        return [word for word in _WORD.findall(text) if word[0].isupper()]

    return numbers(actual) != numbers(expected) or capitalized(actual) != capitalized(expected)


def _peak_rss_mb():
    for line in Path(f'/proc/{os.getpid()}/status').read_text().splitlines():
        if line.startswith('VmHWM:'):
            return int(line.split()[1]) * 1024 / 1_000_000
    raise RuntimeError('VmHWM missing from Linux process status')


def _load_faster_whisper(model, threads, language='en'):
    try:
        from faster_whisper import WhisperModel
        import numpy as np
    except ImportError as error:
        raise RuntimeError(f'faster-whisper is unavailable. Run setup.sh and use its venv. ({error})') from error

    download_root = os.environ.get('RAMBLER_BENCH_MODELS') or '~/.cache/andromeda-rambler-bench/models'
    started = perf_counter()
    pipeline = WhisperModel(model, device='cpu', compute_type='int8', cpu_threads=threads,
                            download_root=str(Path(download_root).expanduser()), local_files_only=True)
    cold_load = perf_counter() - started

    def prepare(pcm):
        audio = np.frombuffer(pcm, dtype='<i2').astype(np.float32)
        audio *= 1 / 32768
        return audio

    whisper_language = 'zh' if language in ('zh-hans', 'zh-hant') else language

    def transcribe(audio):
        segments, _ = pipeline.transcribe(audio, language=whisper_language, beam_size=1, vad_filter=False)
        return ' '.join(segment.text.strip() for segment in segments).strip()

    return prepare, transcribe, cold_load


def _openvino_genai():
    try:
        import openvino_genai
    except ImportError as error:
        raise RuntimeError(f'openvino-genai is unavailable. Run setup.sh and use its venv. ({error})') from error
    return openvino_genai


def _float_samples(pcm):
    return array('f', (sample / 32768 for sample in pcm_samples(pcm))).tolist()


def _load_openvino(model, device, language='en'):
    genai = _openvino_genai()
    started = perf_counter()
    pipeline = genai.WhisperPipeline(model, device)
    cold_load = perf_counter() - started
    whisper_language = 'zh' if language in ('zh-hans', 'zh-hant') else language
    options = {'language': f'<|{whisper_language}|>', 'task': 'transcribe'}
    if prompt := INITIAL_PROMPTS.get(language):
        options['initial_prompt'] = prompt

    def transcribe(audio):
        try:
            result = pipeline.generate(audio, **options)
        except (RuntimeError, TypeError, ValueError):
            if language != 'en' or not options:
                raise
            result = pipeline.generate(audio)
            options.clear()
        return ' '.join(result.texts).strip()

    return _float_samples, transcribe, cold_load


def _run_cpp(binary, model, path, threads, *, quiet, language='en'):
    whisper_language = 'zh' if language in ('zh-hans', 'zh-hant') else language
    command = [binary, '-m', model, '-f', str(path), '-nt', '-l', whisper_language, '-t', str(threads)]
    if quiet:
        command.append('-np')
    result = subprocess.run(command, capture_output=True, text=True, encoding='utf-8', errors='replace')
    if result.returncode:
        detail = result.stderr.strip() or result.stdout.strip()
        raise RuntimeError(f'{Path(binary).name} failed for {path.name} (exit {result.returncode}): {detail}')
    return result


def _cpp_transcriber(model, threads, language='en'):
    binary = shutil.which('whisper-cli') or shutil.which('whisper-cpp')
    if not binary:
        raise RuntimeError('Install whisper-cli or whisper-cpp and make it available on PATH.')
    if not Path(model).is_file():
        raise ValueError(f'{model}: whisper.cpp model file not found')

    def transcribe(path):
        return _run_cpp(binary, model, path, threads, quiet=True, language=language).stdout.strip()

    def warmup(path):
        # The CLI prints its internal load timing only with diagnostics enabled.
        result = _run_cpp(binary, model, path, threads, quiet=False, language=language)
        match = _LOAD_TIME.search(result.stderr)
        return float(match[1]) / 1000 if match else None

    return transcribe, warmup


def _transcribe_all(clips, engine, model, device, threads, language='en'):
    cpp = engine == 'whisper-cpp'
    if cpp:
        transcribe, warmup = _cpp_transcriber(model, threads, language)
        cold_load = None
    elif engine == 'faster-whisper':
        prepare, transcribe, cold_load = _load_faster_whisper(model, threads, language)
    else:
        prepare, transcribe, cold_load = _load_openvino(model, device, language)

    results = []
    warmed = False
    for clip in clips:
        pcm, duration = read_wav(clip.path)
        latency = 0.0
        raw = ''
        if passes_audio_gate(pcm):
            audio = clip.path if cpp else prepare(pcm)
            if not warmed:
                if cpp:
                    cold_load = warmup(audio)
                else:
                    transcribe(audio)
                warmed = True
            started = perf_counter()
            raw = transcribe(audio)
            latency = perf_counter() - started
        started = perf_counter()
        cleaned = clean(raw, language)
        cleanup_latency = perf_counter() - started

        metric = 'cer' if language in _CER_LANGUAGES else 'wer'
        rate = error_rate(raw, clip.spoken, language) if clip.spoken is not None else None
        grade = ('exact' if not cleaned else 'wrong') if clip.kind == 'silence' else correctness(cleaned, clip.expected, language)
        results.append(dict(id=clip.path.stem, kind=clip.kind, duration_s=duration, latency_s=latency,
                            real_time_factor=latency / duration, cleanup_s=cleanup_latency,
                            wer=rate if metric == 'wer' else None, cer=rate if metric == 'cer' else None,
                            correctness=grade, raw=raw, cleaned=cleaned,
                            expected=clip.expected, spoken=clip.spoken))
    worker_rss = _peak_rss_mb()
    peak_rss = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss * 1024 / 1_000_000 if cpp else worker_rss
    return dict(language=language, metric='cer' if language in _CER_LANGUAGES else 'wer', clips=results,
                cold_load_s=cold_load, peak_rss_mb=peak_rss, worker_peak_rss_mb=worker_rss)


def _rewrite_all(model, clips):
    genai = _openvino_genai()
    started = perf_counter()
    pipeline = genai.LLMPipeline(model, 'CPU')
    cold_load = perf_counter() - started
    results = []
    for clip in clips:
        cleaned = clip['cleaned']
        prompt = _LLM_PROMPT + cleaned
        max_tokens = 2 * len(words(cleaned)) + 20
        started = perf_counter()
        text = str(pipeline.generate(prompt, max_new_tokens=max_tokens, do_sample=False, num_beams=1)).strip()
        latency = perf_counter() - started
        results.append(dict(text=text, latency_s=latency, correctness=correctness(text, clip['expected']),
                            meaning_changed=_meaning_changed(text, clip['expected'])))
    return dict(clips=results, cold_load_s=cold_load, peak_rss_mb=_peak_rss_mb())


def _worker(send, run, args):
    with send:
        try:
            result = run(*args)
        except Exception as error:
            send.send((None, str(error)))
        else:
            send.send((result, None))


def _in_child(run, *args):
    context = multiprocessing.get_context('spawn')
    receive, send = context.Pipe(duplex=False)
    with receive, send:
        process = context.Process(target=_worker, args=(send, run, args))
        process.start()
        send.close()
        try:
            result, error = receive.recv()
        except EOFError:
            process.join()
            raise RuntimeError(f'Benchmark worker exited without results (exit {process.exitcode})') from None
        except BaseException:
            process.terminate()
            raise
        finally:
            process.join()
    if error is not None:
        raise RuntimeError(error)
    if process.exitcode:
        raise RuntimeError(f'Benchmark worker failed (exit {process.exitcode})')
    return result


def _latency_stats(latencies):
    values = sorted(latencies)
    if not values:
        return dict(count=0, p50_s=None, p90_s=None)
    return dict(count=len(values), p50_s=statistics.median(values), p90_s=values[math.ceil(.9 * len(values)) - 1])


def _exact_near_pct(clips):
    return 100 * sum(clip['correctness'] in ('exact', 'near') for clip in clips) / len(clips) if clips else None


def _summarize(results):
    prompts = _prompt_kinds()
    metric = results.get('metric', 'wer')
    clips = [clip for clip in results['clips'] if clip['kind'] != 'silence']
    silence = [clip for clip in results['clips'] if clip['kind'] == 'silence']
    rates = [clip[metric] for clip in clips if clip.get(metric) is not None]
    mean_rate = 100 * statistics.mean(rates) if rates else None
    timings = [(clip['duration_s'], clip['latency_s'] + clip['cleanup_s']) for clip in clips]
    short = _latency_stats(latency for duration, latency in timings if duration <= 20)
    exact_near = _exact_near_pct(clips)
    return dict(language=results.get('language', 'en'), metric=metric, cold_load_s=results['cold_load_s'], peak_rss_mb=results['peak_rss_mb'],
                worker_peak_rss_mb=results['worker_peak_rss_mb'],
                latency_all=_latency_stats(latency for _, latency in timings),
                latency_10_to_20_s=_latency_stats(latency for duration, latency in timings if 10 <= duration <= 20),
                latency_up_to_20_s=short,
                mean_wer_pct=mean_rate if metric == 'wer' else None,
                mean_cer_pct=mean_rate if metric == 'cer' else None,
                scripted_count=len(rates),
                exact_near_pct=exact_near, silence_ok=sum(clip['correctness'] == 'exact' for clip in silence),
                silence_count=len(silence), silence_required=list(prompts.values()).count('silence'),
                prompts_required=len(prompts), missing_clips=sorted(prompts.keys() - {clip['id'] for clip in results['clips']}))


def _gate(summary):
    metric = summary.get('metric', 'wer')
    rate_key = f'mean_{metric}_pct'
    if summary.get('language', 'en') != 'en':
        # Spec 103's ship rule for the other languages.
        rate, count = summary[rate_key], summary['scripted_count']
        checks = {
            rate_key: dict(value=rate, comparison='<=', limit=8, passed=None if rate is None else rate <= 8),
            'scripted_count': dict(value=count, comparison='>=', limit=40, passed=True if count >= 40 else None),
        }
        statuses = [check['passed'] for check in checks.values()]
        verdict = 'FAIL' if False in statuses else 'INCOMPLETE' if None in statuses else 'PASS'
        return dict(verdict=verdict, checks=checks)
    checks = {
        'p90_up_to_20_s': (summary['latency_up_to_20_s']['p90_s'], '<=', 1.0),
        rate_key: (summary[rate_key], '<=', 8),
        'exact_near_pct': (summary['exact_near_pct'], '>=', 85),
        'peak_rss_mb': (summary['peak_rss_mb'], '<=', 800),
    }
    results = {}
    for name, (value, comparison, limit) in checks.items():
        passed = None if value is None else (value <= limit if comparison == '<=' else value >= limit)
        results[name] = dict(value=value, comparison=comparison, limit=limit, passed=passed)
    ok, count, required = (summary[key] for key in ('silence_ok', 'silence_count', 'silence_required'))
    silence_passed = False if ok < count else True if count == required else None
    results['silence_ok'] = dict(value=ok, comparison='==', limit=required, passed=silence_passed)
    missing = summary['missing_clips']
    required = summary['prompts_required']
    results['prompts_present'] = dict(value=required - len(missing), comparison='==', limit=required,
                                      passed=None if missing else True)
    statuses = [check['passed'] for check in results.values()]
    verdict = 'FAIL' if False in statuses else 'INCOMPLETE' if None in statuses else 'PASS'
    return dict(verdict=verdict, checks=results)


def _number(value, precision=3):
    return '--' if value is None else f'{value:.{precision}f}'


def print_report(report):
    header = f"{report['engine']} | {report['model']} | {report['device']}"
    print(f"{header} | {report['language']}" if report.get('language') else header)
    for note in report['notes']:
        print(note)
    summary = report['summary']
    metric = summary.get('metric', 'wer')
    label = metric.upper()
    llm = report.get('llm', {})
    llm_summary = llm.get('summary')
    extra = '   LLM (s)  LLM grade  Meaning changed' if llm_summary else ''
    print(f'\n{"Clip":<8} {"Audio (s)":>9} {"ASR (s)":>8} {"RTF":>7} '
          f'{f"{label} (%)":>8} {"Cleanup (s)":>12} {"Grade":>7}{extra}')
    for clip in report['clips']:
        rate = clip.get(metric)
        rate = None if rate is None else 100 * rate
        extra = ''
        if 'llm' in clip:
            rewrite = clip['llm']
            changed = 'yes' if rewrite['meaning_changed'] else 'no'
            extra = f" {rewrite['latency_s']:9.3f} {rewrite['correctness']:>10} {changed:>16}"
        print(f"{clip['id']:<8} {clip['duration_s']:9.2f} {clip['latency_s']:8.3f} "
              f"{clip['real_time_factor']:7.3f} {_number(rate, 1):>8} {clip['cleanup_s']:12.6f} "
              f"{clip['correctness']:>7}{extra}")

    print(f"\nCold load (s) {_number(summary['cold_load_s'])} | Peak RSS (MB) {summary['peak_rss_mb']:.1f}")
    print('Warm engine latency (ASR + cleanup)')
    for row_label, key in (('Overall', 'latency_all'), ('10–20 s', 'latency_10_to_20_s'),
                           ('Up to 20 s', 'latency_up_to_20_s')):
        stats = summary[key]
        print(f"{row_label:<10} ({stats['count']:2} clips)  p50 {_number(stats['p50_s'])} s  "
              f"p90 {_number(stats['p90_s'])} s")
    print(f"Mean {label} (%) {_number(summary[f'mean_{metric}_pct'], 1)} ({summary['scripted_count']} scripted clips) | "
          f"Exact + near {_number(summary['exact_near_pct'], 1)}% | "
          f"silence ok {summary['silence_ok']}/{summary['silence_count']}")
    print(f"Gate {report['gate']['verdict']} (engine p90 ≤ 1.0 s for clips up to 20 s, {label} ≤ 8%, exact + near ≥ 85%, "
          f"RSS ≤ 800 MB, silence ok {summary['silence_ok']}/{summary['silence_required']})")
    if summary['missing_clips']:
        print('Missing prompt clips: ' + ', '.join(summary['missing_clips']))
    print('release→insert: measure in nested shell (see spec)')
    if llm_summary:
        stats = llm_summary['latency']
        print(f"\nLLM on CPU, added p50 {_number(stats['p50_s'])} s and p90 {_number(stats['p90_s'])} s | "
              f"Peak RSS {llm_summary['peak_rss_mb']:.1f} MB | Exact + near {_number(llm_summary['exact_near_pct'], 1)}% | "
              f"Meaning changed in {llm_summary['meaning_changed_count']} clips")
    elif llm:
        print(f"\nLLM benchmark failed: {llm['error']}", file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--clips', required=True, type=Path)
    parser.add_argument('--engine', required=True, choices=_ENGINES)
    parser.add_argument('--model', required=True, help='model name or path')
    parser.add_argument('--device', choices=('CPU', 'NPU', 'GPU'), default='CPU', help='OpenVINO device (default CPU)')
    parser.add_argument('--language', default='en', help='language code for ASR and cleanup (default en)')
    parser.add_argument('--threads', type=int, default=4, help='faster-whisper and whisper.cpp threads (default 4)')
    parser.add_argument('--llm', metavar='OV_MODEL_DIR', help='also measure an OpenVINO LLM on CPU')
    parser.add_argument('--json', type=Path, metavar='OUT', help='save metrics and transcripts')
    args = parser.parse_args()
    if args.threads < 1:
        parser.error('--threads must be positive')
    if not re.fullmatch(r'[a-z]{2,3}(?:-[a-z]+)?', args.language):
        parser.error('--language must be a lowercase language code')

    try:
        clips = load_clips(args.clips)
        base = _in_child(_transcribe_all, clips, args.engine, args.model, args.device, args.threads, args.language)
        summary = _summarize(base)
        notes = ['p50 is the median and p90 uses nearest rank. RSS is in decimal MB.']
        if args.engine == 'whisper-cpp':
            notes.append(_CPP_NOTE)
            if base['cold_load_s'] is None:
                notes.append('This CLI build did not report its cold load time.')
        device = {'faster-whisper': 'CPU', 'ov-genai': args.device, 'whisper-cpp': 'CLI default'}
        report = dict(engine=args.engine, model=args.model, device=device[args.engine], language=args.language,
                      threads=None if args.engine == 'ov-genai' else args.threads, notes=notes,
                      summary=summary, gate=_gate(summary), clips=base['clips'])
        if args.llm:
            report['llm'] = dict(model=args.llm, device='CPU')
            speech = [clip for clip in report['clips'] if clip['kind'] != 'silence']
            try:
                rewrites = _in_child(_rewrite_all, args.llm, speech)
            except RuntimeError as error:
                report['llm']['error'] = str(error)
            else:
                report['llm']['summary'] = dict(latency=_latency_stats(clip['latency_s'] for clip in rewrites['clips']),
                                                cold_load_s=rewrites['cold_load_s'],
                                                peak_rss_mb=rewrites['peak_rss_mb'],
                                                exact_near_pct=_exact_near_pct(rewrites['clips']),
                                                meaning_changed_count=sum(item['meaning_changed'] for item in rewrites['clips']))
                for clip, rewrite in zip(speech, rewrites['clips'], strict=True):
                    clip['llm'] = rewrite
        print_report(report)
        if args.json:
            args.json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        return 1 if 'error' in report.get('llm', {}) else 0
    except (OSError, RuntimeError, ValueError) as error:
        print(f'bench.py: {error}', file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == '__main__':
    sys.exit(main())
