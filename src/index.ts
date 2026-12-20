import { resolve } from "node:path";
import { Client, asBuffer } from "./client.js";
import type {
  AudioInput,
  BackendInfo,
  ModelInfo,
  ModelOptions,
  RealtimeOptions,
  Samples,
  SpeechOptions,
  SpeechOutput,
  Transcript,
  TranscriptionEvent,
  TranscriptionOptions,
} from "./types.js";

export type {
  AudioInput,
  BackendInfo,
  ModelInfo,
  ModelOptions,
  Options,
  PcmInput,
  RealtimeOptions,
  Samples,
  SpeechOptions,
  SpeechOutput,
  Transcript,
  TranscriptionEvent,
  TranscriptionOptions,
  Word,
} from "./types.js";

export interface RealtimeTranscription extends AsyncDisposable {
  /** Append complete PCM frames. Returns only newly committed text. */
  append(samples: Samples): Promise<string>;
  /** Flush the last partial window and end this turn. */
  commit(): Promise<Transcript>;
  /** Discard buffered audio and release this turn. */
  clear(): Promise<void>;
}

export interface AudioModel extends AsyncDisposable {
  readonly info: Readonly<ModelInfo>;
  backend(task: "asr" | "tts", streaming?: boolean): Promise<BackendInfo>;
  transcribe(
    file: AudioInput,
    params?: TranscriptionOptions,
  ): Promise<Transcript>;
  realtime(params?: RealtimeOptions): Promise<RealtimeTranscription>;
  transcribeStream(
    source: AsyncIterable<Samples> | Iterable<Samples>,
    params?: RealtimeOptions,
  ): AsyncGenerator<TranscriptionEvent>;
  speech(
    input: string,
    params?: SpeechOptions & { responseFormat?: "wav" | "pcm" },
  ): Promise<SpeechOutput>;
  speechStream(
    input: string,
    params?: SpeechOptions,
  ): AsyncGenerator<SpeechOutput>;
  close(): Promise<void>;
}

/** Load one local audio.cpp checkpoint. Close it when finished, or use await using. */
export async function loadModel(
  path: string,
  config: ModelOptions = {},
): Promise<AudioModel> {
  if (!path || typeof path !== "string")
    throw new TypeError("Expected a local model path");
  const client = new Client();
  const close = () => client.close();
  let info: ModelInfo;
  try {
    info = await client.call<ModelInfo>({
      op: "load",
      path: resolve(path),
      config,
    });
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }

  let active = false;
  async function realtime({
    signal,
    ...params
  }: RealtimeOptions = {}): Promise<RealtimeTranscription> {
    signal?.throwIfAborted();
    if (active)
      throw new Error("A transcription is active. Commit or clear it first.");
    active = true;
    try {
      await client.call({ op: "start", params });
    } catch (error) {
      active = false;
      throw error;
    }

    let ended: Promise<void> | undefined;
    function ensureOpen() {
      signal?.throwIfAborted();
      if (ended) throw new Error("Transcription has ended");
    }
    function release() {
      signal?.removeEventListener("abort", onAbort);
      active = false;
    }
    function clear() {
      return (ended ??= client.call<void>({ op: "reset" }).finally(release));
    }
    function onAbort() {
      void clear().catch(() => {});
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) {
      await clear();
      signal.throwIfAborted();
    }
    return {
      async append(samples) {
        ensureOpen();
        if (!(
          samples instanceof Uint8Array ||
          samples instanceof Int16Array ||
          samples instanceof Float32Array
        ))
          throw new TypeError("Expected a PCM chunk");
        const delta = await client.call<string>({ op: "append", samples });
        signal?.throwIfAborted();
        return delta;
      },
      async commit() {
        ensureOpen();
        const result = client.call<Transcript>({ op: "finish" });
        ended = result
          .then(
            () => {},
            () => client.call<void>({ op: "reset" }).catch(() => {}),
          )
          .finally(release);
        try {
          const value = await result;
          signal?.throwIfAborted();
          return value;
        } finally {
          await ended;
        }
      },
      clear,
      [Symbol.asyncDispose]: clear,
    };
  }

  return {
    info: Object.freeze(info),
    backend(task, streaming = false) {
      return client.call<BackendInfo>({ op: "backend", task, streaming });
    },
    async transcribe(file, { signal, ...params } = {}) {
      signal?.throwIfAborted();
      const result = await client.call<Transcript>({
        op: "transcribe",
        file,
        params,
      });
      signal?.throwIfAborted();
      return result;
    },
    realtime,
    async *transcribeStream(source, params) {
      const turn = await realtime(params);
      try {
        for await (const chunk of source) {
          const delta = await turn.append(chunk);
          if (delta)
            yield {
              type: "conversation.item.input_audio_transcription.delta",
              delta,
            };
        }
        const result = await turn.commit();
        yield {
          type: "conversation.item.input_audio_transcription.completed",
          transcript: result.text,
          result,
        };
      } finally {
        await turn.clear();
      }
    },
    async speech(input, { signal, responseFormat = "wav", ...params } = {}) {
      signal?.throwIfAborted();
      const output = await client.call<SpeechOutput>({
        op: "speech",
        input,
        params,
        format: responseFormat,
      });
      signal?.throwIfAborted();
      return asBuffer(output);
    },
    speechStream(input, { signal, ...params } = {}) {
      return client.stream({ op: "streamSpeech", input, params }, signal);
    },
    close,
    [Symbol.asyncDispose]: close,
  };
}
