import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const result = spawnSync(
  process.execPath,
  [
    require.resolve("node-gyp/bin/node-gyp.js"),
    "rebuild",
    "--directory",
    "native",
  ],
  { stdio: "inherit" },
);
if (result.status !== 0) process.exit(result.status ?? 1);
mkdirSync("prebuilds", { recursive: true });
copyFileSync(
  "native/build/Release/audio.node",
  "prebuilds/" + process.platform + "-" + process.arch + ".node",
);
