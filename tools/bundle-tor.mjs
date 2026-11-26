/*
 * Puts a self-contained Tor into vendor/tor/<platform>-<arch>/ so it ships
 * inside the app (electron-builder copies it to resources/tor/…).
 *
 * Linux: takes a tor binary (TOR_BIN, or the one on PATH) and copies it with
 * every shared library it needs except glibc itself, plus the licences.
 * Moodix starts it with LD_LIBRARY_PATH pointing at that lib/ folder.
 *
 * Windows / mobile later: drop the official Tor Expert Bundle (tor.exe + DLLs)
 * or the Android tor library into vendor/tor/<platform>-<arch>/ instead;
 * src/main/tor.ts already looks there.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, existsSync, readdirSync, writeFileSync, chmodSync, realpathSync } from "node:fs";
import { join, basename } from "node:path";

if (process.platform !== "linux") {
  console.error("bundle-tor.mjs handles Linux. For Windows, unpack the Tor Expert Bundle into vendor/tor/win32-x64/.");
  process.exit(1);
}
const bin = process.env.TOR_BIN || execFileSync("sh", ["-c", "command -v tor"]).toString().trim();
if (!bin || !existsSync(bin)) {
  console.error("No tor binary found. Install tor at build time (pacman -S tor) or set TOR_BIN.");
  process.exit(1);
}
const out = join("vendor", "tor", `${process.platform}-${process.arch}`);
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "lib"), { recursive: true });

// glibc and the kernel's vdso come from the system; everything else is bundled.
const SYSTEM = /^(linux-vdso|ld-linux|libc\.so|libm\.so|libpthread|libdl\.so|librt\.so|libresolv)/;
const libs = execFileSync("ldd", [bin]).toString().split("\n")
  .map((l) => l.match(/^\s*(\S+)\s+=>\s+(\S+)/))
  .filter(Boolean)
  .map((m) => ({ name: basename(m[1]), path: m[2] }))
  .filter((l) => !SYSTEM.test(l.name));

copyFileSync(realpathSync(bin), join(out, "tor"));
chmodSync(join(out, "tor"), 0o755);
for (const l of libs) copyFileSync(realpathSync(l.path), join(out, "lib", l.name));

// licences
const licDir = join(out, "licenses");
mkdirSync(licDir, { recursive: true });
const pkgs = ["tor", "libevent", "openssl", "zlib", "xz", "zstd", "systemd", "libseccomp", "libcap", "brotli", "gcc-libs"];
for (const p of pkgs) {
  const d = join("/usr/share/licenses", p);
  if (!existsSync(d)) continue;
  for (const f of readdirSync(d)) {
    try { copyFileSync(realpathSync(join(d, f)), join(licDir, `${p}-${basename(f)}`)); } catch { /* skip */ }
  }
}

const version = execFileSync(join(out, "tor"), ["--version"], { env: { LD_LIBRARY_PATH: join(out, "lib") } }).toString().split("\n")[0];
writeFileSync(join(out, "VERSION"), `${version}\nsource: ${bin}\nlibraries: ${libs.map((l) => l.name).join(", ")}\n`);
console.log(`Bundled ${version} with ${libs.length} libraries into ${out}`);
