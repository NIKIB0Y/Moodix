# Moodix

**Know your state before you trade.** Moodix is a Linux desktop app that syncs your Garmin health data and your crypto accounts on its own, learns your personal baselines, turns each morning into one readiness "mood", and shows how your sleep, HRV and stress line up with your trading P&L.

Everything is encrypted with your password, everything stays on your computer, and with Tor on, nothing leaves the app except through Tor.

Design follows the Halo framework in `~/Claude/apple-design` (Liquid Glass, white canvas, filled cards, the orb as the only colorful UI element).

## Run it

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
tools/install-desktop.sh   # copies the AppImage to ~/.local/bin and adds a launcher entry
```

## What it does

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

## Security

**Encrypted vault.** All data (health, accounts, Garmin tokens, settings) is one file, `~/.config/Moodix/vault.mdxvault`:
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

## Project layout

```
electron/          preload (fixed list of IPC calls), dev launcher, bundled main.cjs
src/main/          main process: vault, netguard, http, socks, tor, garmin, oauth1, sync, accounts/*
src/core/          shared analytics: stats, baselines, readiness, trading, edge, portfolio, guardrails, insights, demo
src/importers/     Garmin export reader (also parses the live API responses), health CSV
src/store/         bridge to the main process (+ an in-memory dev stand-in for the browser), store, analytics
src/design/        halo.css + liquid-glass.css (vendored), glass.ts (Liquid Glass runtime for React), app.css
src/ui/            components, charts (hand-built SVG), screens
tools/             build-main, bundle-tor, leak-test, install-desktop
tests/             Vitest: vault, password, SOCKS, Tor-mode HTTP, netguard, OAuth1, Garmin flow (mock server), trackers, P&L
```

## Tests

```bash
npm test              # 73 unit/integration tests
```

```bash
npm run typecheck
```

```bash
tools/leak-test.sh    # network leak test in a namespace (Linux, needs user namespaces)
```

## Keyboard

Ctrl+1…5 screens · Ctrl+K check in · Ctrl+L lock · Ctrl+R sync · Ctrl+, security · ←/→ read a focused chart

## Known limits

- Garmin has no public API for individuals. The sign-in follows the Connect app (as the open-source `garth` library does) and is tested against a local mock of that flow, not against a live account in this repo. Garmin can change it at any time.
- Hyperliquid's API serves only the last 10,000 fills (older positions show as partial) and its older account history comes in ~2-week steps. Spot tokens without a USDC market aren't valued. dYdX tracks subaccount 0 and has no position history, so it doesn't feed Edge or Rules.
- Bitcoin multisig keys (Ypub/Zpub) aren't supported. Solana's public RPC rate-limits shared Tor exits; Moodix paces and retries on fresh circuits, and long histories fill in over a few syncs.
- The bundled Tor is the system build plus its libraries (glibc excluded); Windows will need the Tor Expert Bundle in `vendor/tor/win32-x64/`.
