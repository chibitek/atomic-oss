# Atomic Dictation for Windows: third-party notices

`atomic-dictation-win.exe` (native/AtomicDictationWin) includes:

| Component | Version | License | Source |
|---|---|---|---|
| sherpa-onnx (Rust bindings and statically linked C/C++ library) | 1.13.8 | Apache-2.0 | https://github.com/k2-fsa/sherpa-onnx |
| ONNX Runtime (statically linked by sherpa-onnx) | as pinned by sherpa-onnx 1.13.8 | MIT | https://github.com/microsoft/onnxruntime |
| cpal | 0.15 | Apache-2.0 | https://github.com/RustAudio/cpal |
| serde, serde_json | 1.x | MIT OR Apache-2.0 | https://github.com/serde-rs |
| sha2 (RustCrypto) | 0.10 | MIT OR Apache-2.0 | https://github.com/RustCrypto/hashes |

The exact dependency set is pinned in `Cargo.lock`.

Downloaded on request, not shipped in the installer:

| Model | License | Source |
|---|---|---|
| NVIDIA Parakeet TDT 0.6B v3, sherpa-onnx int8 export | CC-BY-4.0 (NVIDIA) | https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3, export at https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8 |

Ported (not copied) logic: chunking and the transcript integrity gate follow
Atomic's own `native/DictationCore` (from Mabel, MIT, Chibitek, Inc.).
