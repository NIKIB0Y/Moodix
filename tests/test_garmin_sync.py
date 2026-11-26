"""Tests for tools/garmin_sync.py with a fake Garmin client (no network, no garminconnect needed)."""
import datetime as dt
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import garmin_sync as gs  # noqa: E402


class FakeGarmin:
    def __init__(self, fail_hrv_on=None):
        self.calls = []
        self.fail_hrv_on = fail_hrv_on

    def get_stats(self, d):
        self.calls.append(("stats", d))
        return {"totalSteps": 9000, "restingHeartRate": 51, "averageStressLevel": 27, "bodyBatteryHighestValue": 84,
                "bodyBatteryLowestValue": 20, "activeKilocalories": 540, "moderateIntensityMinutes": 10, "vigorousIntensityMinutes": 15}

    def get_sleep_data(self, d):
        return {"dailySleepDTO": {"calendarDate": d, "sleepTimeSeconds": 27000, "deepSleepSeconds": 5400, "lightSleepSeconds": 15300,
                                  "remSleepSeconds": 6300, "awakeSleepSeconds": 600, "sleepScores": {"overall": {"value": 83}},
                                  "averageRespirationValue": 14.1}}

    def get_hrv_data(self, d):
        if d == self.fail_hrv_on:
            raise RuntimeError("boom")
        return {"hrvSummary": {"calendarDate": d, "lastNightAvg": 61, "weeklyAvg": 58}}

    def get_training_readiness(self, d):
        return [{"calendarDate": d, "score": 72, "level": "MODERATE"}]


class Transforms(unittest.TestCase):
    def test_stats(self):
        self.assertEqual(gs.from_stats(FakeGarmin().get_stats("x")), {
            "steps": 9000.0, "rhr": 51.0, "stress": 27.0, "bodyBattery": 84.0, "bodyBatteryLow": 20.0, "activeKcal": 540.0, "intensityMin": 40.0})

    def test_stress_sentinels_dropped(self):
        # Garmin uses -1 / -2 for "not enough data"
        self.assertNotIn("stress", gs.from_stats({"averageStressLevel": -1}))

    def test_sleep(self):
        s = gs.from_sleep(FakeGarmin().get_sleep_data("2026-11-25"))
        self.assertEqual(s["sleepHours"], 7.5)
        self.assertEqual(s["deepHours"], 1.5)
        self.assertEqual(s["sleepScore"], 83.0)
        self.assertEqual(s["respiration"], 14.1)

    def test_sleep_missing(self):
        self.assertEqual(gs.from_sleep({"dailySleepDTO": {"sleepTimeSeconds": None}}), {})
        self.assertEqual(gs.from_sleep(None), {})

    def test_hrv_and_readiness(self):
        self.assertEqual(gs.from_hrv({"hrvSummary": {"lastNightAvg": 61}}), {"hrv": 61.0})
        self.assertEqual(gs.from_hrv(None), {})
        self.assertEqual(gs.from_readiness([{"score": 72}, {"score": 60}]), {"garminReadiness": 72.0})
        self.assertEqual(gs.from_readiness([]), {})


class Sync(unittest.TestCase):
    def test_writes_moodix_file_and_survives_endpoint_errors(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "moodix-garmin.json"
            today = dt.date(2026, 11, 26)
            client = FakeGarmin(fail_hrv_on="2026-11-25")
            logs = []
            doc = gs.sync(client, out, days=5, today=today, pause=0, log=logs.append)
            self.assertEqual(doc["moodix"], 1)
            self.assertEqual([d["date"] for d in doc["days"]], ["2026-11-22", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26"])
            self.assertNotIn("hrv", doc["days"][3])
            self.assertEqual(doc["days"][4]["hrv"], 61.0)
            self.assertTrue(any("get_hrv_data" in l for l in logs))
            self.assertEqual(json.loads(out.read_text())["days"][0]["sleepScore"], 83.0)

    def test_incremental_refetches_only_recent_days(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "m.json"
            today = dt.date(2026, 11, 26)
            gs.sync(FakeGarmin(), out, days=10, today=today, pause=0, log=lambda _: None)
            c2 = FakeGarmin()
            gs.sync(c2, out, days=10, today=today, pause=0, log=lambda _: None)
            fetched = sorted({d for _, d in c2.calls})
            self.assertEqual(fetched, ["2026-11-24", "2026-11-25", "2026-11-26"])


if __name__ == "__main__":
    unittest.main()
