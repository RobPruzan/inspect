// Pixel runs this helper as its own process, so it has to be a real file outside the executable.
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { version } from "../package.json";
// @ts-expect-error scripts/build.ts points this at the helper in pixel's native package
import helper from "pixel-scroll-helper" with { type: "file" };

const dir = join(homedir(), "Library", "Caches", "inspect", version);
const file = join(dir, "native-scroll-helper");
if (!existsSync(file)) {
  mkdirSync(dir, { recursive: true });
  const part = `${file}.${process.pid}`;
  writeFileSync(part, new Uint8Array(await Bun.file(helper as string).arrayBuffer()));
  chmodSync(part, 0o755);
  renameSync(part, file);
}
process.env.NATIVE_SCROLL_HELPER ??= file;
