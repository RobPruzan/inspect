import { bytes, percent, type Key } from "./model";

export const COPY = {
  // fixme: placeholder copy
  title: "Inspect",
  // fixme: placeholder copy
  usage: "Usage: inspect\n\nShows what is using this Mac's CPU, memory and GPU.\n\nOptions:\n  --tab <name>   Start on cpu, memory or gpu\n  --tree         Start in the process tree\n  -h, --help     Show this help\n  -v, --version  Show the version\n",
  // fixme: placeholder copy
  unknown: (arg: string) => `inspect: unknown option ${arg}\n`,
  // fixme: placeholder copy
  badValue: (option: string) => `inspect: ${option} needs a valid value\n`,
  // fixme: placeholder copy
  needsTerminal: "inspect: run this in a terminal\n",
  // fixme: placeholder copy
  loading: "Reading this Mac…",
  // fixme: placeholder copy
  failed: (why: string) => `Couldn't read this Mac: ${why}`,
  // fixme: placeholder copy
  label: { cpu: "CPU", mem: "Memory", gpu: "GPU" } as Record<Key, string>,
  // fixme: placeholder copy
  cores: (used: number, all: number) => `${used.toFixed(1)}/${all} cores`,
  // fixme: placeholder copy
  pressure: { 2: "Under pressure", 4: "Critically low" } as Record<number, string>,
  // fixme: placeholder copy
  swapped: (n: number) => `${bytes(n)} swapped`,
  // fixme: placeholder copy
  ofTotal: (n: number) => `of ${bytes(n)}`,
  // fixme: placeholder copy
  gpuMemory: (n: number) => `${bytes(n)} memory`,
  // fixme: placeholder copy
  holding: (n: number) => ` is holding ${bytes(n)}. `,
  // fixme: placeholder copy
  over: (want: number, has: number) => `Together your apps want ${bytes(want)}, but this Mac has ${bytes(has)}.`,
  // fixme: placeholder copy
  fits: (has: number) => `Your apps fit in this Mac's ${bytes(has)}.`,
  // fixme: placeholder copy
  quiet: (label: string) => `Nothing is using much ${label} right now.`,
  // fixme: placeholder copy
  most: (key: Key, n: number) => ` is using the most ${key === "cpu" ? "CPU" : "GPU"}: ${percent(n)} of the whole ${key === "cpu" ? "machine" : "GPU"}.`,
  // fixme: placeholder copy
  smaller: (n: number) => `${n} smaller`,
  // fixme: placeholder copy
  unattributed: { cpu: "kernel + short-lived", mem: "system", gpu: "system" } as Record<Key, string>,
  // fixme: placeholder copy
  installed: (n: number) => `${bytes(n)} installed`,
  // fixme: placeholder copy
  views: { apps: "Apps", tree: "Process tree" },
  // fixme: placeholder copy
  heading: { apps: "App", tree: "Process, with everything it started" },
  // fixme: placeholder copy
  processes: (n: number) => (n > 1 ? `${n} processes` : ""),
  // fixme: placeholder copy
  startedBy: (pid: number, parent?: string) => (parent ? `${pid}, started by ${parent}` : `${pid}`),
  // fixme: placeholder copy
  started: (pid: number, n: number) => (n ? `${pid}, started ${n}` : `${pid}`),
  // fixme: placeholder copy
  remote: (what: string) => `ssh: ${what}`,
  // fixme: placeholder copy
  remoteIdle: "ssh: idle",
  // fixme: placeholder copy
  itself: "itself",
  // fixme: placeholder copy
  more: (n: number) => `${n} more`,
  // fixme: placeholder copy
  showMore: (n: number) => `Show ${n} more`,
  // fixme: placeholder copy
  showFewer: "Show fewer",
};
