import "./scroll-helper";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { useSyncExternalStore } from "react";
import { createRoot } from "@zenbu-labs/pixel";
import { checkTerminal, detect, RENDERER_ENV } from "@zenbu-labs/pixel/terminal";
import { version } from "../package.json";
import { COPY } from "./copy";
import { KEYS, Model } from "./model";
import { parsePlace, placeArgs } from "./place";
import { watch } from "./system";
import { App } from "./ui";

const arg = process.argv[2];
if (arg === "-v" || arg === "--version") { console.log(version); process.exit(0); }
if (arg === "-h" || arg === "--help") { process.stdout.write(COPY.usage); process.exit(0); }
const parsed = parsePlace(process.argv.slice(2));
if ("error" in parsed) { process.stderr.write(parsed.error + "\n" + COPY.usage); process.exit(2); }
if (!process.stdin.isTTY || !process.stdout.isTTY) { process.stderr.write(COPY.needsTerminal); process.exit(1); }

// Terminals that can't show graphics get pixel's text renderer
if (!process.env[RENDERER_ENV] && (await checkTerminal(detect())).graphics === "unsupported") process.env[RENDERER_ENV] = "cells";

const model = new Model();
model.restore(parsed.place);
const iconDir = join(homedir(), "Library", "Caches", "inspect", "icons");
const stop = watch({
  reading: (r) => model.accept(r),
  error: (e) => model.fail(e instanceof Error ? e.message : String(e)),
  icons(pngs) {
    mkdirSync(iconDir, { recursive: true });
    const files: Record<string, string> = {};
    for (const [name, png] of Object.entries(pngs)) {
      files[name] = join(iconDir, `${Bun.hash(png).toString(36)}.png`);
      writeFileSync(files[name], Buffer.from(png, "base64"));
    }
    model.addIcons(files);
  },
});

const resized = new Set<() => void>();
const root = createRoot({
  name: "inspect",
  devtools: false,
  // Lets the terminal start Inspect again where it was left, with the arguments given to setResume
  launcher: { pid: process.pid, command: [process.execPath], cwd: process.cwd() },
  onResize: () => resized.forEach((f) => f()),
  onExit: (code) => { stop(); process.exit(code); },
  onKey(e) {
    if (e.kind === "release") return;
    if (e.key === "q" || (e.mods.ctrl && e.key === "c")) root.stop();
    else if (e.key === "1" || e.key === "2" || e.key === "3") model.pick(KEYS[+e.key - 1]!);
    else if (e.key === "tab") model.show(model.view === "apps" ? "tree" : "apps");
    else if (e.key === "down" || e.key === "j") model.move(1);
    else if (e.key === "up" || e.key === "k") model.move(-1);
    else if (e.key === "pagedown") model.move(10);
    else if (e.key === "pageup") model.move(-10);
    else if (e.key === "enter" || e.key === " " || e.key === "space") model.act();
    else if (e.key === "right" || e.key === "l") model.act(true);
    else if (e.key === "left" || e.key === "h") model.act(false);
    else if (e.key === "escape" || e.key === "backspace") model.back();
    else return;
    return true;
  },
});
root.setTitle(COPY.title);

let reported = "";
const reportPlace = () => {
  const args = placeArgs(model.place);
  if (args.join("\0") === reported) return;
  reported = args.join("\0");
  root.setResume(args);
};
if (root.resumeSupported) { reportPlace(); model.subscribe(reportPlace); }

const onResize = (f: () => void) => { resized.add(f); return () => { resized.delete(f); }; };
function Screen() {
  // One string, so the snapshot only changes when the size does
  const [width, height, basePx] = useSyncExternalStore(onResize, () => [root.info.width, root.info.height, root.info.basePx].join()).split(",").map(Number) as [number, number, number];
  return <App model={model} size={{ width, height, basePx }} />;
}
root.render(<Screen />);
