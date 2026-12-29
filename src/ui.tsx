import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Box, Image, Path, Text, makeTheme, useTerminalColors, type Color, type NodeHandle, type Rgba, type Theme } from "@zenbu-labs/pixel";
import { COPY } from "./copy";
import { amount, KEYS, type Key, type Model, type Row, type Segment, type View } from "./model";

const MONO = 0.6;
const mix = (a: Rgba, b: Rgba, t: number): Rgba => [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * t)).concat(255) as Rgba;
const fade = (c: Rgba, alpha: number): Rgba => [c[0], c[1], c[2], Math.round(alpha * 255)];
const tintOf = (theme: Theme, n?: number) => (n === undefined ? undefined : [theme.accent, theme.yellow, theme.green, theme.magenta, theme.cyan, theme.red][n]);

type Ui = { model: Model; theme: Theme; rem: number };

/** Glides to each new value instead of jumping */
function useGlide(target: number, ms = 280) {
  const [value, setValue] = useState(target);
  const now = useRef(target);
  useEffect(() => {
    const from = now.current;
    if (Math.abs(target - from) < 1) { now.current = target; setValue(target); return; }
    const start = performance.now();
    const timer = setInterval(() => {
      const t = Math.min(1, (performance.now() - start) / ms);
      now.current = from + (target - from) * (1 - (1 - t) ** 3);
      setValue(now.current);
      if (t === 1) clearInterval(timer);
    }, 16);
    return () => clearInterval(timer);
  }, [target, ms]);
  return value;
}

function Label({ children, size, color, bold, shrink }: { children: string; size: number; color: Color; bold?: boolean; shrink?: boolean }) {
  return (
    <Text style={{ fontSize: size, color, fontWeight: bold ? "bold" : "normal", wrap: false, ellipsis: true, selectable: false, flexShrink: shrink ? 1 : 0, ...(shrink ? { minWidth: 0 } : {}) }}>
      {children}
    </Text>
  );
}

function Graph({ values, width, height, color }: { values: number[]; width: number; height: number; color: Rgba }) {
  if (values.length < 2) return <Box style={{ width, height }} />;
  const step = width / 59;
  const x = (i: number) => (width - (values.length - 1 - i) * step).toFixed(1);
  const line = "M" + values.map((v, i) => `${x(i)} ${(height - 2 - Math.min(1, v) * (height - 4)).toFixed(1)}`).join(" L");
  return (
    <Box style={{ width, height }}>
      <Path d={`${line} L${width} ${height} L${x(0)} ${height} Z`} fill={fade(color, 0.14)} style={{ position: "absolute", inset: { left: 0, top: 0 }, width, height }} />
      <Path d={line} stroke={{ width: 2, color }} style={{ position: "absolute", inset: { left: 0, top: 0 }, width, height }} />
    </Box>
  );
}

function note(model: Model, key: Key): { text: string; level?: "warn" | "bad" } {
  const s = model.sample!;
  if (key === "cpu") return { text: COPY.cores((s.used.cpu / 100) * s.cpu.cores.length, s.cpu.cores.length), level: s.used.cpu > 90 ? "warn" : undefined };
  if (key === "gpu") return { text: COPY.gpuMemory(s.gpu.mem), level: s.used.gpu > 90 ? "warn" : undefined };
  const pressure = COPY.pressure[s.mem.pressure];
  const detail = s.mem.swap > 2 ** 30 ? COPY.swapped(s.mem.swap) : COPY.ofTotal(s.mem.total);
  return { text: pressure ? `${pressure}, ${detail}` : detail, level: s.mem.pressure === 4 ? "bad" : pressure || s.mem.swap > s.mem.total / 2 ? "warn" : undefined };
}

function Tab({ ui: { model, theme, rem }, id, width, tall }: { ui: Ui; id: Key; width: number; tall: boolean }) {
  const on = model.key === id, s = model.sample!;
  const { text, level } = note(model, id);
  const pad = rem * 1.2;
  return (
    <Box
      onClick={() => model.pick(id)}
      style={{ width, flexShrink: 0, flexDirection: "column", overflow: "hidden", pointerShape: "pointer", background: on ? mix(theme.bg, theme.fg, 0.04) : undefined, hoverBackground: mix(theme.bg, theme.fg, 0.04),
        border: id === "gpu" ? undefined : { right: [1, theme.hairline] } }}
    >
      <Box style={{ height: 2, background: on ? theme.accent : undefined }} />
      <Box style={{ flexDirection: "column", padding: { left: pad, right: pad, top: rem * 0.9, bottom: rem * 0.7 } }}>
        <Label size={rem * 0.88} color={on ? theme.fg : theme.muted}>{COPY.label[id]}</Label>
        <Box style={{ alignItems: "end" }}>
          <Label size={rem * 2.4} color={theme.fg} bold>{String(Math.round((s.used[id] / s.full[id]) * 100))}</Label>
          <Box style={{ padding: { left: rem * 0.2, bottom: rem * 0.4 } }}><Label size={rem * 1.1} color={theme.muted}>%</Label></Box>
        </Box>
        <Label size={rem * 0.88} color={level === "bad" ? theme.red : level === "warn" ? theme.yellow : theme.muted} shrink>{text}</Label>
      </Box>
      {tall && <Graph values={model.history[id]} width={width} height={rem * 3.6} color={on ? theme.accent : mix(theme.muted, theme.bg, 0.35)} />}
    </Box>
  );
}

function Sentence({ ui: { model, theme, rem } }: { ui: Ui }) {
  const { key } = model, s = model.sample!, top = model.top();
  const quiet = key !== "mem" && top[key] < 1;
  const rest = key === "mem" ? COPY.holding(top.mem) + (s.sum.mem > s.mem.total ? COPY.over(s.sum.mem, s.mem.total) : COPY.fits(s.mem.total)) : quiet ? COPY.quiet(COPY.label[key]) : COPY.most(key, top[key]);
  return (
    <Text style={{ fontSize: rem * 1.12, color: theme.fg, selectable: false }} spans={quiet ? [] : [{ start: 0, end: Buffer.byteLength(top.title), bold: true, color: theme.fg }]}>
      {quiet ? rest : top.title + rest}
    </Text>
  );
}

function Block({ ui: { model, theme, rem }, segment: g, height }: { ui: Ui; segment: Segment; height: number }) {
  const width = useGlide(g.width);
  const tint = g.rest ? undefined : tintOf(theme, model.tint(g.id));
  const size = rem * 0.86, value = amount(model.key, g.value);
  const fits = Math.max(g.label.length, value.length) * size * MONO + rem * 1.5 < g.width;
  const dim = model.hot !== null && model.hot !== g.id;
  const base = tint ?? mix(theme.bg, theme.fg, g.rest ? 0.13 : 0.26);
  const ink = tint ? theme.bg : g.rest ? theme.muted : theme.fg;
  return (
    <Box
      onClick={g.rest ? undefined : () => model.openSegment(g.id)}
      onMouseEnter={g.rest ? undefined : () => model.highlight(g.id)}
      onMouseLeave={g.rest ? undefined : () => model.highlight(null)}
      style={{ width, height, flexShrink: 0, overflow: "hidden", flexDirection: "column", justifyContent: "center", padding: { left: fits ? rem * 0.7 : 0 },
        background: dim ? mix(theme.bg, base, 0.35) : base, pointerShape: g.rest ? "default" : "pointer" }}
    >
      {fits && <Label size={size} color={ink} bold>{g.label}</Label>}
      {fits && <Label size={size} color={ink}>{value}</Label>}
    </Box>
  );
}

function Bar({ ui, width }: { ui: Ui; width: number }) {
  const { model, theme, rem } = ui;
  const { segments, limit } = model.segments(width);
  const height = rem * 3.5, size = rem * 0.86, over = limit < width - 1;
  const text = model.key === "mem" ? COPY.installed(model.sample!.mem.total) : "100%";
  const textWidth = text.length * size * MONO;
  return (
    <Box style={{ width, height: height + rem * 1.9, flexShrink: 0 }}>
      <Box style={{ position: "absolute", inset: { left: 0, top: rem * 0.4 }, width, height, gap: 2, overflow: "hidden", background: mix(theme.bg, theme.fg, 0.06) }}>
        {/* Keyed by resource, so switching tabs doesn't slide blocks across the bar */}
        {segments.map((g) => <Block key={model.key + g.id} ui={ui} segment={g} height={height} />)}
      </Box>
      {over && <Box style={{ position: "absolute", inset: { left: limit - 1, top: 0 }, width: 2, height: height + rem * 0.8, background: theme.fg }} />}
      <Box style={{ position: "absolute", inset: { left: 0, top: height + rem * 0.8 } }}><Label size={size} color={theme.muted}>0</Label></Box>
      <Box style={{ position: "absolute", inset: { left: Math.max(rem * 1.7, Math.min(width - textWidth, limit - textWidth / 2)), top: height + rem * 0.8 } }}><Label size={size} color={theme.muted}>{text}</Label></Box>
    </Box>
  );
}

type Columns = { name: number; track: number; num: number; gap: number; pad: number };
function columns(width: number, rem: number, view: View): Columns {
  const narrow = width < rem * 46;
  const num = rem * (narrow ? 4.4 : 5), gap = rem * (narrow ? 0.5 : 1), pad = rem * 0.85;
  const left = width - pad * 2 - (num + gap) * 3;
  if (narrow) return { name: left, track: 0, num, gap, pad };
  const track = (left - gap) * (view === "apps" ? 0.43 : 0.23);
  return { name: left - gap - track, track, num, gap, pad };
}

function Track({ share, height, color, back, width }: { share: number; height: number; color: Rgba; back: Rgba; width: number }) {
  const filled = useGlide(share * width);
  return <Box style={{ width, height, background: back, flexShrink: 0 }}><Box style={{ width: filled, height, background: color }} /></Box>;
}

function Line({ ui: { model, theme, rem }, row, cols, max, width }: { ui: Ui; row: Row; cols: Columns; max: number; width: number }) {
  const ref = useRef<NodeHandle>(null);
  const selected = model.selected === row.id;
  useEffect(() => { if (selected) ref.current?.scrollIntoView(false, false, "nearest"); }, [selected]);
  const lit = selected ? 0.12 : model.hot !== null && row.group === model.hot ? 0.05 : 0;
  const indent = Math.min(row.depth, 10) * rem * 1.7;
  const pre = row.pre ?? "", iconSize = rem * 1.4;
  return (
    <Box
      ref={ref}
      onClick={row.act}
      onMouseEnter={() => model.highlight(row.group ?? null)}
      style={{ width, height: rem * (row.sub ? 1.95 : 2.5), flexShrink: 0, alignItems: "center", gap: cols.gap, padding: { left: cols.pad, right: cols.pad },
        background: lit ? mix(theme.bg, theme.fg, lit) : undefined, hoverBackground: selected ? undefined : mix(theme.bg, theme.fg, 0.05),
        border: row.sub ? undefined : { bottom: [1, mix(theme.bg, theme.hairline, 0.6)] }, pointerShape: row.act ? "pointer" : "default" }}
    >
      <Box style={{ width: cols.name, flexShrink: 0, alignItems: "center", gap: rem * 0.6, padding: { left: indent }, overflow: "hidden" }}>
        {row.icon && <Image src={row.icon} glyph=" " style={{ width: iconSize, height: iconSize, flexShrink: 0 }} />}
        <Text style={{ fontSize: rem, color: row.quiet ? theme.muted : theme.fg, wrap: false, ellipsis: true, selectable: false, flexShrink: 1, minWidth: 0 }} spans={pre ? [{ start: 0, end: Buffer.byteLength(pre), color: theme.muted }] : []}>
          {pre + row.name}
        </Text>
        {row.note ? <Label size={rem * 0.86} color={theme.muted} shrink>{row.note}</Label> : null}
      </Box>
      {cols.track > 0 && (row.usage
        ? <Track share={row.usage[model.key] / max} width={cols.track} height={row.sub ? 3 : rem * 0.42} color={tintOf(theme, model.tint(row.group)) ?? mix(theme.bg, theme.fg, 0.4)} back={mix(theme.bg, theme.fg, 0.06)} />
        : <Box style={{ width: cols.track, flexShrink: 0 }} />)}
      {row.usage && KEYS.map((k) => (
        <Box key={k} style={{ width: cols.num, flexShrink: 0, justifyContent: "end" }}>
          <Label size={rem} color={k === model.key ? theme.fg : theme.muted} bold={k === model.key}>{amount(k, row.usage![k])}</Label>
        </Box>
      ))}
    </Box>
  );
}

function Trail({ ui: { model, theme, rem } }: { ui: Ui }) {
  return (
    <Box style={{ flexWrap: "wrap", gap: rem * 0.5, padding: { left: rem * 0.85, right: rem * 0.85, bottom: rem * 0.8 }, flexShrink: 0 }}>
      {model.chain(model.root).flatMap((p, i) => [
        ...(i ? [<Label key={`a${p.pid}`} size={rem} color={mix(theme.muted, theme.bg, 0.4)}>›</Label>] : []),
        p.pid === model.root
          ? <Label key={p.pid} size={rem} color={theme.fg} bold>{p.name}</Label>
          : <Text key={p.pid} onClick={() => model.lookAt(p.pid)} style={{ fontSize: rem, color: theme.muted, hoverColor: theme.fg, selectable: false, pointerShape: "pointer", wrap: false }}>{p.name}</Text>,
      ])}
    </Box>
  );
}

function List({ ui, width }: { ui: Ui; width: number }) {
  const { model, theme, rem } = ui;
  const cols = columns(width, rem, model.view);
  const max = Math.max(...model.rows.map((r) => r.usage?.[model.key] ?? 0), model.key === "mem" ? 1 : 5);
  return (
    <Box style={{ width, flexGrow: 1, flexBasis: 0, flexDirection: "column", overflow: "hidden" }}>
      <Box style={{ gap: rem * 1.6, padding: { left: cols.pad, bottom: rem * 0.9 }, flexShrink: 0 }}>
        {(["apps", "tree"] as const).map((v) => (
          <Box key={v} onClick={() => model.show(v)} style={{ flexDirection: "column", gap: rem * 0.25, pointerShape: "pointer" }}>
            <Label size={rem} color={model.view === v ? theme.fg : theme.muted}>{COPY.views[v]}</Label>
            <Box style={{ height: 2, background: model.view === v ? theme.accent : undefined }} />
          </Box>
        ))}
      </Box>
      {model.view === "tree" && model.root !== 1 && <Trail ui={ui} />}
      <Box style={{ width, flexShrink: 0, gap: cols.gap, alignItems: "center", padding: { left: cols.pad, right: cols.pad, bottom: rem * 0.5 }, border: { bottom: [1, theme.hairline] } }}>
        <Box style={{ width: cols.name + (cols.track ? cols.track + cols.gap : 0), flexShrink: 0 }}><Label size={rem * 0.86} color={theme.muted} shrink>{COPY.heading[model.view]}</Label></Box>
        {KEYS.map((k) => (
          <Box key={k} onClick={() => model.pick(k)} style={{ width: cols.num, flexShrink: 0, justifyContent: "end", pointerShape: "pointer" }}>
            <Label size={rem * 0.86} color={k === model.key ? theme.fg : theme.muted}>{COPY.label[k]}</Label>
          </Box>
        ))}
      </Box>
      <Box
        onMouseEnter={() => model.hold(true)}
        onMouseLeave={() => model.hold(false)}
        style={{ width, flexGrow: 1, flexBasis: 0, flexDirection: "column", overflow: "scroll", layout: "list", scrollbar: { radius: 0, thumbColor: theme.hoverStrong, thumbHoverColor: theme.muted } }}
      >
        {model.rows.map((row) => <Line key={row.id} ui={ui} row={row} cols={cols} max={max} width={width} />)}
      </Box>
    </Box>
  );
}

export type Size = { width: number; height: number; basePx: number };
export function App({ model, size }: { model: Model; size: Size }) {
  useSyncExternalStore(model.subscribe, () => model.version);
  const theme = makeTheme(useTerminalColors());
  const rem = size.basePx, pad = rem * 1.4;
  const width = size.width - pad * 2;
  const ui = { model, theme, rem };
  if (!model.sample) {
    return (
      <Box style={{ width: "100%", height: "100%", background: theme.bg, alignItems: "center", justifyContent: "center" }}>
        <Label size={rem} color={theme.muted}>{model.error ? COPY.failed(model.error) : COPY.loading}</Label>
      </Box>
    );
  }
  // Short panes give up the graphs first so the list keeps its room
  const tall = size.height > rem * 38;
  const tab = (width - 2) / 3;
  return (
    <Box style={{ width: "100%", height: "100%", background: theme.bg, flexDirection: "column", gap: rem * (tall ? 1.7 : 0.9), padding: { left: pad, right: pad, top: pad, bottom: 0 } }}>
      <Box style={{ width, flexShrink: 0, border: { width: 1, color: theme.hairline } }}>
        {KEYS.map((k) => <Tab key={k} ui={ui} id={k} width={tab} tall={tall} />)}
      </Box>
      <Box style={{ width, flexShrink: 0, flexDirection: "column", gap: rem * 0.7 }}>
        <Sentence ui={ui} />
        <Bar ui={ui} width={width} />
      </Box>
      <List ui={ui} width={width} />
    </Box>
  );
}
