import { COPY } from "./copy";
import type { Key, View } from "./model";

// Where the user is in the app. It travels as command line options, so a terminal can bring it back.
export type Place = { tab: Key; view: View; app?: string; process?: { pid: number; name: string } };

const TABS: Record<string, Key> = { cpu: "cpu", memory: "mem", gpu: "gpu" };

export function placeArgs({ tab, view, app, process }: Place): string[] {
  const args = ["--tab", Object.keys(TABS).find((name) => TABS[name] === tab)!];
  if (view === "tree") args.push("--tree");
  if (app !== undefined) args.push("--app", app);
  if (process) args.push("--process", `${process.pid}:${process.name}`);
  return args;
}

export function parsePlace(args: string[]): { place: Place } | { error: string } {
  const place: Place = { tab: "cpu", view: "apps" };
  for (let i = 0; i < args.length; i++) {
    const option = args[i]!;
    if (option === "--tree") { place.view = "tree"; continue; }
    if (option !== "--tab" && option !== "--app" && option !== "--process") return { error: COPY.unknown(option) };
    const value = args[++i];
    if (option === "--app" && value !== undefined) { place.app = value; continue; }
    if (option === "--tab" && value !== undefined && Object.hasOwn(TABS, value)) { place.tab = TABS[value]!; continue; }
    const process = option === "--process" ? value?.match(/^(\d+):(.+)$/) : null;
    if (!process) return { error: COPY.badValue(option) };
    place.process = { pid: +process[1]!, name: process[2]! };
  }
  return { place };
}
