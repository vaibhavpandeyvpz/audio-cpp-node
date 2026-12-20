# audio-cpp-node

[![npm version](https://img.shields.io/npm/v/audio-cpp-node?logo=npm&logoColor=white&color=CB3837)](https://www.npmjs.com/package/audio-cpp-node)
[![CI on main](https://img.shields.io/github/actions/workflow/status/vaibhavpandeyvpz/audio-cpp-node/ci.yml?branch=main&label=CI&logo=githubactions&logoColor=white)](https://github.com/vaibhavpandeyvpz/audio-cpp-node/actions/workflows/ci.yml)
[![Supported Node.js versions](https://img.shields.io/node/v/audio-cpp-node?logo=nodedotjs&logoColor=white&label=Node.js&color=43853D)](#get-started)
[![TypeScript declarations](https://img.shields.io/npm/types/audio-cpp-node?logo=typescript&logoColor=white&color=3178C6)](https://github.com/vaibhavpandeyvpz/audio-cpp-node/blob/main/src/index.ts)
[![License](https://img.shields.io/npm/l/audio-cpp-node?color=805AD5)](https://github.com/vaibhavpandeyvpz/audio-cpp-node/blob/main/LICENSE)

Local speech recognition and text-to-speech for Node.js. A compiled C++ Node-API addon calls [audio.cpp](https://github.com/0xShug0/audio.cpp) in a worker thread. Models stay loaded across requests. Inference runs locally without a server, Python runtime or API key.

## Get started

Use Node 22.12+ (24 recommended).

```sh
npm install audio-cpp-node
npx audio-cpp-node setup
```

The package includes precompiled Node-API bindings. The setup command downloads a pinned [audio.cpp release](https://github.com/0xShug0/audio.cpp/releases/tag/v0.9.8-mr3-acemusic) and verifies its SHA-256 before extracting with system `tar`. Supply your own local model files. See [checkpoints](#checkpoints) for the weights used in the examples.

### Hardware

| Platform | Default setup | Optional |
| --- | --- | --- |
| Windows x64 | Portable CPU | CUDA 13.3 |
| Linux x64 | Portable CPU | CUDA 13.3 |
| macOS arm64 | Metal and CPU | |

On NVIDIA hosts use `npx audio-cpp-node setup cuda` (from source, `npm run setup -- cuda`). This installs both the CUDA library and its matching user-space runtime. A compatible NVIDIA driver must already be installed. On Apple Silicon the engine uses ggml's Metal backend. In macOS VMs with an Apple Paravirtual device, `"best"` uses the CPU because the virtual GPU lacks required Metal operations. Explicit `"metal"` requests fail on that device. Linux release binaries require glibc 2.38+, libstdc++ with GLIBCXX_3.4.32, and libgomp. Use Ubuntu 24.04 or Debian 13. Debian 12's system libraries are too old for the prebuilt engine.

`loadModel(path, { backend: "best" })` prefers the installed CUDA build when present and lets audio.cpp choose the device. Request `"cuda"`, `"metal"` or `"cpu"` to require a specific backend. Use `await model.backend("asr", true)` for the active streaming device, or `await model.backend("tts")` for offline speech. This creates the corresponding session if needed. The default device index is 0 and the thread count is 4. Set `device` and `threads` when loading.

The cache lives under `~/.cache/audio-cpp-node/<release>/<platform>/`. To use another compatible [C API build](https://github.com/0xShug0/audio.cpp/blob/main/docs/c_api.md), pass `libraryPath` or set `AUDIOCPP_LIBRARY` to its shared library file (ABI 0.7). Keep companion libraries alongside it. Only load trusted libraries and models.

## Transcription

```js
import { loadModel } from "audio-cpp-node";

const model = await loadModel("models/cohere-transcribe-2.0-nano-q8_0.gguf");
try {
  console.log(model.info);
  const result = await model.transcribe("samples/speech.wav", {
    language: "en",
    timestamps: true,
  });
  console.log(result.text, result.duration, result.words);
} finally {
  await model.close();
}
```

`transcribe` accepts a local path, encoded `Buffer`, `Uint8Array`, `ArrayBuffer`, `Blob` or `File`. [@audio/decode](https://github.com/audiojs/decode) handles WAV, MP3, FLAC, WebM and other containers. For raw audio pass `{ samples, sampleRate: 16000, channels: 1 }`. Use interleaved normalized `Float32Array`, signed `Int16Array`, or little-endian PCM16 bytes. Whole-file decoding uses memory proportional to the recording.

Results include `text`, `duration` in seconds, optional `language` when reported, and `words`. Times are in seconds and bounded to the recording. Cohere emits word timings on request. Nemotron emits token pieces, which can overlap. Confidence may be zero when the engine provides no score.

### Live transcription

The API follows the turn and event semantics of [OpenAI Realtime transcription](https://developers.openai.com/api/docs/guides/realtime-transcription/) using local PCM and async iterables. No WebSocket or base64 encoding is involved.

```js
import { loadModel } from "audio-cpp-node";

export async function listen(microphone) {
  const model = await loadModel("models/nemotron-3.5-asr-streaming-0.6b-q8_0.gguf");
  try {
    for await (const event of model.transcribeStream(microphone, {
      language: "en-US",
      sampleRate: 24000,
    })) {
      if (event.type === "conversation.item.input_audio_transcription.delta") {
        process.stdout.write(event.delta);
      } else {
        console.log("\nFinal", event.transcript);
      }
    }
  } finally {
    await model.close();
  }
}
```

Supply an iterable or async iterable of complete PCM frames. Default input is mono 24 kHz. The worker downmixes and continuously resamples to 16 kHz. Each call represents one turn. The completed event contains the authoritative `transcript` and full `result`, including any text decoded during the final flush.

For manual turn boundaries, `const turn = await model.realtime({ sampleRate: 16000 })` starts a turn. Await `turn.append(chunk)` for each packet to receive newly committed text (possibly empty), then `await turn.commit()` for the final result. `await turn.clear()` discards an unfinished turn. Start another turn on the same model. There is no automatic voice activity detection.

Nemotron incrementally decodes incoming audio. Cohere commits whole windows, by default up to 35 seconds. Set `options: { audio_chunk_duration_sec: 2 }` for earlier updates at the cost of possible word splits. Use `loadOptions`, `sessionOptions`, and request `options` for model-specific audio.cpp settings. Each is a map of string, number or boolean values.

## Speech

```js
import { writeFile } from "node:fs/promises";
import { loadModel } from "audio-cpp-node";

const model = await loadModel("models/pocket-tts-english-q8_0.gguf");
try {
  const voice = { voice: "alba" };
  const wav = await model.speech("Good morning.", voice);
  await writeFile("greeting.wav", wav.data);

  for await (const chunk of model.speechStream("Here is the forecast.", voice)) {
    console.log(chunk.sampleRate, chunk.channels, chunk.data.length);
    // Send chunk.data to a PCM16 playback sink here.
  }
} finally {
  await model.close();
}
```

`speech` returns `{ data: Buffer, sampleRate, channels, format }`. The default format is WAV. Pass `responseFormat: "pcm"` for raw PCM16LE. `speechStream` returns the same shape with raw PCM16LE chunks at the model's sample rate. It accepts a complete text prompt. Pocket TTS produces native frames. Kokoro produces whole synthesized text chunks, so a short sentence can produce only one chunk. `speed` accepts 0.25–4 on models supporting it.

### Checkpoints

Download the weights from [audio.cpp's own GGUF packages](https://huggingface.co/audio-cpp/audio.cpp-gguf/tree/6cfb9fb92f11caa4c99665eff95f9ed44daad818). Other conversions with the same model name may have different metadata or layouts. The engine identifies families from the checkpoint. You can also pass a `family` hint. Check the original model and voice licenses before use.

| Test ID | Checkpoint | Tested settings |
| --- | --- | --- |
| [`nemotron`](https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/6cfb9fb92f11caa4c99665eff95f9ed44daad818/Nemotron-3.5-ASR-Streaming-0.6B-GGUF/nemotron-3.5-asr-streaming-0.6b-q8_0.gguf) | [Nemotron 3.5 ASR Streaming 0.6B](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b) | `language: "en-US"` |
| [`nano`](https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/6cfb9fb92f11caa4c99665eff95f9ed44daad818/Cohere-Transcribe-2-GGUF/cohere-transcribe-2.0-nano-q8_0.gguf) | [Cohere Transcribe 2.0 Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) | `language: "en"`, timestamps |
| [`cohere`](https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/6cfb9fb92f11caa4c99665eff95f9ed44daad818/Cohere-Transcribe-2-GGUF/cohere-transcribe-2.0-q8_0.gguf) | [Cohere Transcribe 2.0](https://huggingface.co/CohereLabs/cohere-transcribe-2.0) | `language: "en"`, timestamps |
| [`pocket`](https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/6cfb9fb92f11caa4c99665eff95f9ed44daad818/PocketTTS-GGUF/english/pocket-tts-english-q8_0.gguf) | [Pocket TTS](https://huggingface.co/kyutai/pocket-tts) | `voice: "alba"`, also download [`embeddings/alba.safetensors`](https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/6cfb9fb92f11caa4c99665eff95f9ed44daad818/PocketTTS-GGUF/english/embeddings/alba.safetensors) |
| [`kokoro`](https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/6cfb9fb92f11caa4c99665eff95f9ed44daad818/Kokoro-82M-GGUF/kokoro-82m-q8_0.gguf) | [Kokoro 82M](https://huggingface.co/hexgrad/Kokoro-82M) | Chinese `zf_xiaobei` and English `af_heart` |

Kokoro English uses [eSpeak NG](https://github.com/0xShug0/audio.cpp/blob/main/docs/espeak_phonemizer.md). Install its shared library and matching data, then set `AUDIOCPP_ESPEAK_LIBRARY` to the library file and `AUDIOCPP_ESPEAK_DATA` to the `espeak-ng-data` directory before starting Node if needed. Use `{ language: "en-us", voice: "af_heart" }`. The bundled Chinese frontend works with `{ language: "zh", voice: "zf_xiaobei" }` without eSpeak.

## Lifecycle and cancellation

One worker owns each model. It serializes requests and caches separate native sessions by task and mode. Reuse the model across calls. One live turn can be active at a time. During speech streaming the worker waits for the consumer before delivering another chunk. Use separate models for independent concurrent streams. Audio.cpp can retain merged audio internally, so split very long speech prompts.

Pass an `AbortSignal` as `signal` or break out of a stream to stop consuming. Native calls already in progress may finish, including callback-based synthesis. A pending microphone read must be stopped at the source. Close models explicitly with `await model.close()` or `await using` on supporting runtimes. Upstream backend diagnostics may appear on stderr.

## Verification and packaging

```sh
npm ci
npm run build
npm run setup
npm run typecheck
npm test
npm run test:models
npm pack
```

Build from a checkout with Node 24, Python and a C++17 toolchain for node-gyp. Place the selected GGUF files in `models/` and the Pocket TTS voice in `models/embeddings/` before running the integration suite. Set `AUDIOCPP_TEST_MODELS=nano,pocket` for a subset and `AUDIOCPP_TEST_BACKEND=cuda` or `metal` to require acceleration. The English Kokoro test runs when `AUDIOCPP_ESPEAK_LIBRARY` is set. The [fixture](samples/README.md) comes from LibriSpeech.

Local packing includes the binaries present in `prebuilds/`. CI builds all three Node-API binaries, packs them together and tests the installed tarball on Windows x64, Linux x64 and Apple Silicon. Pushing a stable version tag such as `v0.1.0` runs the same checks and publishes that tarball to npm using the repository secret `NPM_TOKEN`. The tag sets the package version. Model weights, engine downloads and build tools are excluded from the npm tarball.

MIT for this binding. The vendored C header and upstream audio.cpp engine are Apache-2.0. See [upstream license](native/vendor/LICENSE).
