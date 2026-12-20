import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function download(url, path, expected) {
  try {
    if ((await digest(path)) === expected) return;
    throw new Error("Existing file has a different checksum: " + path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  console.log("Downloading", url);
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30 * 60 * 1000),
  });
  if (!response.ok) throw new Error("HTTP " + response.status + " for " + url);
  const temp = path + "." + process.pid + ".part";
  try {
    await pipeline(response.body, createWriteStream(temp, { flags: "wx" }));
    if ((await digest(temp)) !== expected)
      throw new Error("Checksum mismatch for " + url);
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
