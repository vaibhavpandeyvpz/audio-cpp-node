import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { existsSync } from "node:fs";

export const release = "v0.9.8-mr3-acemusic";
export const platform = process.platform + "-" + process.arch;
export const cache = join(
  homedir(),
  ".cache",
  "audio-cpp-node",
  release,
  platform,
);
export const filename =
  process.platform === "win32"
    ? "audiocpp.dll"
    : process.platform === "darwin"
      ? "libaudiocpp.dylib"
      : "libaudiocpp.so";

export function libraryPath(
  path = process.env.AUDIOCPP_LIBRARY,
  backend = "best",
) {
  const cuda = join(cache, "cuda", "libs", filename);
  const base = join(cache, "default", "libs", filename);
  const useCuda =
    backend === "cuda" ||
    (existsSync(cuda) && (backend === "best" || !existsSync(base)));
  const file = path ? resolve(path) : useCuda ? cuda : base;
  if (!existsSync(file))
    throw new Error(
      "Missing audio.cpp library at " +
        file +
        ". Run npx audio-cpp-node setup" +
        (backend === "cuda" ? " cuda" : "") +
        " or set AUDIOCPP_LIBRARY.",
    );
  return file;
}
