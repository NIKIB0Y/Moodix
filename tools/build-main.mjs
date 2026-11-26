/* Bundles the TypeScript main process into electron/main.cjs. */
import { build, context } from "esbuild";

const opts = {
  entryPoints: ["src/main/index.ts"],
  outfile: "electron/main.cjs",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron"],
  sourcemap: false,
  legalComments: "eof",
  logLevel: "warning",
};

if (process.argv.includes("--watch")) {
  const ctx = await context(opts);
  await ctx.watch();
} else {
  await build(opts);
}
