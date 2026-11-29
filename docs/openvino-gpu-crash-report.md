# [Bug]: GPU plugin segfaults in `IStreamsExecutor::Config::update_executor_config` when the process may only use LP E-cores without L3 (Wildcat Lake + intel_lpmd)

Draft for https://github.com/openvinotoolkit/openvino/issues — not filed yet.

## Environment

- OpenVINO 2026.4.1 (`2026.4.1-22982-e213a147257-releases/2026/4`), openvino-genai 2026.4.1.0, pip wheels, Python 3.12
- Fedora 45, kernel 7.3.3-300.fc45.x86_64, intel-compute-runtime 26.35.39758.11, level-zero 26.35.39758.11
- CPU: Intel Core 5 320 (Wildcat Lake), 6 CPUs: cpu0-1 P-cores (own L2, shared L3);
  cpu2-5 LP E-cores (one shared L2, **no L3**: `/sys/devices/system/cpu/cpu{2..5}/cache/index3` does not exist)
- GPU: "Intel(R) Graphics (iGPU)"
- `intel-lpmd` 0.1.0 (enabled by default on Fedora): at low load it sets the cgroup
  `cpuset.cpus.effective` to `2-5`, so every process may only run on the LP E-cores.

## Reproduction

Any model; a 2 MB one is enough (Silero VAD ONNX):

```sh
taskset -c 2-5 python -c "import openvino as ov; c = ov.Core(); c.compile_model(c.read_model('silero_vad.onnx'), 'GPU')"
# Segmentation fault (core dumped)
```

| Allowed CPUs | GPU compile |
|---|---|
| `2-5`, `2-3`, `3-5`, `2,4` (≥ 2 LP E-cores, no P-core) | crashes every time (6/6 each) |
| `2` (one LP E-core) | OK (8/8) |
| `0`, `1`, `0-5`, `0,2-5` (any P-core allowed) | OK (8/8 each) |
| `2-5` with `COMPILATION_NUM_THREADS=1` | **OK (5/5)** |
| `2-5` with `COMPILATION_NUM_THREADS=2` or `4` | crashes (5/5) |
| `2-5` with `ENABLE_CPU_PINNING=False` (CPU and GPU) | crashes (6/6) |

Without `taskset`, the same happens whenever intel_lpmd has confined the system to `2-5`, which makes
it look intermittent in practice (`WhisperPipeline`, `LLMPipeline`, `VLMPipeline` and plain
`compile_model` on GPU all affected; ~1 in 3 LLM loads for us).

## Backtrace

```
Signal: 11 (SEGV) si_code: SEGV_MAPERR
#0 ov::threading::IStreamsExecutor::Config::update_executor_config() (libopenvino.so.2641 + 0x8e8980)
#1 ov::threading::IStreamsExecutor::Config::update_executor_config(bool) (libopenvino.so.2641 + 0x8e954f)
#2 n/a (libopenvino_intel_gpu_plugin.so + 0xfda7b4)
#3 n/a (libopenvino_intel_gpu_plugin.so + 0x6ced5b)
...
#11 n/a (libopenvino.so.2641 + 0x8ccfaa)
```

## Notes

- The CPU map built in `lin_system_conf.cpp` keeps L3-less CPUs that have an L2 (`info_index = 1`)
  and classifies them as `LP_EFFICIENT_CORE_PROC`; with only those CPUs valid, the GPU plugin's
  compilation streams config for >1 thread appears to produce a streams table that
  `update_executor_config` dereferences out of range (e.g. an empty `_streams_info_table[0]`, or a
  `PROC_TYPE` outside `threads_proc_type`). We have not built with symbols to confirm the line.
- Workaround: pass `COMPILATION_NUM_THREADS=1` to GPU compiles on such machines.
