import { readFile } from "node:fs/promises";
import decode from "@audio/decode";
import type { AudioInput, Samples, SpeechOutput } from "./types.js";

export function checkFormat(rate: number, channels: number) {
  if (!Number.isInteger(rate) || rate < 1000 || rate > 384000)
    throw new RangeError("Invalid sample rate");
  if (!Number.isInteger(channels) || channels < 1 || channels > 64)
    throw new RangeError("Invalid channel count");
}

export function mono(samples: Samples, channels: number): Float32Array {
  const floats = samples instanceof Float32Array;
  const bytes = samples instanceof Uint8Array;
  if (!floats && !bytes && !(samples instanceof Int16Array))
    throw new TypeError("Expected Float32Array, Int16Array or PCM16 bytes");
  const view = bytes
    ? new DataView(samples.buffer, samples.byteOffset, samples.byteLength)
    : null;
  const frames = samples.length / (bytes ? 2 : 1) / channels;
  if (!frames || !Number.isInteger(frames))
    throw new RangeError("Expected complete, non-empty PCM frames");
  const output = new Float32Array(frames);
  for (let i = 0, j = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++, j++) {
      sum += view
        ? view.getInt16(j * 2, true) / 32768
        : floats
          ? samples[j]!
          : samples[j]! / 32768;
    }
    if (!Number.isFinite(sum)) throw new RangeError("Non-finite PCM sample");
    output[i] = Math.max(-1, Math.min(1, sum / channels));
  }
  return output;
}

export async function decodeAudio(input: AudioInput) {
  if (typeof input === "object" && input && "samples" in input) {
    const { sampleRate, channels = 1, samples } = input;
    checkFormat(sampleRate, channels);
    return { sampleRate, samples: mono(samples, channels) };
  }
  const bytes = typeof input === "string" ? await readFile(input) : input;
  if (!(
    bytes instanceof Uint8Array ||
    bytes instanceof ArrayBuffer ||
    bytes instanceof Blob
  ))
    throw new TypeError("Expected a file path, encoded audio or PCM input");
  const { channelData, sampleRate } = await decode(bytes);
  checkFormat(sampleRate, channelData.length);
  const samples = new Float32Array(channelData[0]!.length);
  for (const channel of channelData) {
    for (let i = 0; i < samples.length; i++)
      samples[i] = samples[i]! + channel[i]! / channelData.length;
  }
  if (!samples.length || !samples.every(Number.isFinite))
    throw new Error("Invalid or empty audio");
  return { samples, sampleRate };
}

// Nemotron requires contiguous 16 kHz mono. A windowed sinc interpolator keeps
// its phase and filter history across appends, including irregular packet sizes.
export class Resampler {
  private tail: Float32Array = new Float32Array();
  private received = 0;
  private emitted = 0;
  constructor(private rate: number) {}

  push(chunk: Float32Array, final = false): Float32Array {
    if (this.rate === 16000) return chunk;
    const ratio = this.rate / 16000;
    const cutoff = Math.min(1, 1 / ratio);
    const radius = Math.ceil(12 / cutoff);
    const offset = this.received - this.tail.length;
    const data = new Float32Array(this.tail.length + chunk.length);
    data.set(this.tail);
    data.set(chunk, this.tail.length);
    this.received += chunk.length;
    const end = final
      ? Math.round(this.received / ratio)
      : Math.max(0, Math.floor((this.received - radius) / ratio));
    const output = new Float32Array(end - this.emitted);
    for (let i = 0; i < output.length; i++) {
      const x = this.emitted++ * ratio - offset;
      let sum = 0,
        weight = 0;
      for (
        let j = Math.max(0, Math.ceil(x - radius));
        j <= Math.min(data.length - 1, Math.floor(x + radius));
        j++
      ) {
        const d = Math.PI * (j - x);
        const sinc = d === 0 ? 1 : Math.sin(d * cutoff) / (d * cutoff);
        const w = sinc * (1 + Math.cos(d / radius));
        sum += w * data[j]!;
        weight += w;
      }
      output[i] = sum / weight;
    }
    this.tail = data.slice(
      Math.max(0, Math.floor(this.emitted * ratio) - radius - offset),
    );
    return output;
  }
}

export function wav({
  data: pcm,
  sampleRate,
  channels,
}: SpeechOutput): SpeechOutput {
  checkFormat(sampleRate, channels);
  const size = pcm.length;
  const data = Buffer.allocUnsafeSlow(44 + size);
  data.write("RIFF", 0);
  data.writeUInt32LE(36 + size, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(channels, 22);
  data.writeUInt32LE(sampleRate, 24);
  data.writeUInt32LE(sampleRate * channels * 2, 28);
  data.writeUInt16LE(channels * 2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(size, 40);

  data.set(pcm, 44);
  return { data, sampleRate, channels, format: "wav" };
}
