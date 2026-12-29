// Run on a Mac after a build: testingterm run test/app.test.mjs
import { test } from "testingterm";

const bin = new URL("../dist/inspect", import.meta.url).pathname;
const open = async (launch, opts = {}) => {
  const term = launch([bin], { cols: 120, rows: 48, ...opts });
  await term.waitForStable(700, { timeout: 15000 }).catch(() => {}); // it never goes fully quiet
  await new Promise((r) => setTimeout(r, 3500)); // a few readings, so CPU and GPU have values
  return term;
};
const shot = async (term, name) => { await new Promise((r) => setTimeout(r, 600)); await term.screenshot({ path: `/tmp/inspect-shots/${name}.png` }); };

test("memory", async ({ launch }) => { const term = await open(launch); await term.press("2"); await shot(term, "memory"); });
test("starts on cpu, opened with keys", async ({ launch }) => {
  const term = await open(launch);
  await shot(term, "start");
  for (const k of ["Down", "Enter", "Down"]) await term.press(k);
  await shot(term, "cpu");
});
test("tree", async ({ launch }) => {
  const term = await open(launch);
  for (const k of ["Tab", "Down", "Enter"]) await term.press(k);
  await shot(term, "tree");
});
test("focus and step back", async ({ launch }) => {
  const term = await open(launch);
  for (const k of ["Down", "Enter", "Down", "Enter"]) await term.press(k);
  await shot(term, "focus");
  await term.press("Escape");
  await shot(term, "focus-up");
});
test("small light pane", async ({ launch }) => { const term = await open(launch, { cols: 60, rows: 26, theme: "light" }); await term.press("3"); await shot(term, "small"); });
test("quits", async ({ launch }) => { const term = await open(launch); await term.press("q"); await term.waitForExit({ timeout: 4000 }); });
test("resume after the terminal restarts", async ({ launch }) => {
  const opts = { capabilities: { programResume: true } };
  const same = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} is not ${JSON.stringify(b)}`); };
  const term = await open(launch, opts);
  for (const k of ["2", "Down", "Enter", "Down", "Enter"]) await term.press(k);
  await shot(term, "resume-before");
  const left = await term.resumeRecord();
  console.log(JSON.stringify(left));
  same(left.argv.slice(1, 4), ["--tab", "memory", "--tree"]);
  const again = await term.resume();
  await new Promise((r) => setTimeout(r, 3500));
  await shot(again, "resume-after");
  same((await again.resumeRecord()).argv, left.argv);
  // Quitting on purpose leaves nothing to bring back
  await again.press("q");
  await again.waitForExit({ timeout: 4000 });
  same(await again.resumeRecord(), null);
});
