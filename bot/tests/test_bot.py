"""Lightweight unit tests (no MediaPipe inference).

Run: python -m unittest discover -s bot/tests -v
CI installs only numpy/opencv/requests; pipeline import loads the
pro-library builder module but runs no detection.
"""
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


class DetectionGateTest(unittest.TestCase):
    def test_below_40_percent_raises(self):
        import pipeline
        with self.assertRaises(pipeline.LowDetectionError) as ctx:
            pipeline.check_detection_rate(39, 100)
        self.assertAlmostEqual(ctx.exception.rate, 0.39)

    def test_at_40_percent_passes(self):
        import pipeline
        self.assertEqual(pipeline.check_detection_rate(40, 100), 0.40)
        self.assertEqual(pipeline.check_detection_rate(165, 165), 1.0)

    def test_mirror_focus_swaps(self):
        import pipeline
        self.assertEqual(pipeline.mirror_focus("left"), "right")
        self.assertEqual(pipeline.mirror_focus("right"), "left")
        self.assertEqual(pipeline.mirror_focus("center"), "center")


class ResultEmbedTest(unittest.TestCase):
    def test_score_band_colors(self):
        import run_job
        self.assertEqual(run_job.score_band_color(90), run_job.COLOR_GREEN)
        self.assertEqual(run_job.score_band_color(75), run_job.COLOR_BLUE)
        self.assertEqual(run_job.score_band_color(55), run_job.COLOR_AMBER)
        self.assertEqual(run_job.score_band_color(30), run_job.COLOR_RED)
        self.assertEqual(run_job.score_band_color(60, is_pb=True),
                         run_job.COLOR_GREEN)

    def test_inline_three_fields(self):
        import run_job
        embed = run_job.result_embed(80, False, 75, "cues", "視野（60点）")
        self.assertEqual(len(embed["fields"]), 3)
        self.assertTrue(all(f["inline"] for f in embed["fields"]))
        self.assertIn("+5", embed["fields"][1]["value"])
        embed = run_job.result_embed(80, False, None, "cues", "視野")
        self.assertEqual(embed["fields"][1]["value"], "初記録")

    def test_low_detection_result_has_tips_no_files(self):
        import pipeline
        import run_job
        result = run_job.low_detection_result(
            pipeline.LowDetectionError(10, 100), "clip.mp4")
        self.assertEqual(result["files"], [])
        self.assertTrue(result["summary"]["gated"])
        self.assertIn("撮影のコツ", result["embeds"][0]["description"])


class _Resp:
    def __init__(self, status):
        self.status_code = status
        self.ok = 200 <= status < 300
        self.text = ""


class InteractionNotifyTest(unittest.TestCase):
    def test_expired_token_falls_back_to_channel_post(self):
        import interaction_notify as notify
        calls = []

        def fake_patch(url, **kw):
            calls.append(("patch", url))
            return _Resp(401)

        def fake_post(url, **kw):
            calls.append(("post", url))
            return _Resp(200)

        with mock.patch.dict(os.environ, {"DISCORD_TOKEN": "dummy"}), \
                mock.patch.object(notify.requests, "patch", fake_patch), \
                mock.patch.object(notify.requests, "post", fake_post):
            ok = notify.edit_original("app", "tok", "done", "chan123")
        self.assertTrue(ok)
        self.assertEqual([c[0] for c in calls], ["patch", "post"])
        self.assertIn("chan123", calls[1][1])

    def test_ok_edit_no_fallback(self):
        import interaction_notify as notify
        with mock.patch.object(notify.requests, "patch",
                               lambda url, **kw: _Resp(200)), \
                mock.patch.object(notify.requests, "post") as post:
            self.assertTrue(
                notify.edit_original("app", "tok", "done", "chan"))
            post.assert_not_called()


class HistorySourceTest(unittest.TestCase):
    def test_make_entry_keeps_source(self):
        import history
        doc = {"meta": {"technique": "stickhandling", "genre": "handling"},
               "scores": {"overall": 80, "axes": {}},
               "summary": {}}
        entry = history.make_entry(doc, user_id="1",
                                   source={"video_url": "https://x/v.mp4"})
        self.assertEqual(entry["source"]["video_url"], "https://x/v.mp4")


if __name__ == "__main__":
    unittest.main()


class QuizBankTest(unittest.TestCase):
    def test_quiz_bank_valid(self):
        import json
        path = Path(__file__).resolve().parent.parent / "quiz.json"
        questions = json.loads(path.read_text(encoding="utf-8"))["questions"]
        self.assertEqual(len(questions), 20)
        ids = [q["id"] for q in questions]
        self.assertEqual(len(set(ids)), 20)
        for q in questions:
            self.assertEqual(len(q["choices"]), 4, q["id"])
            self.assertIn(q["answer"], range(4), q["id"])
            self.assertTrue(q["question"] and q["explanation"], q["id"])


class GraphJobTest(unittest.TestCase):
    def test_user_entries_filter(self):
        import graph_job
        entries = [{"user_id": "a", "overall": 1},
                   {"user_id": "b", "overall": 2},
                   {"overall": 3}]
        self.assertEqual(len(graph_job.user_entries(entries, "a")), 1)
        self.assertEqual(graph_job.user_entries(entries, "zzz"), [])


class RegisterCommandsTest(unittest.TestCase):
    def test_new_commands_registered(self):
        import register_commands
        names = [c["name"] for c in register_commands.COMMANDS]
        for name in ("help", "mystats", "quiz"):
            self.assertIn(name, names)
