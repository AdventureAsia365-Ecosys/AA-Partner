"""Tests for .github/scripts/dev_watch.py (AA-1470). Run from the repo root:

    python3 -B -m unittest discover -s .github/scripts -p 'test_dev_watch.py'

Stdlib only; no network: the probe is replaced by a function and urlopen by a fake.
"""

from __future__ import annotations

import importlib.util
import io
import sys
import tempfile
import unittest
import urllib.error
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("dev_watch", HERE / "dev_watch.py")
w = importlib.util.module_from_spec(_spec)
sys.modules["dev_watch"] = w
_spec.loader.exec_module(w)

WEB = "https://lantern.example.test/healthz"
API = "https://lantern.example.test/crm/health"


class FakeResponse:
    def __init__(self, status: int):
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class TestProbe(unittest.TestCase):
    def run_probe(self, effect) -> str | None:
        with mock.patch.object(w.urllib.request, "urlopen", side_effect=effect):
            return w.probe(WEB, 1.0)

    def test_an_answer_below_500_is_up(self):
        self.assertIsNone(self.run_probe(lambda *a, **k: FakeResponse(200)))
        self.assertIsNone(self.run_probe(urllib.error.HTTPError(WEB, 404, "nf", {}, None)))
        self.assertIsNone(self.run_probe(urllib.error.HTTPError(WEB, 401, "auth", {}, None)))

    def test_a_5xx_or_no_answer_is_down(self):
        self.assertEqual(
            self.run_probe(urllib.error.HTTPError(WEB, 503, "unavailable", {}, None)),
            "503",
        )
        self.assertEqual(
            self.run_probe(urllib.error.URLError(ConnectionRefusedError())),
            "no-answer:ConnectionRefusedError",
        )
        self.assertEqual(self.run_probe(TimeoutError()), "no-answer:TimeoutError")


class TestWatch(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.log = Path(self.tmp.name) / "dev-watch.log"

    def tearDown(self):
        self.tmp.cleanup()

    def test_watch_logs_only_bad_answers_and_outage_reads_the_window(self):
        answers = iter([None, None, "503", None, "503", "no-answer:TimeoutError"])
        sleeps = []
        w.cmd_watch(
            [WEB, API],
            self.log,
            5.0,
            5.0,
            check=lambda url, t: next(answers),
            sleep=sleeps.append,
            rounds=3,
        )
        lines = self.log.read_text().splitlines()
        self.assertEqual(len(lines), 3)
        self.assertTrue(lines[0].endswith(f"{WEB} 503"))
        self.assertEqual(sleeps, [5.0, 5.0, 5.0])
        buf = io.StringIO()
        with redirect_stdout(buf):
            self.assertEqual(w.cmd_outage(self.log), 0)
        self.assertIn(f"{WEB}: 2 bad answer(s)", buf.getvalue())
        self.assertIn(f"{API}: 1 bad answer(s)", buf.getvalue())

    def test_no_bad_answer_means_no_outage(self):
        w.cmd_watch(
            [WEB],
            self.log,
            5.0,
            5.0,
            check=lambda url, t: None,
            sleep=lambda s: None,
            rounds=2,
        )
        self.assertFalse(self.log.exists())
        with redirect_stdout(io.StringIO()):
            self.assertEqual(w.cmd_outage(self.log), 1)

    def test_windows_skip_malformed_lines(self):
        text = "2026-12-21T03:14:30Z https://a.test/x 503\nbroken\n2026-12-21T03:15:10Z https://a.test/x 502\n"
        self.assertEqual(
            w.windows(text),
            {"https://a.test/x": ("2026-12-21T03:14:30Z", "2026-12-21T03:15:10Z", 2)},
        )

    def test_wait_healthy_stops_at_the_first_good_round(self):
        answers = iter(["503", None, None])
        sleeps = []
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = w.cmd_wait_healthy(
                [WEB],
                10,
                3.0,
                1.0,
                check=lambda u, t: next(answers),
                sleep=sleeps.append,
            )
        self.assertEqual(code, 0)
        self.assertEqual(sleeps, [3.0])
        self.assertIn("Dev answers again (round 2)", buf.getvalue())

    def test_wait_healthy_warns_when_the_wait_runs_out(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = w.cmd_wait_healthy([WEB], 2, 1.0, 1.0, check=lambda u, t: "502", sleep=lambda s: None)
        self.assertEqual(code, 0)
        self.assertIn("::warning::Dev still answers badly after 2 rounds", buf.getvalue())

    def test_main_refuses_a_plain_http_url(self):
        with redirect_stdout(io.StringIO()), mock.patch("sys.stderr", io.StringIO()):
            with self.assertRaises(SystemExit):
                w.main(
                    [
                        "wait-healthy",
                        "--url",
                        "http://lantern.example.test/",
                        "--attempts",
                        "1",
                    ]
                )

    def test_main_outage_on_a_missing_log(self):
        with redirect_stdout(io.StringIO()):
            self.assertEqual(w.main(["outage", "--log", str(self.log)]), 1)


if __name__ == "__main__":
    unittest.main()
