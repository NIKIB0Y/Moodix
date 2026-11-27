<p align="center">
  <img src="docs/images/icon.png" width="96" height="96" alt="Moodix icon: a glowing mood orb">
</p>

<h1 align="center">Moodix</h1>

<p align="center">
  <b>Know your state before you trade.</b><br>
  Your Garmin health data and your crypto accounts, side by side.<br>
  On Linux, Android and Windows. Encrypted on your device. Synced over Tor. No account, no cloud, no telemetry.
</p>

<p align="center">
  <a href="https://github.com/NIKIB0Y/Moodix/releases/latest"><img alt="Download for Linux" src="https://img.shields.io/badge/download-Linux%20AppImage-1f6feb?style=for-the-badge&logo=linux&logoColor=white"></a>
  <a href="https://github.com/NIKIB0Y/Moodix/releases/latest"><img alt="Download for Windows" src="https://img.shields.io/badge/download-Windows-0078d4?style=for-the-badge&logo=windows&logoColor=white"></a>
  <a href="https://github.com/NIKIB0Y/Moodix/releases/latest"><img alt="Download for Android" src="https://img.shields.io/badge/download-Android%20APK-1a7f37?style=for-the-badge&logo=android&logoColor=white"></a>
</p>

<p align="center">
  <img alt="Version 0.3.1" src="https://img.shields.io/badge/version-0.3.1-30c8a3">
  <img alt="Tor built in" src="https://img.shields.io/badge/Tor-built%20in-7d4698?logo=torproject&logoColor=white">
  <img alt="Vault: AES-256-GCM + scrypt" src="https://img.shields.io/badge/vault-AES--256--GCM%20%2B%20scrypt-2a67e5">
  <img alt="Leak-tested" src="https://img.shields.io/badge/network-leak--tested-1a7f37">
  <img alt="No telemetry" src="https://img.shields.io/badge/telemetry-none-555">
  <img alt="Electron 45" src="https://img.shields.io/badge/Electron-45-47848f?logo=electron&logoColor=white">
</p>

<p align="center">
  <a href="#why-moodix">Why</a> ·
  <a href="#features">Features</a> ·
  <a href="#install">Install</a> ·
  <a href="#privacy-and-security">Privacy</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="#roadmap">Roadmap</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/today-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/today-light.png">
    <img alt="The Today screen: the mood orb with the Moodix index, edge today, rules, portfolio, activity, sleep, body signals and 18 weeks of mornings" src="docs/images/today-dark.png" width="900">
  </picture>
</p>

## Why Moodix

Plenty of bad trades start before the chart opens: a short night, a body fighting something off, a stressed week. Your watch already knows. Moodix reads it every morning, turns it into one readiness **mood**, and shows you, from your own positions, how your body's state lines up with your P&L.

<table>
  <tr>
    <td width="33%" valign="top"><b>Your body</b><br>HRV, resting heart rate, sleep, stress, Body Battery, SpO2, skin temperature, training load. Synced from Garmin on its own and measured against your personal 28-day baseline.</td>
    <td width="33%" valign="top"><b>Your trades</b><br>Hyperliquid, dYdX, Ethereum and 18 more EVM chains, Bitcoin (xpub too) and Solana, tracked from public addresses. No keys, nothing that can move funds.</td>
    <td width="33%" valign="top"><b>Your privacy</b><br>One encrypted file on your computer. Built-in Tor with a separate circuit for every address. A leak test proves nothing slips past it.</td>
  </tr>
</table>

## Features

### Your morning in one look

<img align="right" src="docs/images/orb.webp" width="200" alt="The mood orb, slowly stirring">

The orb is your state at a glance: calm blue, balanced green, energised orange, stressed red, low purple, mixed in the proportions of the morning. Behind it is the **Moodix index**: Recovery (HRV, resting heart rate, overnight strain signals), Sleep (duration against Garmin's own sleep need, naps count), Stress and Energy, each against *your* normal, not a population average.

Check in with two sliders when your head disagrees with your watch, and the index moves by up to 6 points.

<br clear="right">

### Every signal your watch records

Sixteen metrics with your usual range, 7-day averages and the days that stood out: sleep, HRV, resting HR, stress, Body Battery, SpO2, skin temperature, respiration, naps, steps, intensity minutes, training load and time, VO2 max and endurance score.

<img src="docs/images/trends-dark.png" alt="Trends: sixteen health metrics with sparklines, and a heart rate variability chart with the usual range" width="900">

### All your accounts, one honest P&L

Value, P&L for any range, and where it came from: realised on closes, funding, fees, and open positions & price moves. Start value + deposits − withdrawals + P&L = value now, every time. Fills are rebuilt into positions, from the fill that opened one to the one that closed it.

<img src="docs/images/portfolio-dark.png" alt="Portfolio: total value, P&L breakdown, P&L over time and open positions" width="900">

### Your body, your decisions

**Edge** matches every closed position with the morning you opened it. Which moods made you money, how readiness relates to results, and what the 15 positions opened on the most similar mornings did. Patterns in your own history, with honest error bars, not predictions.

<img src="docs/images/edge-dark.png" alt="Edge: expected result per position today, readiness against results, results by mood and by readiness third" width="900">

### When to take on new risk

**Rules** you set for opening or adding: a minimum index, enough sleep, no strain signals, a drawdown limit, exposure and size caps, a pause after a big loss. Each one is replayed against your own positions, so you can see what it would have saved you.

<img src="docs/images/rules-light.png" alt="Rules: today's checks, a replay on your own history and the rule settings" width="900">

### Private by design

Your data lives in one encrypted vault. Moodix runs its own Tor, gives every address its own circuit, and if Tor isn't connected nothing goes out at all. Garmin blocks Tor, so Garmin alone can connect directly, by your choice.

<img src="docs/images/security-dark.png" alt="Security: built-in Tor connected, Garmin without Tor, auto-lock, password, backup, restore and erase" width="900">

### How your data flows

```mermaid
flowchart LR
  subgraph pc["Your computer"]
    ui["Moodix window<br/>(never online)"] <--> core["Moodix backend"]
    core <--> vault[("Encrypted vault<br/>AES-256-GCM")]
    core --> tor["Built-in Tor"]
  end
  core -- "direct, your choice<br/>(Garmin blocks Tor)" --> garmin["Garmin Connect"]
  tor -- "one circuit per address" --> dex["Hyperliquid · dYdX"]
  tor --> chains["Blockscout · public RPCs<br/>mempool.space .onion"]
  tor --> prices["Prices"]
```

<details>
<summary><b>Everything Moodix tracks and how</b> (Garmin, accounts, P&amp;L, Edge, Rules)</summary>

**Garmin, synced automatically.** *How it works and the caveat:* Garmin has no public API for individuals (its developer program is for approved businesses). Moodix signs in the way the Garmin Connect mobile app does and reads your own data from the same private endpoints. That is how widely used tools (`garth`/`garminconnect`, the Home Assistant integration) work, but it isn't a sanctioned channel and Garmin's terms may not allow it; the realistic risks are rate limits, extra verification or a temporary sign-in block. Requests are spaced 0.7–1.3 s apart and normal syncs only refresh the last 3 days. The fully sanctioned alternative is Garmin's *Export your data* ZIP, which Moodix also imports.

 Sign in once in Connections; after that Garmin and every account sync on unlock, right after you connect or add something, and every 2 hours while unlocked (adjustable). Nothing syncs while locked: the tokens and addresses are encrypted and the key isn't in memory. Moodix uses the same sign-in as the Garmin Connect app (SSO → OAuth1 → OAuth2, with MFA codes), keeps only the tokens in the encrypted vault (never your password), and syncs every few hours while unlocked: daily summaries, sleep (with naps, Garmin's sleep need, overnight SpO2 and skin temperature, which come with the same request), HRV and training readiness per day, and once per sync your activities, VO2 max, endurance score and training status. Metrics your watch doesn't record simply stay empty; Connections shows what arrives. When Moodix starts reading new fields, days synced earlier are fetched again once (resuming if interrupted). Garmin blocks all Tor traffic, so with Tor on, Garmin needs *Connect to Garmin without Tor* (below). If Garmin ever blocks sign-in altogether, you can still drop in the ZIP from *Export your data* as a fallback.

**Wallets and DEX accounts, tracked automatically.** Addresses only: no keys, no signing, nothing can move funds.

| Account | Source | What you get |
|---|---|---|
| Hyperliquid | public info API | the whole account as Hyperliquid's portfolio page shows it (**perps + spot + vaults**, plus staked HYPE): open positions with unrealised P&L, spot tokens at Hyperliquid mid prices, vault equity and your P&L in each vault, fills, funding, deposits/withdrawals/transfers, and Hyperliquid's own value and P&L history. Unified-account and portfolio-margin modes are detected so perp margin isn't counted twice |
| dYdX v4 | public indexer | equity, open positions, daily P&L from the indexer's cumulative P&L |
| Ethereum & EVM | Blockscout: Ethereum, Arbitrum, Polygon, Base, Optimism, zkSync Era, Unichain, Arbitrum Nova, Ink, Soneium, Mode, Celo, Gnosis · public RPC: BNB Chain, Avalanche, Linea, Scroll, Mantle, Sonic | one address on every chain you pick; native and priced ERC-20 balances and native balance history on Blockscout chains, native coin only on RPC chains |
| Bitcoin | mempool.space (its .onion service on Tor), blockstream.info fallback | an **xpub/ypub/zpub** or a list of addresses; balance history rebuilt from transactions |
| Solana | Solana RPC + Jupiter prices | SOL and SPL tokens (only tokens with ≥ $10k liquidity are valued), SOL history from the last transaction of each day |

**Bitcoin extended keys.** Paste an xpub, ypub or zpub (address type from the prefix, overridable for wallets that export a plain xpub for SegWit or Taproot). Moodix derives receive (`0/i`) and change (`1/i`) addresses locally with the audited `@scure/bip32` / `@scure/btc-signer` libraries and scans until it finds a gap of 20 unused addresses (50 or 100 selectable; hard ceiling 2,000 per chain). The extended key never leaves the computer: only single addresses are looked up, each on its own Tor circuit, in random order with random pauses. Used addresses are checked every sync, the unused gap twice a day, and transaction history is fetched incrementally. The add sheet shows the first receive address so you can check it matches your wallet. Derivation is tested against the BIP44/49/84/86 reference vectors.

**Hyperliquid P&L.** P&L is Hyperliquid's own account P&L: value change minus deposits and withdrawals, so fees, funding and open positions are always in it and Moodix never shows more than the account holds. Its 24h/7d/30d/all-time windows are stitched into one history and kept in the vault, so it gets finer with every sync (older history comes in ~2-week steps). Portfolio shows any range (24H, 7D, 30D, 90D, all-time, custom) with the reconciliation *start value + deposits − withdrawals + P&L = value now*, and where the P&L came from: realised on closes, funding, fees, and open positions & price moves.

**Positions, not trades.** Fills are rebuilt into positions: from the fill that opened one to the fill that brought it back to flat, with every open/add/reduce/close in between, and a result that includes all fees and all funding while it was open. Hyperliquid serves only an account's last 10,000 fills; Moodix keeps every fill it has seen, and positions opened before the available fills are marked partial.

Prices for BTC, ETH, SOL and BNB come from Hyperliquid's public daily candles. Wallet P&L is *holding* P&L: start-of-day holdings × the day's price change, so deposits and withdrawals never count as profit or loss. Native coins get up to a year of history; token P&L is tracked from the day you add the wallet.

**Edge** is decision-based, for swing and position traders: every closed position is judged by how it ended and matched with your body state on the morning you opened it. Only accounts marked *Count toward Edge and Rules* count (DEX accounts by default); a passive wallet's value moves with the market, not with your sleep.

**Body signals, naps and training.** The Moodix index's Recovery part counts overnight strain signals against you: skin temperature half a degree or more above your baseline, blood oxygen or breathing rate clearly off your usual. They're among the earlier signs a watch gives of illness, alcohol or overreaching. The Sleep part counts the day's naps (up to 90 minutes) and measures duration against Garmin's own sleep need when it has one. Trends shows SpO2, skin temperature, naps, training load and time, VO2 max (kept between Garmin's updates) and endurance score, plus weekly training load and your recent activities. Edge correlates each of them with your positions (training the day before you open, not after).

**Readiness, trends, rules:** personal 28-day baselines, the Moodix index and mood, position results by opening-morning mood, correlations with p-values, the sleep threshold, "opening a position today" from the 15 positions opened on the most similar mornings, and sizing up after a losing position. **Rules** are about when to take on new risk, never about managing what you hold: hold off on opening or adding when the index is low, the night was short (a nap counts) or two strain signals show at once, a drawdown limit from your 90-day P&L high, exposure and position-size caps, and a pause after a big loss, with a replay against your own positions. These are patterns in your own data, not market predictions or investment advice.

</details>

## Install

**Linux (x86_64).** Download `Moodix-0.3.1.AppImage` from the [latest release](https://github.com/NIKIB0Y/Moodix/releases/latest), then:

```bash
chmod +x Moodix-0.3.1.AppImage
```

```bash
./Moodix-0.3.1.AppImage
```

Optional: check the download against `SHA256SUMS` from the same release.

```bash
sha256sum -c --ignore-missing SHA256SUMS
```

AppImages need FUSE 2; on recent Ubuntu, install `libfuse2` once. To put Moodix in your app launcher, use AppImageLauncher or Gear Lever, or `tools/install-desktop.sh` from a clone of this repo.

On first start you choose a password (there's no reset, by design), then connect Garmin and add accounts, or look around with demo data first.

### Windows

**Windows 10 or 11 (x64).** Download `Moodix-0.3.1-windows-setup.exe` from the [latest release](https://github.com/NIKIB0Y/Moodix/releases/latest) and run it: it installs for your user only (no admin rights) and adds a Start-menu shortcut. Prefer no install? `Moodix-0.3.1-windows-portable.exe` runs as it is.

The Windows build isn't code-signed yet, so SmartScreen may say *Windows protected your PC*: choose **More info → Run anyway**. Check the download first in PowerShell (compare with `SHA256SUMS`):

```powershell
Get-FileHash .\Moodix-0.3.1-windows-setup.exe -Algorithm SHA256
```

Your vault is `%APPDATA%\Moodix\vault.mdxvault`; uninstalling Moodix keeps it.

### Android

**Android 8 or newer.** Download `Moodix-0.3.1-android-arm64.apk` from the [latest release](https://github.com/NIKIB0Y/Moodix/releases/latest) (almost every phone; `…-android-universal.apk` also covers x86_64 devices), open it and allow your browser or file manager to install apps when Android asks.

It's the same app: the same UI, and the same backend (vault, network guard, Tor, Garmin, sync) on the same Node version as the desktop app. Before installing, you can check the APK is ours: its signing certificate's SHA-256 fingerprint is

```
BE:65:53:BB:F1:3A:EE:6A:F7:0E:9A:C2:C5:3B:44:39:3D:92:C8:03:3E:F8:5E:2C:AC:A2:66:87:D9:9F:AD:ED
```

(`apksigner verify --print-certs Moodix-0.3.1-android-arm64.apk`, or an app like AppVerifier). Updates are signed with the same key. Uninstalling deletes the vault with the app, so export an encrypted backup first.

<details>
<summary><b>Build the Android app yourself</b></summary>

With the Android SDK and NDK r28+:

```bash
tools/android/build-node.sh      # Node 24 for Android from the signed nodejs.org source (arm64 + x86_64, ~1 h once)
```

```bash
tools/android/fetch-tor.sh       # Tor's own Android build, checked against the Tor Browser signing key
```

```bash
tools/android/build-apk.sh release   # → android/app/build/outputs/apk/release/app-arm64-v8a-release.apk
```

Release builds are signed with `MOODIX_KEYSTORE` (with `MOODIX_KEYSTORE_PASSWORD`) when it's set, otherwise with the debug key.

</details>

### Build from source

```bash
npm install
```

```bash
npm run app        # dev: Vite + Electron with hot reload
```

```bash
npm run dist       # bundles Tor and builds release/Moodix-<version>.AppImage
```

```bash
npm run dist:win   # Windows Tor + setup and portable .exe (cross-builds from Linux)
```

```bash
tools/install-desktop.sh   # copies the AppImage to ~/.local/bin and adds a launcher entry
```

## Privacy and security

- **No account, no cloud, no telemetry.** Moodix has no server. Everything stays in one file on your computer.
- **Encrypted vault.** AES-256-GCM, with the key derived from your password by scrypt (128 MiB per guess). Locks after inactivity and with the screen.
- **Built-in Tor.** Its own private Tor, separate from any system Tor or Tor Browser. Every address gets its own circuit, and accounts sync in random order with random pauses, so providers can't link your addresses.
- **Fail-closed.** If Tor isn't connected, nothing goes out. There is no silent fallback to a direct connection.
- **An offline window.** The UI can't reach the network at all: all networking happens in one audited client.
- **Leak-tested.** `tools/leak-test.sh` runs the real app in a sealed network namespace and fails on any packet that bypasses the proxy.
- **Read-only by design.** Moodix never asks for private keys or seed phrases and can't place trades or move funds.

**On Android** the backend runs in the app's own Node as a child process and talks to the app over stdin/stdout, not a local port, so no other app on the phone can reach it; Tor is its child. The UI is a WebView that only ever loads the app's own files: every other request is refused before it's made, its proxy is a dead local port, Safe Browsing and metrics are off, cookies and web storage are off, and keyboards are told not to learn what's typed. The vault is in the app's private storage and excluded from Android backups and device transfer. The app asks for one permission (internet), hides its content in the recent-apps preview, and locks when the screen turns off. `tools/android/leak-test.mjs` runs the desktop leak scenario on a rooted emulator, with the phone's firewall redirecting everything the app sends off the device (and every DNS lookup on the phone) to a recorder; `tools/android/e2e.mjs` checks the rest with the real built-in Tor.

<details>
<summary><b>The details</b>: vault, Tor, Garmin without Tor, unlinkable addresses, the leak test</summary>

**Encrypted vault.** All data (health, accounts, Garmin tokens, settings) is one file, `~/.config/Moodix/vault.mdxvault` (Windows: `%APPDATA%\Moodix\vault.mdxvault`; Android: the app's private storage):
- key = scrypt(password, 16-byte salt, N=2¹⁷, r=8, p=1) — 128 MiB and about half a second per guess
- AES-256-GCM with a fresh IV on every save; the header (KDF parameters, salt) is authenticated, so it can't be swapped for weaker settings
- atomic writes, file mode 0600; the key lives only in memory and is zeroed on lock
- password rules: at least 12 characters and ~60 bits of estimated entropy (or five or more unrelated words); there is no reset
- auto-lock after inactivity (default 15 min) and when the screen locks or the computer sleeps; locking reloads the UI so no decrypted data survives in it
- encrypted backups are copies of the vault file and open only with their password

Why scrypt: someone who copies the vault file can only guess passwords offline, so each guess must be expensive. scrypt needs 128 MiB of memory per guess, which is what stops GPUs and ASICs from running millions in parallel (plain "iteration" schemes like PBKDF2 only cost CPU time, which GPUs parallelise cheaply). Argon2id is the newer favourite but isn't in Electron's crypto library (BoringSSL); scrypt at N=2¹⁷, r=8, p=1 is OWASP's recommended setting. With the 60-bit password floor, even ~1,000 guesses per second per GPU across a large farm means billions of GPU-years. In the app itself, unlocking slows down exponentially after 5 wrong tries.

**Nothing before unlock.** The network is blocked until the vault is open; the UI's own storage is in-memory only, so nothing plaintext lands in Chromium's profile.

**Tor.** Moodix ships its own Tor (`vendor/tor/` → `resources/tor/` in the AppImage), so nobody has to install it. It runs as a private child process with its own torrc and data directory in the app profile, `SocksPort auto` on 127.0.0.1, no control/DNS/trans ports, and exits if Moodix dies. It never reads `/etc/tor/torrc` and never uses 9050/9150, so a system Tor service or Tor Browser keeps running untouched. You can also point Moodix at an existing Tor SOCKS port instead.

How "nothing leaves outside Tor" is enforced:
1. The UI (Chromium) is offline at all times: no DNS (`host-resolver-rules MAP * ~NOTFOUND`), a dead proxy, every non-local request cancelled, WebRTC limited, background networking off.
2. All networking happens in the main process through one client (`src/main/http.ts`). In Tor mode it connects only via SOCKS5 to Tor, sending the hostname so Tor does the DNS.
3. `src/main/netguard.ts` patches Node's sockets, DNS and UDP: in Tor mode only the Tor SOCKS port on loopback is reachable and every name lookup fails. Locked or Tor-not-ready means everything is blocked. There is no fallback to a direct connection.
4. Links never open the system browser while Tor is on.

**Garmin without Tor (default with Tor on).** Garmin's Cloudflare edge refuses every Tor exit with error 1009 ("country_banned": Cloudflare treats Tor as its own pseudo-country, and Garmin bans it on both the sign-in and the data servers). That is a deliberate block, not a bot check, and Moodix doesn't try to get around it. So new vaults start with everything on the built-in Tor except Garmin (Security → *Connect to Garmin without Tor*, which you can turn off). With it on, only Garmin's three hostnames (`sso.garmin.com`, `connectapi.garmin.com`, `thegarth.s3.amazonaws.com`) may be looked up and connected to directly, and only to the addresses those lookups return; Garmin then sees your IP. Wallets, DEX accounts and prices still go only through Tor, and it never applies while locked.

**Unlinkable addresses.** Each address gets its own Tor circuit (SOCKS credentials derived from a hash of the address, so the address itself never appears), price data uses a separate circuit, and in Tor mode accounts sync in random order with random pauses, so providers can't link your addresses by exit IP or timing.

**Leak test.** `tools/leak-test.sh` runs the real app inside a private network namespace where every IPv4/IPv6 address is routed to loopback and a sniffer records every packet; DNS is pointed at a fake server and systemd-resolved is hidden so even lookups show up. A logging SOCKS server stands in for Tor. The scenario adds every account type, signs in to Garmin, runs a sync, tests Tor and tries to reach the internet from the UI. Three runs: Tor (every packet must go to the SOCKS port, and real requests must reach it), split (the only extra packets allowed are DNS lookups of Garmin's hostnames), and Tor off as a control that must show leaks.

</details>

## FAQ

<details>
<summary><b>Can Moodix trade or move my funds?</b></summary>

No. It only ever sees public addresses. It never asks for private keys or seed phrases and has no way to sign anything.
</details>

<details>
<summary><b>Where is my data, and who can see it?</b></summary>

In one encrypted file: `~/.config/Moodix/vault.mdxvault` on Linux, `%APPDATA%\Moodix\vault.mdxvault` on Windows, the app's private storage on Android. Nobody else: Moodix has no server, no account and no analytics. Export an encrypted backup from Security whenever you like; it opens only with your password.
</details>

<details>
<summary><b>What if I forget my password?</b></summary>

Then nobody can open the vault, including us. That's the point of the encryption. Keep an encrypted backup and your password somewhere safe.
</details>

<details>
<summary><b>Why does Garmin connect without Tor?</b></summary>

Garmin's servers refuse every Tor connection (Cloudflare treats Tor as its own country, and Garmin blocks it). Moodix doesn't try to get around that. By default only Garmin's own three hostnames may connect directly; wallets, DEX accounts and prices still go only through Tor. You can turn Garmin's exception off in Security and import Garmin's data export instead.
</details>

<details>
<summary><b>Is the Garmin sync official?</b></summary>

No. Garmin has no public API for individuals, so Moodix signs in the way the Garmin Connect app does, like the widely used open-source `garth` library. Requests are slow and spaced out, but Garmin could rate-limit or change it at any time. Garmin's own "Export your data" ZIP always works as a fallback.
</details>

<details>
<summary><b>Is this investment advice?</b></summary>

No. Moodix shows patterns in your own data: how your body's state lined up with your own past positions. It doesn't predict markets or tell you what to buy.
</details>

## Roadmap

- [x] Linux desktop app (AppImage) with built-in Tor
- [x] Garmin: sleep, HRV, naps, SpO2, skin temperature, VO2 max, training
- [x] Hyperliquid, dYdX, EVM, Bitcoin (xpub) and Solana
- [x] Android app (same backend, same privacy guarantees)
- [x] Windows (installer and portable)

## For developers

```
electron/          preload (fixed list of IPC calls), dev launcher, bundled main.cjs
android/           the Android shell (Java): WebView lock-down, message bridge, backend process, file pickers
src/main/          backend.ts (vault, network, every call) with two hosts: index.ts (Electron) and android.ts (stdin/stdout);
                   netguard, http, socks, tor, garmin, oauth1, sync, accounts/*
src/core/          shared analytics: stats, baselines, readiness, trading, edge, portfolio, guardrails, insights, demo
src/importers/     Garmin export reader (also parses the live API responses), health CSV
src/store/         bridge to the main process (+ an in-memory dev stand-in for the browser), store, analytics
src/design/        halo.css + liquid-glass.css (vendored), glass.ts (Liquid Glass runtime for React), app.css
src/ui/            components, charts (hand-built SVG), screens
tools/             build-main, bundle-tor, leak-test, install-desktop; android/: build-node, fetch-tor, build-apk, leak-test, e2e
tests/             Vitest: vault, password, SOCKS, Tor-mode HTTP, netguard, OAuth1, Garmin flow (mock server), trackers, P&L
```

```bash
npm test              # unit and integration tests
```

```bash
npm run typecheck
```

```bash
tools/leak-test.sh    # network leak test in a namespace (Linux, needs user namespaces)
```

```bash
ANDROID_SERIAL=emulator-5554 node tools/android/leak-test.mjs android/app/build/outputs/apk/debug/app-x86_64-debug.apk
```

```bash
ANDROID_SERIAL=emulator-5554 node tools/android/e2e.mjs android/app/build/outputs/apk/debug/app-x86_64-debug.apk
```

The Android tests need an emulator with a Google APIs image (rootable, not Play Store).

**Keyboard:** Ctrl+1…5 screens · Ctrl+K check in · Ctrl+L lock · Ctrl+R sync · Ctrl+, security · ←/→ read a focused chart

**Design:** the Halo framework (Liquid Glass, filled cards, the orb as the only colourful element). **Built with** Electron, React, Vite, undici and the audited `@scure` libraries; **Tor** by the Tor Project.

### Known limits

- Garmin has no public API for individuals. The sign-in follows the Connect app (as the open-source `garth` library does) and is tested against a local mock of that flow, not against a live account in this repo. Garmin can change it at any time.
- Hyperliquid's API serves only the last 10,000 fills (older positions show as partial) and its older account history comes in ~2-week steps. Spot tokens without a USDC market aren't valued. dYdX tracks subaccount 0 and has no position history, so it doesn't feed Edge or Rules.
- Bitcoin multisig keys (Ypub/Zpub) aren't supported. Solana's public RPC rate-limits shared Tor exits; Moodix paces and retries on fresh circuits, and long histories fill in over a few syncs.
- The Linux build bundles the system's Tor plus its libraries (glibc excluded); Windows and Android bundle the Tor Project's own builds (`tools/fetch-tor-windows.sh`, `tools/android/fetch-tor.sh`).
- The Windows build isn't code-signed, so SmartScreen warns on first start. It's tested under Wine (the leak test passes there in all three modes), not yet on a real Windows machine.

---

<p align="center"><sub>Moodix shows patterns in your own data. It isn't investment advice, and it never trades for you.</sub></p>
