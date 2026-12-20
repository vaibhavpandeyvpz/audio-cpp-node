import { accessSync } from "node:fs";
const required =
  process.env.AUDIOCPP_RELEASE === "1"
    ? ["win32-x64", "linux-x64", "darwin-arm64", "darwin-x64"]
    : [process.platform + "-" + process.arch];
for (const name of required) accessSync("prebuilds/" + name + ".node");
