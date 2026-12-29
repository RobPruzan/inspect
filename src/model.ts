import { COPY } from "./copy";
import { SSH, type Reading } from "./system";
import type { Place } from "./place";

export type Key = "cpu" | "mem" | "gpu";
export const KEYS: Key[] = ["cpu", "mem", "gpu"];
export type Usage = Record<Key, number>;
export type View = "apps" | "tree";

const GB = 2 ** 30;
export const bytes = (n: number) => (n >= 10 * GB ? `${(n / GB).toFixed(0)} GB` : n >= GB ? `${(n / GB).toFixed(1)} GB` : `${Math.round(n / 2 ** 20)} MB`);
export const percent = (n: number) => (n >= 10 ? `${Math.round(n)}%` : n >= 0.05 ? `${n.toFixed(1)}%` : "0%");
export const amount = (key: Key, n: number) => (key === "mem" ? bytes(n) : percent(n));

export type Process = Usage & { pid: number; ppid: number; name: string; group: string; kids: Process[]; all: Usage & { count: number } };
// name identifies the app, title is what the screen calls it
export type App = Usage & { name: string; title: string; procs: Process[] };
export type Sample = Reading & { byPid: Map<number, Process>; apps: App[]; sum: Usage; used: Usage; full: Usage };

export type Row = {
  id: string;
  group?: string;
  depth: number;
  sub?: boolean;
  quiet?: boolean;
  pre?: string;
  name: string;
  note?: string;
  icon?: string;
  usage?: Usage;
  /** null when there is nothing inside to open */
  open: boolean | null;
  act?: () => void;
};
export type Segment = { id: string; label: string; value: number; width: number; rest: boolean };

const HISTORY = 60;
const APP_LIMIT = 10;
const MAX_TINTS = 6;
const SHELL = /^(login|zsh|bash|sh|fish|sudo|env)$/;

/** Everything the screen shows and every way to change it. The UI redraws on each change. */
export class Model {
  sample: Sample | null = null;
  error: string | null = null;
  key: Key = "cpu";
  view: View = "apps";
  root = 1;
  hot: string | null = null;
  selected: string | null = null;
  icons = new Map<string, string>();
  history: Record<Key, number[]> = { cpu: [], mem: [], gpu: [] };
  rows: Row[] = [];
  version = 0;

  private openApp: string | null = null;
  private allApps = false;
  private opened = new Set<number>();
  private unfolded = new Set<string | number>();
  private trail: number[] = [];
  private held = false;
  private frozen: Map<string, number> | null = null;
  private tints = new Map<string, number>();
  // What each SSH connection was last seen running, so its name doesn't change with every short command
  private running = new Map<number, { pid: number; name: string }>();
  private returnTo: Place["process"] = undefined;
  private listeners = new Set<() => void>();

  /** Where the user is, in terms that still mean something after a restart */
  get place(): Place {
    const at = this.view === "tree" && this.root !== 1 ? this.sample?.byPid.get(this.root) : undefined;
    // An SSH connection is only known by its process number, which a restart changes
    const app = this.openApp?.startsWith(`${SSH}:`) ? undefined : (this.openApp ?? undefined);
    return { tab: this.key, view: this.view, app, process: at ? { pid: at.pid, name: at.name } : this.returnTo };
  }
  /** Call before the first reading */
  restore(place: Place) {
    this.key = place.tab;
    this.view = place.view;
    this.openApp = place.app ?? null;
    this.returnTo = place.view === "tree" ? place.process : undefined;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private changed(resort = false) {
    this.version++;
    const at = this.rows.findIndex((r) => r.id === this.selected);
    this.frozen = !resort && (this.held || this.selected !== null) ? new Map(this.rows.map((r, i) => [r.id, i])) : null;
    if (this.sample) this.rows = this.view === "apps" ? this.appRows() : this.treeRows();
    // A selected process can end, so hand the selection to the row that took its place
    if (at >= 0 && !this.rows.some((r) => r.id === this.selected)) this.selected = this.rows[Math.min(at, this.rows.length - 1)]?.id ?? null;
    for (const listener of this.listeners) listener();
  }

  accept(reading: Reading) {
    const before = this.sample?.byPid;
    const byPid = new Map<number, Process>();
    const apps = new Map<string, App>();
    for (const [pid, ppid, name, group, cpu, mem, gpu] of reading.procs) {
      if (name === "<defunct>") continue; // already ended, holds nothing
      // Average CPU and GPU over a few readings so the ranking doesn't flicker
      const was = before?.get(pid);
      const p: Process = { pid, ppid, name, group, cpu: was ? (was.cpu + cpu) / 2 : cpu, mem, gpu: was ? (was.gpu + gpu) / 2 : gpu, kids: [], all: { cpu: 0, mem: 0, gpu: 0, count: 0 } };
      byPid.set(pid, p);
    }
    const launchd = byPid.get(1);
    for (const p of byPid.values()) if (p !== launchd) (byPid.get(p.ppid) ?? launchd)?.kids.push(p);
    if (launchd) addUp(launchd);
    const titles = this.splitSessions(byPid);
    for (const p of byPid.values()) {
      let app = apps.get(p.group);
      if (!app) apps.set(p.group, (app = { name: p.group, title: titles.get(p.group) ?? p.group, procs: [], cpu: 0, mem: 0, gpu: 0 }));
      app.procs.push(p);
      for (const k of KEYS) app[k] += p[k];
    }
    const list = [...apps.values()];
    const sum = { cpu: 0, mem: 0, gpu: 0 };
    for (const app of list) for (const k of KEYS) sum[k] += app[k];
    // The driver's own GPU figure is instantaneous and jumps, so use measured GPU time
    const used = { cpu: reading.cpu.used, mem: reading.mem.used, gpu: Math.min(100, sum.gpu) };
    const full = { cpu: 100, mem: reading.mem.total, gpu: 100 };
    this.sample = { ...reading, byPid, apps: list, sum, used, full };
    for (const k of KEYS) this.history[k] = [...this.history[k], used[k] / full[k]].slice(-HISTORY);
    this.assignTints();
    this.error = null;
    const back = this.returnTo;
    this.returnTo = undefined;
    // Process numbers get reused, so only go back when it is still the same program
    if (back && byPid.get(back.pid)?.name === back.name) this.focus(back.pid);
    else this.changed();
  }

  fail(why: string) { this.error = why; this.changed(); }
  addIcons(icons: Record<string, string>) { for (const [name, file] of Object.entries(icons)) this.icons.set(name, file); this.changed(); }
  pick(key: Key) { this.key = key; this.changed(true); }
  show(view: View) { this.view = view; this.root = 1; this.trail = []; this.selected = null; this.changed(true); }
  highlight(group: string | null) { if (this.hot === group) return; this.hot = group; this.changed(); }
  /** Rows keep their place while the pointer is on the list or a row is selected, so they can be read and clicked */
  hold(on: boolean) { this.held = on; if (!on) this.hot = null; this.changed(); }

  openSegment(app: string) { this.view = "apps"; this.openApp = this.openApp === app ? null : app; this.changed(); }
  lookAt(pid: number) { this.root = pid; this.selected = null; this.changed(true); }
  focus(pid: number) {
    this.view = "tree";
    // Open the way down to it, so stepping up the trail keeps it in sight
    for (const p of this.chain(pid)) this.opened.add(p.pid);
    const byKeys = this.selected !== null;
    this.lookAt(pid);
    if (byKeys) this.move(1);
  }
  /** Escape: one step up the trail, then back to the list of apps, then drop the selection */
  back() {
    if (this.view === "tree" && this.root !== 1) this.lookAt(this.trail.at(-1) ?? 1);
    else if (this.view === "tree") this.show("apps");
    else { this.selected = null; this.changed(); }
  }
  move(by: number) {
    if (!this.rows.length) return;
    const at = this.rows.findIndex((r) => r.id === this.selected);
    const next = at < 0 ? (by > 0 ? 0 : this.rows.length - 1) : Math.max(0, Math.min(this.rows.length - 1, at + by));
    this.selected = this.rows[next]!.id;
    this.changed();
  }
  act(want?: boolean) {
    const row = this.rows.find((r) => r.id === this.selected);
    if (row && (want === undefined || row.open === !want)) row.act?.();
  }

  tint(group?: string) { return group === undefined ? undefined : this.tints.get(group); }
  chain(pid: number) {
    const up: Process[] = [];
    for (let p = this.sample?.byPid.get(pid); p && !up.includes(p); p = this.sample!.byPid.get(p.ppid)) up.unshift(p);
    return up;
  }
  top() { return [...this.sample!.apps].sort((a, b) => b[this.key] - a[this.key])[0]!; }

  // Each SSH connection becomes its own app, together with everything it started
  private splitSessions(byPid: Map<number, Process>) {
    const titles = new Map<string, string>();
    const members = new Map<string, Process[]>();
    const own = new Map<Process, string>();
    const claim = (p: Process, group: string) => { own.set(p, group); for (const kid of p.kids) claim(kid, group); };
    for (const p of byPid.values())
      if (p.group === SSH && byPid.get(p.ppid)?.group !== SSH) { members.set(`${SSH}:${p.pid}`, []); claim(p, `${SSH}:${p.pid}`); }
    for (const p of byPid.values()) {
      const [kind, owner, service] = p.group.split(":");
      if (kind !== SSH || !owner) continue;
      // What macOS ties to a connection can sit outside its process tree
      const session = own.get(p) ?? own.get(byPid.get(+owner)!);
      if (!session) p.group = p.name;
      else { own.set(p, session); if (!service && !own.has(byPid.get(p.ppid)!)) members.get(session)!.push(p); }
    }
    for (const [group, detached] of members) {
      const pid = +group.slice(SSH.length + 1), session = byPid.get(pid)!;
      const last = this.running.get(pid);
      let name = last && byPid.get(last.pid)?.name === last.name ? last.name : null;
      if (name === null || SHELL.test(name)) {
        const now = [whatRuns(session), ...detached.sort((a, b) => b.all.mem - a.all.mem).map(whatRuns)];
        const found = now.find((p) => !isWrapper(p)) ?? now.find((p) => SHELL.test(p.name));
        if (found) this.running.set(pid, { pid: found.pid, name: found.name });
        else this.running.delete(pid);
        name = found?.name ?? null;
      }
      titles.set(group, name === null ? COPY.remoteIdle : COPY.remote(name));
    }
    for (const [p, group] of own) p.group = group;
    for (const pid of this.running.keys()) if (!byPid.has(pid)) this.running.delete(pid);
    return titles;
  }

  // An app keeps its color for good. The biggest users of each resource get one first, the rest stay gray.
  private assignTints() {
    const s = this.sample!;
    const big = { cpu: 3, gpu: 3, mem: s.sum.mem * 0.05 };
    const lists = KEYS.map((k) => s.apps.filter((a) => a[k] > big[k]).sort((a, b) => b[k] - a[k]));
    for (let i = 0; i < MAX_TINTS; i++)
      for (const list of lists) {
        const app = list[i];
        if (app && this.tints.size < MAX_TINTS && !this.tints.has(app.name)) this.tints.set(app.name, this.tints.size);
      }
  }

  // Biggest first, except that rows already on screen keep their order while held
  private order<T>(list: T[], value: (item: T) => number, id: (item: T) => string) {
    list.sort((a, b) => value(b) - value(a));
    const frozen = this.frozen;
    return frozen ? list.sort((a, b) => (frozen.get(id(a)) ?? 1e9) - (frozen.get(id(b)) ?? 1e9)) : list;
  }

  private appRows() {
    const { key } = this, s = this.sample!, out: Row[] = [];
    const list = this.order([...s.apps], (a) => a[key], (a) => a.name);
    for (const app of list.filter((a, i) => this.allApps || i < APP_LIMIT || a.name === this.openApp)) {
      const open = this.openApp === app.name;
      out.push({ id: app.name, group: app.name, depth: 0, name: app.title, note: COPY.processes(app.procs.length), icon: this.icons.get(app.name), usage: app, open,
        act: () => { this.openApp = open ? null : app.name; this.changed(); } });
      if (!open) continue;
      const procs = this.order([...app.procs], (p) => p[key], (p) => `p${p.pid}`);
      const max = this.unfolded.has(app.name) ? Infinity : 6;
      for (const p of procs.slice(0, max))
        out.push({ id: `p${p.pid}`, group: app.name, depth: 1, sub: true, name: p.name, note: COPY.startedBy(p.pid, p.ppid > 1 ? s.byPid.get(p.ppid)?.name : undefined), usage: p, open: false, act: () => this.focus(p.pid) });
      if (procs.length > max) out.push(this.unfold(app.name, 1, procs.length - max, app.name));
    }
    if (list.length > APP_LIMIT)
      out.push({ id: "\0more", depth: 0, quiet: true, name: this.allApps ? COPY.showFewer : COPY.showMore(list.length - APP_LIMIT), open: null, act: () => { this.allApps = !this.allApps; this.changed(); } });
    return out;
  }

  private unfold(id: string | number, depth: number, hidden: number, group?: string): Row {
    return { id: `m${id}`, group, depth, sub: depth > 0, quiet: true, name: COPY.more(hidden), open: null, act: () => { this.unfolded.add(id); this.changed(); } };
  }

  private treeRows() {
    const { key } = this, s = this.sample!, out: Row[] = [];
    // The process in view may have ended, so fall back to the closest parent still running
    while (this.root !== 1 && !s.byPid.has(this.root)) this.root = this.trail.pop() ?? 1;
    this.trail = this.chain(this.root).slice(0, -1).map((p) => p.pid);
    const top = s.byPid.get(this.root);
    if (!top) return out;
    const children = (p: Process, depth: number) => {
      const max = this.unfolded.has(p.pid) ? Infinity : depth ? 8 : 12;
      let hidden = 0;
      this.order([...p.kids], (c) => c.all[key], (c) => `t${c.pid}`).forEach((c, i) => {
        if (i < max || this.opened.has(c.pid)) node(c, depth);
        else hidden++;
      });
      if (hidden) out.push(this.unfold(p.pid, depth, hidden));
    };
    const node = (first: Process, depth: number) => {
      // Fold shells that only wrap one command into that command's row
      let p = first;
      const shells: string[] = [];
      while (isWrapper(p) && p.kids.length === 1) {
        const name = p.name.startsWith("ssh ") ? "ssh" : p.name;
        if (shells.at(-1) !== name) shells.push(name);
        p = p.kids[0]!;
      }
      const last = p;
      const open = p.kids.length ? this.opened.has(p.pid) : null;
      out.push({ id: `t${first.pid}`, group: p.group, depth, sub: depth > 0, pre: shells.map((n) => `${n} › `).join(""), name: p.name, note: COPY.started(p.pid, p.all.count),
        icon: s.byPid.get(p.ppid)?.group !== p.group ? this.icons.get(p.group) : undefined, usage: first.all, open,
        act: open === null ? undefined : () => { if (open) this.opened.delete(last.pid); else this.opened.add(last.pid); this.changed(); } });
      if (!open) return;
      out.push({ id: `s${p.pid}`, group: p.group, depth: depth + 1, sub: true, quiet: true, name: COPY.itself, usage: p, open: null });
      children(p, depth + 1);
    };
    if (this.root === 1) children(top, 0);
    else node(top, 0);
    return out;
  }

  /** The bar: the biggest apps, the small ones as one block, then what no app accounts for */
  segments(width: number): { segments: Segment[]; limit: number } {
    const { key } = this, s = this.sample!;
    const scale = Math.max(s.full[key], s.sum[key]);
    const parts: Omit<Segment, "width">[] = [];
    let small = 0, count = 0;
    for (const app of [...s.apps].sort((a, b) => b[key] - a[key])) {
      if (parts.length < 8 && app[key] / scale > 0.015) parts.push({ id: app.name, label: app.title, value: app[key], rest: false });
      else { small += app[key]; count++; }
    }
    parts.push({ id: "\0small", label: COPY.smaller(count), value: small, rest: true });
    parts.push({ id: "\0rest", label: COPY.unattributed[key], value: Math.max(0, s.used[key] - s.sum[key]), rest: true });
    const segments: Segment[] = [];
    for (const part of parts) {
      const w = (part.value / scale) * width;
      if (w >= 3) segments.push({ ...part, width: w - 2 });
    }
    return { segments, limit: (s.full[key] / scale) * width };
  }
}

const isWrapper = (p: Process) => SHELL.test(p.name) || (p.group.startsWith(SSH) && p.name.startsWith("ssh "));

// Follow a connection down past ssh and plain shells to the first real program, taking the heaviest branch
function whatRuns(p: Process) {
  while (isWrapper(p) && p.kids.length) p = p.kids.reduce((a, b) => (b.all.mem > a.all.mem ? b : a));
  return p;
}

// Everything a process started, added to what it uses itself
function addUp(p: Process) {
  p.all = { cpu: p.cpu, mem: p.mem, gpu: p.gpu, count: 0 };
  for (const kid of p.kids) {
    addUp(kid);
    for (const k of KEYS) p.all[k] += kid.all[k];
    p.all.count += kid.all.count + 1;
  }
}
