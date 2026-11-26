/* npm run app: bundles the main process, starts Vite, then Electron pointed at it. */
import { createServer } from "vite";
import { spawn, execFileSync } from "node:child_process";
import electron from "electron";

execFileSync(process.execPath, ["tools/build-main.mjs"], { stdio: "inherit" });
const server = await createServer({ configFile: new URL("../vite.config.ts", import.meta.url).pathname });
await server.listen();
const url = server.resolvedUrls.local[0];
const child = spawn(electron, ["."], { stdio: "inherit", env: { ...process.env, VITE_DEV_SERVER_URL: url } });
child.on("exit", async (code) => { await server.close(); process.exit(code ?? 0); });
