// Builds dist/inspect: one executable, compiled ahead of time, with pixel's native engine inside.
import { readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const target = `${process.platform}-${process.arch}`;
const pixel = dirname(Bun.resolveSync("@zenbu-labs/pixel/package.json", import.meta.dir));
const native = dirname(Bun.resolveSync(`@zenbu-labs/pixel-native-${target}/package.json`, pixel));

// Pixel finds its native addon with a computed path, which a compiler can't follow. Name it outright.
const PATCHES: Record<string, [string, string][]> = {
  "react/node-binding.js": [
    ["require(`${NATIVE_PACKAGE}/pixel.node`)", `require(${JSON.stringify(join(native, "pixel.node"))})`],
  ],
};

rmSync("dist", { recursive: true, force: true });
const result = await Bun.build({
  entrypoints: ["src/main.tsx"],
  target: "bun",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  external: ["electron"],
  compile: { outfile: "dist/inspect", aot: true, trim: true },
  plugins: [{
    name: "pixel-native-files",
    setup(build) {
      build.onResolve({ filter: /^pixel-scroll-helper$/ }, () => ({ path: join(native, "native-scroll-helper") }));
      build.onLoad({ filter: /@zenbu-labs\/pixel\/dist\/.*\.js$/ }, ({ path }) => {
        let contents = readFileSync(path, "utf8");
        for (const [from, to] of PATCHES[relative(join(pixel, "dist"), path)] ?? []) {
          // fixme: placeholder copy
          if (contents.split(from).length !== 2) throw new Error(`Pixel changed: expected ${from} once in ${path}`);
          contents = contents.replace(from, () => to);
        }
        return { contents, loader: "js" };
      });
    },
  }],
});
if (!result.success) { console.error(...result.logs); process.exit(1); }
console.log(`dist/inspect ${(statSync("dist/inspect").size / 1e6).toFixed(1)} MB`);
