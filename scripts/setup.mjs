#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, access } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { join } from "node:path";
import { cache, release, platform, filename } from "../dist/runtime.js";

const packages = {
  "win32-x64": [
    "windows-x64-cpu-portable",
    "a5a15955aa405cce0254f21864944d04c1e3acadb9271602401945e46ea51648",
  ],
  "linux-x64": [
    "ubuntu-x64-cpu-portable",
    "73004a9ebe65e2371865e5019533a2a1f0da93edd974ebc3c2b7a43a00e6440f",
  ],
  "darwin-arm64": [
    "macos-arm64-metal",
    "6ee1c4e70afbff6c29c0316959722b6a04fcd4ce4b7765e6833c104b8f5d8790",
  ],
  "win32-x64-cuda": [
    "windows-x64-cuda13.3",
    "f7a593c8aa47cd5d8d3953f6c4fbbb15bdf83f870f635baba2e88a4d72d150d3",
    "995d2dc2525d7672cb3b763efa6448939a5a0ad9bd23b8ddf977f03a0a993472",
  ],
  "linux-x64-cuda": [
    "ubuntu-x64-cuda13.3",
    "c0f15df87b352f6552de0ed153c76ee91fb92f3e1a18c58ba9755d904e4dd79d",
    "873a626d95523b5fad0c88365e73fb7cbda35080ce3ab10ddae3f6c9f01bcfe2",
  ],
};

async function download(url, path, expected) {
  console.log("Downloading", url);
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30 * 60 * 1000),
  });
  if (!response.ok) throw new Error("HTTP " + response.status + " for " + url);

  // Hash each chunk before passing it to the temporary archive on disk.
  const hash = createHash("sha256");
  await pipeline(
    response.body,
    async function* (chunks) {
      for await (const chunk of chunks) {
        hash.update(chunk);
        yield chunk;
      }
    },
    createWriteStream(path, { flags: "wx" }),
  );
  if (hash.digest("hex") !== expected)
    throw new Error("Checksum mismatch for " + url);
}

async function setup() {
  const [command, variant, ...extra] = process.argv.slice(2);
  if (command !== "setup" || (variant && variant !== "cuda") || extra.length)
    throw new Error("Usage: audio-cpp-node setup [cuda]");
  if (process.platform === "linux") {
    const version = process.report.getReport().header.glibcVersionRuntime;
    const [major, minor] = (version ?? "0.0").split(".").map(Number);
    if (major < 2 || (major === 2 && minor < 38))
      throw new Error(
        "Upstream Linux packages require glibc 2.38+. Use AUDIOCPP_LIBRARY for a compatible local build.",
      );
  }
  const key = platform + (variant ? "-cuda" : "");
  if (!packages[key]) throw new Error("No audio.cpp distribution for " + key);
  const [target, library, runtime] = packages[key];
  const dir = join(cache, variant ?? "default");
  const file = join(dir, "libs", filename);
  if (existsSync(file)) return file;
  await mkdir(cache, { recursive: true });
  const temp = await mkdtemp(join(cache, "setup-"));
  try {
    const staging = join(temp, "package");
    await mkdir(staging);
    async function extract(kind, hash, where) {
      const archive =
        "audio-" +
        release +
        "-" +
        kind +
        "-" +
        target +
        (platform.startsWith("win32") ? ".zip" : ".tar.gz");
      const path = join(temp, archive);
      await download(
        "https://github.com/0xShug0/audio.cpp/releases/download/" +
          release +
          "/" +
          archive,
        path,
        hash,
      );
      // Git Bash can shadow Windows tar with GNU tar, which treats C: as a host.
      const tar =
        process.platform === "win32"
          ? join(process.env.SystemRoot, "System32", "tar.exe")
          : "tar";
      execFileSync(tar, ["-xf", path, "-C", where], { stdio: "inherit" });
    }
    await extract("lib", library, staging);
    if (runtime) await extract("cudart", runtime, join(staging, "libs"));
    await access(join(staging, "libs", filename));
    await rename(staging, dir);
    return file;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
setup().then(
  (file) => console.log("Ready", file),
  (error) => {
    console.error(error);
    process.exitCode = 1;
  },
);
