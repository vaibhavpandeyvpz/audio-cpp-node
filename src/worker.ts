import { parentPort } from "node:worker_threads";
import { Engine } from "./engine.js";
import type { Command, SpeechOutput } from "./types.js";

const port = parentPort!;
let engine: Engine;

function execute(id: number, cmd: Command) {
  switch (cmd.op) {
    case "backend":
      return engine.native.backend(cmd.task, cmd.streaming);
    case "load":
      engine = new Engine(cmd.path, cmd.config);
      return engine.info;
    case "transcribe":
      return engine.transcribe(cmd.file, cmd.params);
    case "start":
      return engine.start(cmd.params);
    case "append":
      return engine.append(cmd.samples);
    case "finish":
      return engine.finish();
    case "reset":
      return engine.reset();
    case "speech":
      return engine.speech(cmd.input, cmd.params, cmd.format);
    case "streamSpeech":
      return engine.streamSpeech(cmd.input, cmd.params, (chunk) => {
        // Synchronous C callbacks cannot await a Promise. Block only this model's
        // worker until the iterator asks for another chunk (0) or cancels (-1).
        if (Atomics.compareExchange(cmd.gate, 0, 0, 1) !== 0) return false;
        port.postMessage({ id, chunk }, [chunk.data.buffer as ArrayBuffer]);
        Atomics.wait(cmd.gate, 0, 1);
        return Atomics.load(cmd.gate, 0) === 0;
      });
    case "close":
      engine?.native.close();
      return;
  }
}

// Decode can yield to the event loop. Keep operations ordered even then.
let queue = Promise.resolve();
port.on("message", ({ id, cmd }: { id: number; cmd: Command }) => {
  queue = queue.then(async () => {
    try {
      const value = await execute(id, cmd);
      const transfer =
        cmd.op === "speech"
          ? [(value as SpeechOutput).data.buffer as ArrayBuffer]
          : [];
      port.postMessage({ id, value }, transfer);
      if (cmd.op === "close") port.close();
    } catch (error) {
      port.postMessage({ id, error });
    }
  });
});
