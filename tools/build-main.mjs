/*
 * Bundles the TypeScript backend:
 *   electron/main.cjs                                   — the desktop app's main process
 *   android/app/src/main/assets/backend/backend.cjs     — the Android app's backend (with --android)
 * Both run on Node 24 (Electron 45's, and the one tools/android/build-node.sh builds).
 */
import { build, context } from "esbuild";

const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  sourcemap: false,
  legalComments: "eof",
  logLevel: "warning",
};
const desktop = { ...common, entryPoints: ["src/main/index.ts"], outfile: "electron/main.cjs", external: ["electron"] };
const android = { ...common, entryPoints: ["src/main/android.ts"], outfile: "android/app/src/main/assets/backend/backend.cjs" };

const targets = process.argv.includes("--android") ? [android] : process.argv.includes("--all") ? [desktop, android] : [desktop];
if (process.argv.includes("--watch")) {
  for (const t of targets) await (await context(t)).watch();
} else {
  await Promise.all(targets.map((t) => build(t)));
}
