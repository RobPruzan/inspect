// Reads CPU, memory and GPU use for the machine and every process. Needs no root.
import { dlopen, ptr, FFIType as T } from "bun:ffi";
import { execFile } from "node:child_process";
import os from "node:os";

const INTERVAL_MS = 1500;
const FIRST_MS = 500;

const lib = dlopen("/usr/lib/libSystem.B.dylib", {
  proc_listallpids: { args: [T.ptr, T.i32], returns: T.i32 },
  proc_pid_rusage: { args: [T.i32, T.i32, T.ptr], returns: T.i32 },
  responsibility_get_pid_responsible_for_pid: { args: [T.i32], returns: T.i32 },
  mach_timebase_info: { args: [T.ptr], returns: T.i32 },
}).symbols;

const timebase = new Uint32Array(2);
lib.mach_timebase_info(ptr(timebase));
const ticksToMs = timebase[0] / timebase[1] / 1e6;

const run = (cmd: string, args: string[]) =>
  new Promise<string>((resolve) =>
    // ps exits 1 when any requested pid is already gone, but its output is still good
    execFile(cmd, args, { maxBuffer: 64 << 20 }, (_e, out) => resolve(out ?? "")),
  );

// The group of every process that carries an SSH connection
export const SSH = "sshd";

type Info = { ppid: number; path: string; exe: string; label: string; group: string };
type Usage = { cpuMs: number; mem: number };
const infos = new Map<number, Info>();

const RUNTIMES = /^(node|bun|deno|python[\d.]*|ruby|java)$/i;
const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/;
const SCRIPT_SHELL = /^(zsh|bash|sh|fish)$/;
// macOS renames these as a connection goes along: "sshd-session: rob [postauth]", "sshd-session: rob@ttys003"
const SSH_SESSION = /^sshd(?:-session|-auth|:)/;
const SHELLS = /^-?(zsh|bash|sh|fish|login)$/;

function scriptName(args: string) {
  const rest = args.split(/\s+/).slice(1);
  const at = rest.findIndex((a) => a && !a.startsWith("-"));
  const script = rest[at];
  // After -c or -e comes code, not a file
  if (!script || /^-(\w*c|e|p|-eval|-print)$/.test(rest[at - 1] ?? "")) return "";
  const pkg = script.match(/.*node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1];
  if (pkg && pkg !== ".bin" && pkg !== ".pnpm") return pkg;
  return script.split("/").slice(-2).join("/");
}

async function identify(pids: number[], psOut: string) {
  if (!pids.length) return;
  const fresh = new Set(pids);
  const runtimes: number[] = [];
  for (const line of psOut.split("\n")) {
    const m = line.match(PS_LINE);
    if (!m || !fresh.has(+m[1])) continue;
    const exe = m[5].split("/").pop()!.replace(/^-/, "");
    infos.set(+m[1], { ppid: +m[2], path: m[5], exe, label: SSH_SESSION.test(exe) ? `ssh ${exe.match(/: ([^ ]+)/)?.[1] ?? ""}`.trim() : exe, group: "" });
    if (RUNTIMES.test(exe) || SCRIPT_SHELL.test(exe)) runtimes.push(+m[1]);
  }
  if (runtimes.length) {
    const args = await run("/bin/ps", ["-Axww", "-o", "pid=,args="]);
    for (const line of args.split("\n")) {
      const m = line.match(/^\s*(\d+)\s+(.*)$/);
      const info = m && fresh.has(+m[1]) && infos.get(+m[1]);
      if (info && (RUNTIMES.test(info.exe) || SCRIPT_SHELL.test(info.exe))) info.label = scriptName(m[2]) || info.exe;
    }
  }
  for (const pid of pids) {
    const info = infos.get(pid);
    if (info) info.group = groupOf(pid, info);
  }
}

function groupOf(pid: number, info: Info, depth = 0): string {
  if (SSH_SESSION.test(info.exe)) return SSH;
  const service = info.path.includes(".xpc/");
  const owner = depth === 0 ? lib.responsibility_get_pid_responsible_for_pid(pid) : pid;
  const o = infos.get(owner);
  // macOS remembers which connection started a process, even one left running in the background
  if (depth === 0 && o && SSH_SESSION.test(o.exe)) return `${SSH}:${owner}${service ? ":service" : ""}`;
  // XPC services belong to the app that asked for them, such as a browser's web content
  if (service && depth === 0 && owner !== pid && o && !o.path.includes(".xpc/")) return groupOf(owner, o, 1);
  const bundle = info.path.match(/\/([^/]+)\.app\//)?.[1];
  if (bundle === "Electron" && depth < 8) {
    // A bare Electron is someone's runtime, so credit whoever launched it
    const parent = infos.get(info.ppid);
    if (parent && info.ppid > 1 && !SHELLS.test(parent.exe)) return groupOf(info.ppid, parent, depth + 1);
  }
  if (bundle) return bundle;
  if (/^\/(System|usr\/(libexec|sbin)|sbin|Library\/Apple)\//.test(info.path)) return "macOS";
  return info.exe;
}

const parsePsTime = (s: string) => {
  const [rest, days] = s.includes("-") ? [s.split("-")[1], +s.split("-")[0]] : [s, 0];
  return (days * 86400 + rest.split(":").reduce((a, p) => a * 60 + +p, 0)) * 1000;
};

async function readProcesses() {
  // One full listing. Asking ps for specific pids is ten times slower.
  const psOut = await run("/bin/ps", ["-Axww", "-o", "pid=,ppid=,time=,rss=,comm="]);
  const buf = new Int32Array(16384);
  const n = lib.proc_listallpids(ptr(buf), buf.byteLength);
  const pids = [...buf.subarray(0, n)].filter((p) => p > 0);
  const usage = new Map<number, Usage>();
  const denied = new Set<number>();
  const r = new BigUint64Array(64);
  const at = performance.now();
  for (const pid of pids) {
    // rusage_info_v4 as u64s: [2] user time, [3] system time, [9] physical footprint
    if (lib.proc_pid_rusage(pid, 4, ptr(r)) === 0)
      usage.set(pid, { cpuMs: Number(r[2] + r[3]) * ticksToMs, mem: Number(r[9]) });
    else denied.add(pid);
  }
  // Other users' processes refuse rusage, but ps is setuid root and can read them
  for (const line of psOut.split("\n")) {
    const m = line.match(PS_LINE);
    const known = m && infos.get(+m[1]);
    if (known) known.ppid = +m[2];
    // A process that became another program needs a new name
    if (known && known.path !== m[5]) infos.delete(+m[1]);
    if (m && denied.has(+m[1])) usage.set(+m[1], { cpuMs: parsePsTime(m[3]), mem: +m[4] * 1024 });
  }
  const alive = new Set(pids);
  for (const pid of infos.keys()) if (!alive.has(pid)) infos.delete(pid);
  await identify(pids.filter((p) => !infos.has(p)), psOut);
  return { at, usage };
}

// Draws each bundle's icon as a small PNG. Bundles that declare no icon are left out,
// because macOS would answer with a generic placeholder.
const ICON_SCRIPT = `
ObjC.import("AppKit");
function run(paths) {
  const out = {};
  for (const path of paths) {
    const bundle = $.NSBundle.bundleWithPath(path);
    if (bundle.isNil()) continue;
    const has = (k) => !bundle.objectForInfoDictionaryKey(k).isNil();
    if (!has("CFBundleIconFile") && !has("CFBundleIconName")) continue;
    const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, 48, 48, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0);
    $.NSGraphicsContext.saveGraphicsState;
    $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep));
    $.NSWorkspace.sharedWorkspace.iconForFile(path).drawInRect($.NSMakeRect(0, 0, 48, 48));
    $.NSGraphicsContext.restoreGraphicsState;
    out[path] = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $()).base64EncodedStringWithOptions(0).js;
  }
  return JSON.stringify(out);
}`;
const iconsAsked = new Set<string>();
async function sendNewIcons(onIcons: (icons: Record<string, string>) => void) {
  const wanted = new Map<string, string>();
  for (const { path, group } of infos.values()) {
    const bundle = path.match(/^(.*?\/([^/]+)\.app)\//);
    if (!bundle || bundle[2] !== group || iconsAsked.has(bundle[1])) continue;
    iconsAsked.add(bundle[1]);
    wanted.set(bundle[1], group);
  }
  if (!wanted.size) return;
  const out = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", ICON_SCRIPT, ...wanted.keys()]);
  if (!out.trim()) return;
  const icons: Record<string, string> = {};
  for (const [path, png] of Object.entries<string>(JSON.parse(out))) icons[wanted.get(path)!] ??= png;
  onIcons(icons);
}

async function readGpu() {
  const out = await run("/usr/sbin/ioreg", ["-r", "-c", "IOAccelerator", "-l", "-w", "0"]);
  const at = performance.now();
  const num = (key: string) => +(out.match(new RegExp(`"${key}"=(\\d+)`))?.[1] ?? 0);
  const byPid = new Map<number, number>();
  // AppUsage and the pid that owns it sit in the same node, in either order
  for (const node of out.split("+-o ")) {
    const pid = +(node.match(/"IOUserClientCreator" = "pid (\d+)/)?.[1] ?? 0);
    if (!pid) continue;
    let gpuNs = 0;
    for (const m of node.matchAll(/"accumulatedGPUTime"=(\d+)/g)) gpuNs += +m[1];
    byPid.set(pid, (byPid.get(pid) ?? 0) + gpuNs / 1e6);
  }
  return {
    at,
    byPid,
    util: num("Device Utilization %"),
    mem: num("In use system memory"),
    cores: +(out.match(/"gpu-core-count" = (\d+)/)?.[1] ?? 0),
  };
}

async function readMemory() {
  const [vm, ctl] = await Promise.all([
    run("/usr/bin/vm_stat", []),
    run("/usr/sbin/sysctl", ["-n", "vm.swapusage", "kern.memorystatus_vm_pressure_level"]),
  ]);
  const page = +(vm.match(/page size of (\d+)/)?.[1] ?? 16384);
  const pages = (k: string) => +(vm.match(new RegExp(`${k}:\\s+(\\d+)`))?.[1] ?? 0) * page;
  const wired = pages("Pages wired down");
  const compressed = pages("Pages occupied by compressor");
  return {
    total: os.totalmem(),
    // The same sum Activity Monitor shows as Memory Used
    used: pages("Anonymous pages") - pages("Pages purgeable") + wired + compressed,
    wired,
    compressed,
    swap: +(ctl.match(/used = ([\d.]+)M/)?.[1] ?? 0) * 1048576,
    pressure: +(ctl.trim().split("\n").pop() ?? 1),
  };
}

const readCores = () =>
  os.cpus().map(({ times: t }) => ({ busy: t.user + t.sys + t.nice, all: t.user + t.sys + t.nice + t.idle }));

async function snapshot() {
  const cores = readCores();
  const [procs, gpu, mem] = await Promise.all([readProcesses(), readGpu(), readMemory()]);
  return { procs, gpu, mem, cores };
}
type Snapshot = Awaited<ReturnType<typeof snapshot>>;

// pid, parent pid, name, app, CPU %, memory bytes, GPU %. A tuple because there can be thousands.
export type Proc = [number, number, string, string, number, number, number];
const round = (n: number) => Math.round(n * 1000) / 1000;
export type Reading = ReturnType<typeof diff>;
function diff(a: Snapshot, b: Snapshot) {
  const cpuMs = b.procs.at - a.procs.at;
  const gpuMs = b.gpu.at - a.gpu.at;
  const ncpu = b.cores.length;
  const procs: Proc[] = [];
  for (const [pid, u] of b.procs.usage) {
    const info = infos.get(pid);
    if (!info) continue;
    const was = a.procs.usage.get(pid);
    const gpuWas = a.gpu.byPid.get(pid);
    const gpuNow = b.gpu.byPid.get(pid);
    const cpu = was ? (Math.max(0, u.cpuMs - was.cpuMs) / cpuMs / ncpu) * 100 : 0;
    const gpu = gpuWas != null && gpuNow != null ? (Math.max(0, gpuNow - gpuWas) / gpuMs) * 100 : 0;
    procs.push([pid, info.ppid, info.label, info.group, round(cpu), u.mem, round(gpu)]);
  }
  const cores = b.cores.map((c, i) => {
    const all = c.all - a.cores[i].all;
    return all > 0 ? ((c.busy - a.cores[i].busy) / all) * 100 : 0;
  });
  return {
    host: os.hostname().replace(/\.local$/, ""),
    chip: os.cpus()[0].model,
    cpu: { used: cores.reduce((x, y) => x + y, 0) / ncpu, cores, load: os.loadavg()[0] },
    mem: b.mem,
    gpu: { used: b.gpu.util, mem: b.gpu.mem, cores: b.gpu.cores },
    procs,
  };
}

// Calls back every INTERVAL_MS until stopped. Icons arrive as base64 PNGs, keyed by app name.
export function watch(on: { reading(r: Reading): void; icons(i: Record<string, string>): void; error(e: unknown): void }) {
  let stopped = false;
  void (async () => {
    let last: Snapshot | null = null;
    while (!stopped) {
      try {
        const next = await snapshot();
        if (stopped) return;
        if (last) on.reading(diff(last, next));
        void sendNewIcons(on.icons).catch(() => {});
        await Bun.sleep(last ? INTERVAL_MS : FIRST_MS);
        last = next;
      } catch (e) {
        on.error(e);
        await Bun.sleep(INTERVAL_MS);
      }
    }
  })();
  return () => { stopped = true; };
}
