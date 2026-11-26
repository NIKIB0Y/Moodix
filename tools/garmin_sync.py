#!/usr/bin/env python3
"""
Moodix · Garmin sync

Pulls daily wellness data from Garmin Connect and writes moodix-garmin.json,
which you then drop onto the Moodix window (or import from Data & settings).

It uses the community `garminconnect` library (unofficial; Garmin has no public
API for individuals). Your password is only used to log in. The library's OAuth
tokens are cached in ~/.garminconnect so later runs don't need the password.

    pip install garminconnect
    python tools/garmin_sync.py                  # last 120 days
    python tools/garmin_sync.py --days 365 --out ~/moodix-garmin.json

Credentials: GARMIN_EMAIL / GARMIN_PASSWORD environment variables, or you are
prompted. Re-running updates the file in place: days already fetched are kept,
and the most recent 3 days are refreshed (Garmin finalises them late).
"""
from __future__ import annotations

import argparse
import datetime as dt
import getpass
import json
import os
import sys
import time
from pathlib import Path
from typing import Any, Callable, Optional

Json = dict[str, Any]


# ---------------------------------------------------------------- transforms
# Pure functions: Garmin payload -> partial Moodix day. Missing fields are skipped.

def _num(v: Any) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _pos(v: Any) -> Optional[float]:
    n = _num(v)
    return n if n is not None and n > 0 else None


def _clean(d: Json) -> Json:
    return {k: (round(v, 2) if isinstance(v, float) else v) for k, v in d.items() if v is not None}


def from_stats(s: Optional[Json]) -> Json:
    """get_stats(date): the daily summary."""
    if not isinstance(s, dict):
        return {}
    mod, vig = _num(s.get("moderateIntensityMinutes")), _num(s.get("vigorousIntensityMinutes"))
    return _clean({
        "steps": _num(s.get("totalSteps")),
        "rhr": _pos(s.get("restingHeartRate")),
        "stress": _pos(s.get("averageStressLevel")),
        "bodyBattery": _num(s.get("bodyBatteryHighestValue")),
        "bodyBatteryLow": _num(s.get("bodyBatteryLowestValue")),
        "activeKcal": _num(s.get("activeKilocalories")),
        "intensityMin": (mod or 0) + 2 * (vig or 0) if (mod is not None or vig is not None) else None,
    })


def from_sleep(p: Optional[Json]) -> Json:
    """get_sleep_data(date): {'dailySleepDTO': {...}}."""
    if not isinstance(p, dict):
        return {}
    d = p.get("dailySleepDTO") if isinstance(p.get("dailySleepDTO"), dict) else p
    deep, light, rem, awake = (_num(d.get(k)) for k in ("deepSleepSeconds", "lightSleepSeconds", "remSleepSeconds", "awakeSleepSeconds"))
    total = _pos(d.get("sleepTimeSeconds"))
    if total is None and any(x is not None for x in (deep, light, rem)):
        total = (deep or 0) + (light or 0) + (rem or 0)
    if not total:
        return {}
    scores = d.get("sleepScores") if isinstance(d.get("sleepScores"), dict) else {}
    overall = scores.get("overall")
    score = _num(overall.get("value")) if isinstance(overall, dict) else _num(scores.get("overallScore"))
    h = lambda x: x / 3600 if x is not None else None  # noqa: E731
    return _clean({
        "sleepHours": total / 3600, "deepHours": h(deep), "lightHours": h(light), "remHours": h(rem), "awakeHours": h(awake),
        "sleepScore": score,
        "respiration": _pos(d.get("averageRespirationValue")) or _pos(d.get("averageRespiration")),
    })


def from_hrv(p: Optional[Json]) -> Json:
    """get_hrv_data(date): {'hrvSummary': {'lastNightAvg': ..}} or None on devices without HRV."""
    if not isinstance(p, dict):
        return {}
    s = p.get("hrvSummary") if isinstance(p.get("hrvSummary"), dict) else p
    return _clean({"hrv": _pos(s.get("lastNightAvg"))})


def from_readiness(p: Any) -> Json:
    """get_training_readiness(date): a list (one entry per update) or a dict."""
    items = p if isinstance(p, list) else [p] if isinstance(p, dict) else []
    scores = [_num(i.get("score")) for i in items if isinstance(i, dict)]
    scores = [s for s in scores if s is not None]
    return {"garminReadiness": scores[0]} if scores else {}


# ---------------------------------------------------------------- sync

FETCHERS: list[tuple[str, Callable[[Any], Json]]] = [
    ("get_stats", from_stats),
    ("get_sleep_data", from_sleep),
    ("get_hrv_data", from_hrv),
    ("get_training_readiness", from_readiness),
]


def fetch_day(client: Any, date: str, log: Callable[[str], None] = print) -> Json:
    day: Json = {"date": date}
    for method, transform in FETCHERS:
        fn = getattr(client, method, None)
        if fn is None:
            continue
        try:
            day.update(transform(fn(date)))
        except Exception as e:  # one failing endpoint shouldn't sink the day
            log(f"  {date} {method}: {type(e).__name__}")
    return day


def sync(client: Any, out: Path, days: int, today: Optional[dt.date] = None, refresh: int = 3,
         pause: float = 0.4, log: Callable[[str], None] = print) -> Json:
    today = today or dt.date.today()
    existing: dict[str, Json] = {}
    if out.exists():
        try:
            prev = json.loads(out.read_text())
            existing = {d["date"]: d for d in prev.get("days", []) if isinstance(d, dict) and "date" in d}
        except (json.JSONDecodeError, OSError):
            log(f"Couldn't read {out}, starting fresh.")
    fetched = 0
    for i in range(days - 1, -1, -1):
        date = (today - dt.timedelta(days=i)).isoformat()
        if date in existing and i >= refresh:
            continue
        day = fetch_day(client, date, log)
        if len(day) > 1:
            existing[date] = day
        fetched += 1
        if fetched % 10 == 0:
            log(f"  {fetched} days fetched…")
        if pause:
            time.sleep(pause)
    doc = {
        "moodix": 1,
        "source": "garmin-connect",
        "generated": dt.datetime.now().isoformat(timespec="seconds"),
        "days": [existing[k] for k in sorted(existing)],
    }
    tmp = out.with_suffix(out.suffix + ".tmp")
    tmp.write_text(json.dumps(doc, indent=1))
    tmp.replace(out)
    log(f"Wrote {len(doc['days'])} days to {out} ({fetched} fetched now).")
    return doc


def login(tokenstore: Path) -> Any:
    try:
        from garminconnect import Garmin  # type: ignore
    except ImportError:
        sys.exit("garminconnect isn't installed. Run: pip install garminconnect")
    try:
        g = Garmin()
        g.login(str(tokenstore))
        return g
    except Exception:
        pass  # no or expired tokens: log in with credentials
    email = os.environ.get("GARMIN_EMAIL") or input("Garmin email: ").strip()
    password = os.environ.get("GARMIN_PASSWORD") or getpass.getpass("Garmin password: ")
    g = Garmin(email=email, password=password, return_on_mfa=True)
    result, state = g.login()
    if result == "needs_mfa":
        g.resume_login(state, input("Garmin one-time code: ").strip())
    tokenstore.mkdir(parents=True, exist_ok=True)
    g.garth.dump(str(tokenstore))
    return g


def main(argv: Optional[list[str]] = None) -> None:
    ap = argparse.ArgumentParser(description="Sync Garmin wellness data for Moodix.")
    ap.add_argument("--days", type=int, default=120, help="how many days back (default 120)")
    ap.add_argument("--out", type=Path, default=Path("moodix-garmin.json"), help="output file")
    ap.add_argument("--tokens", type=Path, default=Path.home() / ".garminconnect", help="token cache folder")
    a = ap.parse_args(argv)
    client = login(a.tokens.expanduser())
    sync(client, a.out.expanduser(), max(1, a.days))


if __name__ == "__main__":
    main()
