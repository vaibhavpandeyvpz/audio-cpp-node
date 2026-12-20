import { mkdir } from "node:fs/promises";
import { basename } from "node:path";
import { download } from "./download.mjs";

const base =
  "https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/6cfb9fb92f11caa4c99665eff95f9ed44daad818/";
const files = {
  nemotron: [
    "Nemotron-3.5-ASR-Streaming-0.6B-GGUF/nemotron-3.5-asr-streaming-0.6b-q8_0.gguf",
    "c58b62c1bdd6c5d7b14b08126c5bd16c1289fee6e0d6ac0761dbd3aa6d714935",
  ],
  nano: [
    "Cohere-Transcribe-2-GGUF/cohere-transcribe-2.0-nano-q8_0.gguf",
    "c2df7d2113cb12d230e04153ffc3610284f69d5eeb7b7f9735492ce5ef039fbe",
  ],
  cohere: [
    "Cohere-Transcribe-2-GGUF/cohere-transcribe-2.0-q8_0.gguf",
    "a06f3d11426cc7bc380d056bb97f6e66dc6d34a0a0bbbca5b0426612ca5c03c4",
  ],
  kokoro: [
    "Kokoro-82M-GGUF/kokoro-82m-q8_0.gguf",
    "9a4ca6176460cdc8c7845b804c0bbe85a4791ee3ffff568a3fdadbb708c63f47",
  ],
  pocket: [
    "PocketTTS-GGUF/english/pocket-tts-english-q8_0.gguf",
    "3f71cf6a51f93c2f2e554e98970a3f49fb9a98d0c64bed5a815e65be3d2ff588",
  ],
};

await mkdir("models/embeddings", { recursive: true });
for (const id of process.argv.length > 2
  ? process.argv.slice(2)
  : Object.keys(files)) {
  if (!Object.hasOwn(files, id)) throw new Error("Unknown model " + id);
  const [path, hash] = files[id];
  await download(base + path, "models/" + basename(path), hash);
  if (id === "pocket")
    await download(
      base + "PocketTTS-GGUF/english/embeddings/alba.safetensors",
      "models/embeddings/alba.safetensors",
      "69c32db63ca56843d994f81f343f62e0bf2d73f7e4c9bc73e44bb1110b1d8845",
    );
}
