import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  decodeAudio,
  mono,
  checkFormat,
  Resampler,
  wav,
} from "../dist/audio.js";
import { loadModel } from "audio.cpp-node";

test("encoded file, Blob, ArrayBuffer and buffer slices", async () => {
  const path = "samples/speech.wav";
  const data = await readFile(path);
  const expected = await decodeAudio(path);
  assert.equal(expected.sampleRate, 16000);
  assert.equal(expected.samples.length, 56080);
  for (const input of [
    data,
    new Blob([data]),
    Uint8Array.from(data).buffer,
    Buffer.concat([Buffer.alloc(9), data]).subarray(9),
  ])
    assert.deepEqual(await decodeAudio(input), expected);
});

test("interleaved PCM16, odd byte offsets and saturation", async () => {
  const samples = new Int16Array([-32768, -32768, 8192, -8192, 16384, 16384]);
  const bytes = Buffer.concat([
    Buffer.alloc(3),
    Buffer.from(samples.buffer),
  ]).subarray(3);
  for (const input of [samples, bytes]) {
    const result = await decodeAudio({
      samples: input,
      sampleRate: 24000,
      channels: 2,
    });
    assert.deepEqual([...result.samples], [-1, 0, 0.5]);
  }
  assert.deepEqual([...mono(Float32Array.of(-3, 0, 3), 1)], [-1, 0, 1]);
});

test("WAV header and PCM16 round trip", async () => {
  const pcm = Buffer.from([0, 128, 0, 0, 0, 64]);
  const out = wav({ data: pcm, format: "pcm", sampleRate: 24000, channels: 1 });
  assert.equal(out.data.readUInt32LE(4), pcm.length + 36);
  assert.equal(out.data.readUInt32LE(28), 48000);
  assert.equal(out.data.readUInt32LE(40), pcm.length);
  assert.deepEqual(out.data.subarray(44), pcm);
  const decoded = (await decodeAudio(out.data)).samples;
  assert.deepEqual([...decoded.slice(0, 2)], [-1, 0]);
  assert.ok(Math.abs(decoded[2] - 0.5) < 1 / 32768);
});

test("invalid PCM, channels, rates and encoded bytes", async () => {
  for (const [rate, channels] of [
    [0, 1],
    [Infinity, 1],
    [16000, 0],
    [16000, 1.5],
    [16000, 65],
  ])
    assert.throws(() => checkFormat(rate, channels));
  for (const samples of [
    Buffer.alloc(3),
    new Int16Array(1),
    Float32Array.of(NaN, 0),
    new Float32Array(),
    [1, 2],
  ])
    await assert.rejects(
      decodeAudio({ samples, channels: 2, sampleRate: 8000 }),
    );
  await assert.rejects(decodeAudio(Buffer.from("not audio")));
});

for (const rate of [8000, 16000, 22050, 24000, 44100, 48000, 96000])
  test("resampling stays continuous at " + rate + " Hz", () => {
    const source = Float32Array.from(
      { length: rate / 5 + 1 },
      (_, i) => 0.6 * Math.sin((2 * Math.PI * 600 * i) / rate),
    );
    const reference = new Resampler(rate).push(source, true);
    const live = new Resampler(rate);
    const actual = [];
    for (let i = 0; i < source.length; i += 137)
      actual.push(...live.push(source.subarray(i, i + 137)));
    actual.push(...live.push(new Float32Array(), true));
    assert.equal(actual.length, Math.round((source.length * 16000) / rate));
    for (let i = 0; i < actual.length; i++) {
      assert.ok(Math.abs(actual[i] - reference[i]) < 1e-5);
      if (i > 24 && i < actual.length - 24)
        assert.ok(
          Math.abs(
            actual[i] - 0.6 * Math.sin((2 * Math.PI * 600 * i) / 16000),
          ) < 0.002,
        );
    }
  });

test("suppresses frequencies above 8 kHz", () => {
  const source = Float32Array.from({ length: 24000 }, (_, i) =>
    Math.sin((2 * Math.PI * 10000 * i) / 24000),
  );
  const samples = new Resampler(24000).push(source, true);
  assert.ok(samples.slice(20, -20).every((v) => Math.abs(v) < 0.01));
});

test("rejects missing libraries and bad configuration without hanging", async () => {
  await assert.rejects(loadModel(""), /model path/);
  await assert.rejects(
    loadModel("missing", { libraryPath: "./missing.dll" }),
    /Missing audio.cpp library/,
  );
  await assert.rejects(loadModel("missing", { threads: 0 }), /threads/);
});
