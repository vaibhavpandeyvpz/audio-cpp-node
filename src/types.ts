export type Options = Record<string, string | number | boolean>;

export interface ModelOptions {
  /** Override discovery with an absolute or relative path to the C API library. */
  libraryPath?: string;
  family?: string;
  backend?: string;
  device?: number;
  threads?: number;
  loadOptions?: Options;
  sessionOptions?: Options;
}

export interface BackendInfo {
  backend: string;
  device: number;
  description: string;
}

export interface ModelInfo {
  family: string;
  version: string;
  transcription: boolean;
  realtime: boolean;
  speech: boolean;
  streamingSpeech: boolean;
}

/** Interleaved, normalized floats, signed PCM16, or little-endian PCM16 bytes. */
export type Samples = Float32Array | Int16Array | Uint8Array;
export interface PcmInput {
  samples: Samples;
  sampleRate: number;
  channels?: number;
}
export type AudioInput = string | Uint8Array | ArrayBuffer | Blob | PcmInput;

export interface RequestOptions {
  language?: string;
  options?: Options;
  signal?: AbortSignal;
}

export interface TranscriptionOptions extends RequestOptions {
  timestamps?: boolean;
}

export interface RealtimeOptions extends TranscriptionOptions {
  /** Defaults to mono 24 kHz PCM, like OpenAI Realtime. */
  sampleRate?: number;
  channels?: number;
}

export interface Word {
  word: string;
  /** Seconds relative to the start of the input. */
  start: number;
  end: number;
  confidence: number;
}

export interface Transcript {
  text: string;
  language?: string;
  duration: number;
  words: Word[];
}

export type TranscriptionEvent =
  | { type: "conversation.item.input_audio_transcription.delta"; delta: string }
  | {
      type: "conversation.item.input_audio_transcription.completed";
      transcript: string;
      result: Transcript;
    };

export interface SpeechOptions extends RequestOptions {
  voice?: string;
  speed?: number;
}
export interface SpeechOutput {
  data: Buffer;
  sampleRate: number;
  channels: number;
  format: "pcm" | "wav";
}

export type Command =
  | { op: "backend"; task: "asr" | "tts"; streaming: boolean }
  | { op: "load"; path: string; config: ModelOptions }
  | { op: "transcribe"; file: AudioInput; params: TranscriptionOptions }
  | {
      op: "speech";
      input: string;
      params: SpeechOptions;
      format: SpeechOutput["format"];
    }
  | {
      op: "streamSpeech";
      input: string;
      params: SpeechOptions;
      gate: Int32Array;
    }
  | { op: "start"; params: RealtimeOptions }
  | { op: "append"; samples: Samples }
  | { op: "finish" | "reset" | "close" };
