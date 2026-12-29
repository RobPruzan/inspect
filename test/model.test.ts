import { expect, test } from "bun:test";
import { Model } from "../src/model";
import { parsePlace, placeArgs } from "../src/place";
import type { Proc, Reading } from "../src/system";

const MB = 2 ** 20;
const reading = (procs: Proc[]): Reading => ({
  host: "", chip: "", cpu: { used: 50, cores: [50, 50], load: 1 }, procs,
  mem: { total: 32768 * MB, used: 100 * MB, wired: 0, compressed: 0, swap: 0, pressure: 1 }, gpu: { used: 0, mem: 0, cores: 1 },
});
const p = (pid: number, ppid: number, name: string, group: string, mem = 1): Proc => [pid, ppid, name, group, 1, mem * MB, 0];
const session = (pid: number, ...rest: Proc[]) => [p(pid, 1, "ssh rob", "sshd"), p(pid + 1, pid, "ssh rob@notty", "sshd"), ...rest];
const launchd = p(1, 0, "launchd", "macOS");
const apps = (model: Model) => Object.fromEntries(model.sample!.apps.map((a) => [a.title, a.procs.length]));

test("each SSH connection is its own app, with everything it started", () => {
  const model = new Model();
  model.accept(reading([launchd, p(5, 1, "node", "node"),
    ...session(100, p(102, 101, "zsh", "zsh"), p(103, 102, "test/acp.test.ts", "node", 50), p(104, 103, "node", "node")),
    ...session(200, p(202, 201, "tart", "tart", 9))]));
  expect(apps(model)).toEqual({ macOS: 1, node: 1, "ssh: test/acp.test.ts": 5, "ssh: tart": 3 });
});

test("background jobs and macOS services count toward the connection that started them", () => {
  const model = new Model();
  model.accept(reading([launchd, ...session(200), p(202, 1, "tart", "sshd:200", 60), p(300, 1, "VirtualMachine", "sshd:200:service", 8000), p(301, 1, "orphan", "sshd:999")]));
  expect(apps(model)).toEqual({ macOS: 1, "ssh: tart": 4, orphan: 1 });
});

test("a connection running nothing is idle", () => {
  const model = new Model();
  model.accept(reading([launchd, ...session(100)]));
  expect(apps(model)).toEqual({ macOS: 1, "ssh: idle": 2 });
});

test("a connection at a prompt is named after its shell, and finished processes are left out", () => {
  const model = new Model();
  model.accept(reading([launchd, ...session(100, p(102, 101, "zsh", "zsh"), p(103, 100, "<defunct>", "<defunct>"))]));
  expect(apps(model)).toEqual({ macOS: 1, "ssh: zsh": 3 });
});

test("a connection keeps its name until what it was named after ends", () => {
  const model = new Model();
  const run = p(102, 101, "ship.sh", "bash");
  model.accept(reading([launchd, ...session(100, run)]));
  model.accept(reading([launchd, ...session(100, run, p(103, 101, "node", "node", 900))]));
  expect(apps(model)["ssh: ship.sh"]).toBe(4);
  model.accept(reading([launchd, ...session(100, p(103, 101, "node", "node", 900))]));
  expect(apps(model)["ssh: node"]).toBe(3);
});

const reopen = (from: Model) => {
  const parsed = parsePlace(placeArgs(from.place));
  if ("error" in parsed) throw new Error(parsed.error);
  const model = new Model();
  model.restore(parsed.place);
  return model;
};

test("a restart brings back the tab, the open app and the process in view", () => {
  const procs = [launchd, p(5, 1, "Google Chrome", "Google Chrome"), p(6, 5, "my tool: x", "tool")];
  const model = new Model();
  model.accept(reading(procs));
  model.pick("mem");
  model.openSegment("Google Chrome");
  expect(reopen(model).place).toEqual({ tab: "mem", view: "apps", app: "Google Chrome", process: undefined });
  model.focus(6);
  const again = reopen(model);
  expect(again.place).toEqual(model.place); // even before the first reading, in case it is restarted again
  again.accept(reading(procs));
  expect([again.view, again.root]).toEqual(["tree", 6]);
});

test("a restart doesn't open a different program that got the same process number", () => {
  const model = new Model();
  model.accept(reading([launchd, p(6, 1, "tool", "tool")]));
  model.focus(6);
  const again = reopen(model);
  again.accept(reading([launchd, p(6, 1, "other", "other")]));
  expect([again.view, again.root]).toEqual(["tree", 1]);
});

test("bad options are refused", () => {
  for (const args of [["--bogus"], ["--tab"], ["--tab", "disk"], ["--tab", "toString"], ["--process", "x"], ["--app"]]) expect(parsePlace(args)).toHaveProperty("error");
});
