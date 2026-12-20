import { Worker } from "node:worker_threads";
import type { Command, SpeechOutput } from "./types.js";

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onChunk?: (chunk: SpeechOutput) => void;
}

export class Client {
  private worker = new Worker(new URL("./worker.js", import.meta.url), {
    execArgv: [],
  });
  private pending = new Map<number, Pending>();
  private nextId = 0;
  private closing?: Promise<void>;
  private failure?: Error;
  private gate?: Int32Array;

  constructor() {
    this.worker.on("message", ({ id, value, error, chunk }) => {
      const pending = this.pending.get(id);
      if (!pending) return;
      if (chunk) {
        pending.onChunk?.(chunk);
        return;
      }
      this.pending.delete(id);
      if (!this.pending.size) this.worker.unref();
      if (error) pending.reject(error);
      else pending.resolve(value);
    });
    this.worker.on("error", (error) => this.fail(error));
    this.worker.on("exit", (code) =>
      this.fail(new Error("audio.cpp worker exited (" + code + ")")),
    );
  }

  private fail(error: Error) {
    this.failure ??= error;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  call<T>(cmd: Command, onChunk?: (chunk: SpeechOutput) => void): Promise<T> {
    if (this.closing) return Promise.reject(new Error("Model is closed"));
    if (this.failure) return Promise.reject(this.failure);
    if (this.gate && cmd.op !== "close" && cmd.op !== "streamSpeech")
      return Promise.reject(new Error("A speech stream is active"));
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      this.worker.postMessage({ id, cmd });
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        onChunk,
      });
      this.worker.ref();
    });
  }

  close() {
    if (this.gate) wake(this.gate, -1);
    return (this.closing ??= this.call<void>({ op: "close" }));
  }

  async *stream(
    cmd: Omit<Extract<Command, { op: "streamSpeech" }>, "gate">,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    if (this.gate) throw new Error("A speech stream is active");
    const gate = (this.gate = new Int32Array(new SharedArrayBuffer(4)));
    const stop = () => wake(gate, -1);
    signal?.addEventListener("abort", stop, { once: true });
    let next = Promise.withResolvers<SpeechOutput | undefined>();
    let failure: unknown;
    const done = this.call<void>({ ...cmd, gate }, (chunk) =>
      next.resolve(chunk),
    ).then(
      () => next.resolve(undefined),
      (error) => {
        failure = error;
        next.resolve(undefined);
      },
    );
    try {
      while (true) {
        const chunk = await next.promise;
        signal?.throwIfAborted();
        if (failure) throw failure;
        if (!chunk || Atomics.load(gate, 0) < 0) break;
        next = Promise.withResolvers<SpeechOutput | undefined>();
        yield asBuffer(chunk);
        wake(gate, 0);
      }
    } finally {
      stop();
      signal?.removeEventListener("abort", stop);
      await done;
      this.gate = undefined;
    }
  }
}

function wake(gate: Int32Array, value: number) {
  if (value === -1) Atomics.store(gate, 0, -1);
  else Atomics.compareExchange(gate, 0, 1, 0);
  Atomics.notify(gate, 0);
}

export function asBuffer(chunk: SpeechOutput) {
  const { data } = chunk;
  return {
    ...chunk,
    data: Buffer.from(data.buffer, data.byteOffset, data.byteLength),
  };
}
