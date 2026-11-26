# Moodix

**Know your state before you trade.** Moodix is a Linux desktop app that reads your Garmin health data, learns your personal baselines, turns each morning into one readiness "mood", and checks that against your own trading journal: which body states you trade well in, what today looks like based on similar past mornings, and whether rules you set would have saved you money.

It never connects to a broker and never places trades. Everything stays on your computer.

Design follows the Halo framework in `~/Claude/apple-design` (Liquid Glass, white canvas, filled cards, the orb as the only colorful UI element).

## Run it

```bash
npm install
```

```bash
npm run app        # dev: Vite + Electron with hot reload
```

```bash
npm run dist       # builds release/Moodix-<version>.AppImage
```

```bash
tools/install-desktop.sh   # copies the AppImage to ~/.local/bin and adds a launcher entry
```

First launch shows two choices: import your Garmin data, or explore 180 days of generated demo data. Importing real data replaces the demo so the two never mix.

## Getting your Garmin data in

Drop files anywhere on the window, or use **Import** (Ctrl+I). Moodix recognises records by their fields, not file names.

| Source | How |
|---|---|
| **Garmin account export** | Garmin Connect › Account › Data Management › *Export your data*. Garmin emails a ZIP within a few days. Drop the whole ZIP: Moodix reads only the wellness JSON in `DI_CONNECT` (daily summaries, sleep, HRV/health status, training readiness). |
| **Sync script** (daily use) | `pip install garminconnect`, then `python tools/garmin_sync.py --days 180`. It writes `moodix-garmin.json`; drop that in. Re-running refreshes only the last 3 days. Uses the community `garminconnect` library (Garmin has no public API for individuals). Your password is only used to log in; the library caches OAuth tokens in `~/.garminconnect`. Supports MFA codes. |
| **Health CSV** | Garmin Connect report exports (e.g. Sleep: Date, Score, Resting Heart Rate, Body Battery, HRV, Duration) or your own sheet with a date column. |

Metrics used: HRV (overnight avg), resting HR, sleep score, sleep duration and stages, all-day stress, Body Battery (high/low), steps, active calories, intensity minutes, respiration, Garmin training readiness.

## Getting your trades in

Any broker or platform CSV with a date and either a P&L column or entry and exit prices. Moodix guesses the columns and shows a mapping you can correct before importing. It handles `,` / `;` / tab delimiters, US and German number formats (`1,234.56`, `1.234,56`), `MM/DD` vs `DD.MM` dates, `(45.10)` negatives, and futures point values (ES, NQ, CL, GC, micros…) when it has to work P&L out from prices. Re-importing the same file doesn't duplicate trades. You can also log trades by hand (Ctrl+N).

## What it calculates

**Personal baselines.** Every metric is compared with *your own* previous 28 days (mean ± SD, the day itself excluded), never population norms.

**Moodix index (0–100)** blends four parts:

| Part | Weight | Built from |
|---|---|---|
| Recovery | 35% | HRV and resting HR as z-scores against your baseline |
| Sleep | 30% | Sleep score (60%) and duration vs 8 h (40%) |
| Stress | 15% | All-day stress, absolute and vs baseline |
| Energy | 20% | Morning Body Battery |

Missing parts are dropped and the weights renormalised. An optional pre-market check-in (Ctrl+K) nudges the index by at most ±6.

**Mood** is the index plus its shape: **Calm** (high, settled), **Energised** (high, charged, stress up), **Balanced**, **Stressed** (low with high stress), **Low** (low without stress, i.e. fatigue). The orb, the accent color and the sidebar light all follow it.

**Edge** joins each trading day with that morning's body state and shows:
- P&L, win rate and trades per day by morning mood and by your own readiness thirds
- Spearman correlation of every signal with daily P&L, with p-values in plain words ("likely real", "could be noise")
- The sleep line: the cut-point that best separates your good and bad days (each side ≥ 20% of days), with a Welch t-test
- **Today's edge:** the 15 past mornings most similar to today (standardised HRV, resting HR, sleep, stress, Body Battery and the index) and what you made on them, with standard error and your all-days average for comparison

**Journal** adds tilt detection: how much bigger your next trade is after a loss than after a win, how fast you re-enter, win rate after losses, fast-and-bigger re-entries (within 10 min at ≥ 1.3× size), and overtrading days.

**Rules** you set yourself: a daily loss limit that can shrink with readiness (100% at index 80+, 40% at 30 or below), a losing-streak stop, a trade cap on Stressed/Low days and a sleep minimum. Moodix shows today's status and **replays your journal with the rules on** to show what they would have changed.

These are patterns in your own history, not market predictions, and a correlation is not proof of cause. Nothing in the app is investment advice.

## Privacy

- Data lives in IndexedDB inside Electron's profile (`~/.config/Moodix`). Export/restore a JSON backup or erase everything from Data & settings.
- The packaged app makes no network requests with your data: strict Content-Security-Policy (`connect-src 'self'`), Inter is bundled, no analytics.
- The renderer is sandboxed with context isolation; the preload exposes only window controls (minimise, maximise, close). External links open in your browser; the window can't be navigated away. Camera, mic, location and notification permissions are denied.

## Project layout

```
electron/          main process (frameless window, Wayland/X11), preload, dev launcher
src/core/          analytics engine: stats, baselines, readiness, trading, edge, guardrails, insights, demo data
src/importers/     Garmin ZIP/JSON reader, CSV parser and column mapping
src/store/         IndexedDB persistence, app store, analytics provider
src/design/        halo.css + liquid-glass.css (vendored from apple-design), glass.ts (React port of the Liquid Glass runtime), app.css
src/ui/            components, charts (hand-built SVG), screens
tools/             garmin_sync.py, install-desktop.sh
tests/             Vitest (engine, importers) and unittest (sync script)
```

`src/design/halo.css` and `liquid-glass.css` are copies of the framework files with one change: the Google Fonts import is replaced by the bundled Inter. `glass.ts` ports the material parts of `liquid-glass.js` (refraction maps, specular light, touch light); the DOM-owning behaviours (tab bar, switch, slider, segmented, sheet) are React components using the same CSS. Real lensing renders because Electron is Chromium; Tauri on Linux would fall back to blur only.

Chart colors come from the Halo data-viz palette. The P&L green/red pairs and the sleep-stage ramp were checked with the dataviz palette validator for both themes (lightness band, color-blind separation, contrast). Every gain/loss also carries a sign, and the main charts have a table view.

## Tests

```bash
npm test           # 43 Vitest tests + 7 Python tests
```

```bash
npm run typecheck
```

## Keyboard

Ctrl+1…5 screens · Ctrl+K check in · Ctrl+N log trade · Ctrl+I import · Ctrl+, settings · ←/→ read a focused chart

## Known limits

- The Garmin export and API formats are undocumented and change. The importer is field-based to tolerate that, and is tested against representative shapes, not against every device's export.
- `tools/garmin_sync.py` is tested with a fake client; it hasn't been run against a live Garmin account in this repo.
- Statistics need history: baselines need about a week, Edge needs roughly 20–30 trading days that overlap your Garmin data.
