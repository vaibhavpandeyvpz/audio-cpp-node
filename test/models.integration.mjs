import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadModel } from "audio.cpp-node";

const backend = process.env.AUDIOCPP_TEST_BACKEND ?? "cpu";
const models = {
  nemotron: "nemotron-3.5-asr-streaming-0.6b-q8_0.gguf",
  nano: "cohere-transcribe-2.0-nano-q8_0.gguf",
  cohere: "cohere-transcribe-2.0-q8_0.gguf",
  pocket: "pocket-tts-english-q8_0.gguf",
  kokoro: "kokoro-82m-q8_0.gguf",
};
const ids = process.env.AUDIOCPP_TEST_MODELS?.split(",") ?? Object.keys(models);
const file = "samples/speech.wav";
const wav = await readFile(file);
const pcm = wav.subarray(wav.indexOf("data") + 8);

function checkAudio(chunk, format = "pcm") {
  assert.equal(chunk.format, format);
  assert.ok(Buffer.isBuffer(chunk.data));
  assert.equal(chunk.channels, 1);
  assert.equal(chunk.sampleRate, 24000);
  assert.ok(chunk.data.length > 0 && chunk.data.length % 2 === 0);
}
function checkText(value) {
  assert.match(value.text, /concord.*returned.*place.*tents/i);
  assert.ok(Math.abs(value.duration - pcm.length / 32000) < 0.001);
  assert.ok(value.words.length >= 6);
  for (const word of value.words) {
    assert.ok(
      word.start >= 0 && word.end >= word.start && word.end <= value.duration,
    );
  }
}

for (const id of ids)
  test(id + " on " + backend, { timeout: 300000 }, async (t) => {
    assert.ok(Object.hasOwn(models, id), "Unknown test model " + id);
    const model = await loadModel("models/" + models[id], { backend });
    t.after(() => model.close());
    const task = model.info.speech ? "tts" : "asr";
    const device = await model.backend(task);
    t.diagnostic(JSON.stringify(device));
    if (backend !== "best") assert.equal(device.backend, backend);
    if (task === "asr") {
      assert.equal(
        model.info.family,
        id === "nemotron" ? "nemotron_asr" : "cohere_asr2",
      );
      assert.ok(model.info.realtime);
      const params = {
        language: id === "nemotron" ? "en-US" : "en",
        timestamps: true,
      };
      await t.test("file and encoded buffer use the same session", async () => {
        const [a, b] = await Promise.all([
          model.transcribe(file, params),
          model.transcribe(wav, params),
        ]);
        checkText(a);
        checkText(b);
        assert.equal(a.text, b.text);
        await assert.rejects(model.speech("Wrong model"), /does not support/);
      });
      if (id === "nemotron")
        await t.test("24 kHz PCM and multiple turns", async () => {
          const data = new Int16Array((pcm.length * 3) / 4);
          for (let i = 0; i < data.length; i++)
            data[i] = pcm.readInt16LE(2 * Math.floor((i * 2) / 3));
          for (let j = 0; j < 2; j++) {
            const turn = await model.realtime(params);
            for (let i = 0; i < data.length; i += 1001)
              await turn.append(data.subarray(i, i + 1001));
            checkText(await turn.commit());
          }
        });
      await t.test("clear, empty commit, abort and reuse", async () => {
        const turn = await model.realtime({ sampleRate: 16000 });
        await assert.rejects(model.realtime(), /active/);
        await turn.append(pcm.subarray(0, 3200));
        await turn.clear();
        await assert.rejects(turn.commit(), /ended/);
        const empty = await model.realtime();
        await assert.rejects(empty.commit(), /empty/);
        const controller = new AbortController();
        const aborted = await model.realtime({ signal: controller.signal });
        controller.abort();
        await aborted.clear();
        await assert.rejects(aborted.append(pcm), { name: "AbortError" });
      });
      await t.test(
        "native partial text before end of input and flushed transcript",
        async () => {
          let exhausted = false;
          async function* microphone() {
            for (let i = 0; i < pcm.length; i += 8000)
              yield pcm.subarray(i, i + 8000);
            exhausted = true;
          }
          const realtime = {
            ...params,
            sampleRate: 16000,
            options: id === "nemotron" ? {} : { audio_chunk_duration_sec: 2 },
          };
          let delta = "",
            completed = 0;
          for await (const event of model.transcribeStream(
            microphone(),
            realtime,
          )) {
            if (event.type.endsWith(".delta")) {
              assert.ok(!exhausted);
              delta += event.delta;
            } else {
              assert.equal(
                event.type,
                "conversation.item.input_audio_transcription.completed",
              );
              assert.ok(exhausted);
              assert.equal(event.transcript, event.result.text);
              checkText(event.result);
              completed++;
            }
          }
          assert.match(delta, /concord/i);
          assert.equal(completed, 1);
          assert.equal(
            (await model.backend("asr", true)).backend,
            device.backend,
          );
        },
      );
    } else {
      const pocket = id === "pocket";
      assert.equal(model.info.family, pocket ? "pocket_tts" : "kokoro_tts");
      assert.ok(model.info.streamingSpeech);
      const input = pocket
        ? "The quick brown fox jumps over the lazy dog."
        : "你好，这是中文语音测试。今天的天气非常好。";
      const params = pocket
        ? { voice: "alba" }
        : {
            voice: "zf_xiaobei",
            language: "zh",
            options: { text_chunk_size: 10 },
          };
      await t.test("WAV and raw PCM produce a non-silent signal", async () => {
        for (const responseFormat of ["wav", "pcm"]) {
          const out = await model.speech(input, { ...params, responseFormat });
          checkAudio(out, responseFormat);
          if (responseFormat === "wav") {
            assert.equal(out.data.toString("ascii", 0, 4), "RIFF");
            assert.equal(out.data.readUInt32LE(40), out.data.length - 44);
          }
          assert.ok(out.data.length > 12000);
          assert.ok(out.data.subarray(44).some((byte) => byte !== 0));
        }
        await assert.rejects(model.speech("", params), /non-empty/);
        await assert.rejects(model.speech(input, { speed: 8 }), /Speed/);
      });
      await t.test("early return releases the native generator", async () => {
        for await (const part of model.speechStream(input, params)) {
          checkAudio(part);
          await assert.rejects(model.speech(input, params), /active/);
          break;
        }
      });
      if (pocket)
        await t.test("abort after first frame", async () => {
          const controller = new AbortController();
          const stream = model.speechStream(input, {
            ...params,
            signal: controller.signal,
          });
          checkAudio((await stream.next()).value);
          controller.abort();
          await assert.rejects(stream.next(), { name: "AbortError" });
        });
      await t.test("stream again, no duplicate merged output", async () => {
        const parts = [];
        for await (const part of model.speechStream(input, params)) {
          checkAudio(part);
          parts.push(part.data);
        }
        assert.ok(parts.length > 1);
        const all = Buffer.concat(parts);
        assert.ok(all.length > 12000 && all.some((n) => n !== 0));
        assert.ok(
          !all
            .subarray(0, all.length - parts.at(-1).length)
            .equals(parts.at(-1)),
        );
        assert.equal(
          (await model.backend("tts", true)).backend,
          device.backend,
        );
      });
      if (!pocket && process.env.AUDIOCPP_ESPEAK_LIBRARY) {
        await t.test("English eSpeak frontend", async () => {
          const out = await model.speech("Hello from the audio team.", {
            voice: "af_heart",
            language: "en-us",
            speed: 1.2,
          });
          checkAudio(out, "wav");
        });
      }
    }
    await model.close();
    await assert.rejects(model.backend(task), /closed/);
  });
