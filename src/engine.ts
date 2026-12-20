import { createRequire } from "node:module";
import { libraryPath, platform } from "./runtime.js";
import { decodeAudio, wav, mono, checkFormat, Resampler } from "./audio.js";
import type {
  AudioInput,
  BackendInfo,
  ModelInfo,
  ModelOptions,
  Options,
  RealtimeOptions,
  Samples,
  SpeechOptions,
  SpeechOutput,
  Transcript,
  TranscriptionOptions,
} from "./types.js";

type Entries = [string, string][];
type Emit = (audio: SpeechOutput) => boolean;
interface NativeModel {
  inspect(): ModelInfo;
  backend(task: "asr" | "tts", streaming: boolean): BackendInfo;
  close(): void;
  transcribe(samples: Float32Array, rate: number, options: Entries): Transcript;
  start(options: Entries): void;
  append(samples: Float32Array): string;
  finish(): Transcript;
  reset(): void;
  speech(
    input: string,
    language: string,
    voice: string | null,
    options: Entries,
  ): SpeechOutput;
  speech(
    input: string,
    language: string,
    voice: string | null,
    options: Entries,
    emit: Emit,
  ): void;
}

const { Model } = createRequire(import.meta.url)(
  "../prebuilds/" + platform + ".node",
) as {
  Model: new (
    library: string,
    path: string,
    family: string,
    backend: string,
    device: number,
    threads: number,
    load: Entries,
    session: Entries,
  ) => NativeModel;
};

function string(value: string) {
  if (typeof value !== "string" || value.includes("\0") || !value.trim())
    throw new TypeError("Expected a non-empty string without NUL bytes");
  return value;
}
function entries(options: Options = {}): Entries {
  return Object.entries(options).map(([key, value]) => {
    if (typeof value === "number" && !Number.isFinite(value))
      throw new TypeError("Non-finite option " + key);
    if (!["number", "string", "boolean"].includes(typeof value))
      throw new TypeError("Invalid option " + key);
    return [string(key), string(String(value))];
  });
}

function speechArgs(
  input: string,
  params: SpeechOptions,
): [string, string, string | null, Entries] {
  const { language, voice, speed } = params;
  const values = { ...params.options };
  if (speed !== undefined) {
    if (!Number.isFinite(speed) || speed < 0.25 || speed > 4)
      throw new RangeError("Speed must be between 0.25 and 4");
    values.speed = speed;
  }
  return [
    string(input),
    language === undefined ? "" : string(language),
    voice === undefined ? null : string(voice),
    entries(values),
  ];
}

export class Engine {
  readonly native: NativeModel;
  readonly info: ModelInfo;
  private live?: { resampler: Resampler; channels: number };

  constructor(path: string, config: ModelOptions) {
    const {
      backend = "best",
      threads = 4,
      device = 0,
      sessionOptions,
      loadOptions,
      family,
    } = config;
    if (
      !Number.isInteger(threads) ||
      threads < 1 ||
      threads > 1024 ||
      !Number.isInteger(device) ||
      device < 0 ||
      device > 2147483647
    )
      throw new RangeError("Invalid threads or device");
    this.native = new Model(
      libraryPath(config.libraryPath, backend),
      string(path),
      family === undefined ? "" : string(family),
      string(backend),
      device,
      threads,
      entries(loadOptions),
      entries(sessionOptions),
    );
    this.info = this.native.inspect();
  }

  private asrOptions(params: TranscriptionOptions) {
    const values = { ...params.options };
    if (params.language !== undefined)
      values.language = string(params.language);
    // Nemotron emits token times unconditionally.
    if (params.timestamps && this.info.family !== "nemotron_asr")
      values.return_timestamps = true;
    return entries(values);
  }

  async transcribe(file: AudioInput, params: TranscriptionOptions) {
    const { samples, sampleRate } = await decodeAudio(file);
    return this.native.transcribe(samples, sampleRate, this.asrOptions(params));
  }

  start(params: RealtimeOptions) {
    const { sampleRate = 24000, channels = 1 } = params;
    checkFormat(sampleRate, channels);
    this.native.start(this.asrOptions(params));
    this.live = { resampler: new Resampler(sampleRate), channels };
  }

  append(samples: Samples) {
    if (!this.live) throw new Error("No active transcription");
    const data = this.live.resampler.push(mono(samples, this.live.channels));
    return data.length ? this.native.append(data) : "";
  }

  finish() {
    if (!this.live) throw new Error("No active transcription");
    const tail = this.live.resampler.push(new Float32Array(), true);
    if (tail.length) this.native.append(tail);
    this.live = undefined;
    return this.native.finish();
  }

  reset() {
    this.native.reset();
    this.live = undefined;
  }

  speech(input: string, params: SpeechOptions, format: SpeechOutput["format"]) {
    if (format !== "wav" && format !== "pcm")
      throw new TypeError("Expected wav or pcm");
    const pcm = this.native.speech(...speechArgs(input, params));
    return format === "wav" ? wav(pcm) : pcm;
  }

  streamSpeech(input: string, params: SpeechOptions, emit: Emit) {
    this.native.speech(...speechArgs(input, params), emit);
  }
}
