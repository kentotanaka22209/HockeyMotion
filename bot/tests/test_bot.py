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
        # Only 3 slash commands are registered; the other 91 former
        # commands live in the button/select/modal UI menu.
        import register_commands
        names = [c["name"] for c in register_commands.COMMANDS]
        self.assertEqual(names, ["analyze", "help", "admin"])
        for name in ("mystats", "quiz", "plateau", "firstlast",
                     "variety", "percentile", "efficiency"):
            self.assertIn(name, register_commands.UI_ONLY_COMMANDS)
        self.assertEqual(len(register_commands.UI_ONLY_COMMANDS), 91)
        self.assertEqual(len(set(register_commands.UI_ONLY_COMMANDS)), 91)


class SecurityTest(unittest.TestCase):
    def test_discord_cdn_allowlist(self):
        import security
        self.assertTrue(security.is_discord_cdn_url(
            "https://cdn.discordapp.com/attachments/1/2/v.mp4?ex=abc"))
        self.assertTrue(security.is_discord_cdn_url(
            "https://media.discordapp.net/attachments/1/2/v.mp4"))
        for bad in ["https://evil.example.com/v.mp4",
                    "http://cdn.discordapp.com/v.mp4",
                    "https://cdn.discordapp.com.evil.com/v.mp4",
                    "https://169.254.169.254/latest/meta-data", "", "notaurl",
                    "https://cdn.discordapp.com:8443/v.mp4",
                    "https://user:pass@cdn.discordapp.com/v.mp4"]:
            self.assertFalse(security.is_discord_cdn_url(bad), bad)
        with self.assertRaises(ValueError):
            security.require_discord_cdn_url("https://evil.example.com/x")

    def test_youtube_allowlist(self):
        import security
        for good in ["https://www.youtube.com/watch?v=abc",
                     "https://youtu.be/abc", "https://m.youtube.com/watch?v=x"]:
            self.assertTrue(security.is_youtube_url(good), good)
        for bad in ["https://youtube.com.evil.com/watch?v=x",
                    "https://vimeo.com/123", "http://www.youtube.com/watch?v=x"]:
            self.assertFalse(security.is_youtube_url(bad), bad)

    def test_redact_scrubs_url_and_token(self):
        import security
        out = security.redact(
            "fail https://cdn.discordapp.com/a/v.mp4?ex=secret "
            "tok abcdefghijklmnopqrstuvwx.abcdef.abcdefghijklmnopqrstuvwxyz")
        self.assertNotIn("cdn.discordapp.com", out)
        self.assertNotIn("secret", out)
        self.assertIn("[url]", out)

    def test_duration_gate(self):
        import security
        with mock.patch.object(security, "probe_duration_sec", return_value=61.0):
            with self.assertRaises(ValueError):
                security.check_duration(Path("v.mp4"))
        with mock.patch.object(security, "probe_duration_sec", return_value=15.0):
            self.assertEqual(security.check_duration(Path("v.mp4")), 15.0)
        with mock.patch.object(security, "probe_duration_sec", return_value=None):
            self.assertIsNone(security.check_duration(Path("v.mp4")))


class WarpAndNormalizeTest(unittest.TestCase):
    def test_warp_detection(self):
        import pipeline
        self.assertTrue(pipeline.is_warp((100, 200), (500, 200), 1280))
        self.assertFalse(pipeline.is_warp((100, 200), (200, 210), 1280))
        self.assertFalse(pipeline.is_warp(None, (500, 200), 1280))

    def test_dtw_features_torso_normalized(self):
        # Same pose at 2x scale + offset must give identical features.
        import pipeline
        base = {k: [float(i), float(i * 2)] for i, k in
                enumerate(pipeline._FEATURE_KEYS)}
        base.update({"l_hip": [0.0, 0.0], "r_hip": [2.0, 0.0],
                     "l_shoulder": [0.0, -4.0], "r_shoulder": [2.0, -4.0]})
        scaled = {k: [v[0] * 2 + 100, v[1] * 2 + 50] for k, v in base.items()}
        a = pipeline._features({"frames": [{"pose_norm": base}]})
        b = pipeline._features({"frames": [{"pose_norm": scaled}]})
        self.assertTrue((abs(a - b) < 1e-9).all())


class CleanupPrivateTest(unittest.TestCase):
    def _chan(self, age_days, topic="owner:123", name="private-user-1234",
              last_age_days=None):
        from datetime import datetime, timedelta, timezone
        import cleanup_private as cp
        now = datetime(2026, 12, 25, tzinfo=timezone.utc)
        def snow(dt):
            ms = int(dt.timestamp() * 1000) - cp.DISCORD_EPOCH_MS
            return str(ms << 22)
        ch = {"id": snow(now - timedelta(days=age_days)), "name": name,
              "topic": topic, "last_message_id": None}
        if last_age_days is not None:
            ch["last_message_id"] = snow(now - timedelta(days=last_age_days))
        return ch, now

    def test_fresh_channel_kept(self):
        import cleanup_private as cp
        ch, now = self._chan(3)
        self.assertIsNone(cp.decide_action(ch, now))

    def test_idle_7d_warns_first_not_delete(self):
        import cleanup_private as cp
        ch, now = self._chan(10)
        self.assertEqual(cp.decide_action(ch, now), "warn")

    def test_warned_last_week_and_still_idle_deletes(self):
        import cleanup_private as cp
        ch, now = self._chan(20, topic="owner:123 cleanup-warned:2026-12-18")
        self.assertEqual(cp.decide_action(ch, now), "delete")

    def test_warned_recently_waits(self):
        import cleanup_private as cp
        ch, now = self._chan(20, topic="owner:123 cleanup-warned:2026-12-24")
        self.assertIsNone(cp.decide_action(ch, now))

    def test_activity_after_warning_clears(self):
        import cleanup_private as cp
        ch, now = self._chan(20, topic="owner:123 cleanup-warned:2026-12-18",
                             last_age_days=1)
        self.assertEqual(cp.decide_action(ch, now), "clear")

    def test_non_private_or_no_owner_untouched(self):
        import cleanup_private as cp
        ch, now = self._chan(60, name="general")
        self.assertIsNone(cp.decide_action(ch, now))
        ch, now = self._chan(60, topic="no owner here")
        self.assertIsNone(cp.decide_action(ch, now))

    def test_topic_stamp_roundtrip(self):
        from datetime import datetime, timezone
        import cleanup_private as cp
        now = datetime(2026, 12, 25, tzinfo=timezone.utc)
        stamped = cp.stamped_topic("owner:123 memo", now)
        self.assertIn("cleanup-warned:2026-12-25", stamped)
        self.assertEqual(cp.cleared_topic(stamped), "owner:123 memo")


class DrillVideoLinkTest(unittest.TestCase):
    def _doc(self, tech="stickhandling"):
        return {"meta": {"technique": tech},
                "scores": {"overall": 70, "axes": {
                    "stance": 80, "rom_power": 80, "vision": 40,
                    "tempo_release": 80, "stability": 80}},
                "summary": {}}

    def test_url_targets_weakest_axis(self):
        import drills
        url = drills.drill_video_url(self._doc())
        self.assertTrue(url.startswith(
            "https://www.youtube.com/results?search_query="))
        self.assertIn("head+up", url)  # vision weakest

    def test_drill_text_includes_link(self):
        import drills
        text = drills.drill_text(self._doc("wrist_shot"))
        self.assertIn("次のドリル動画を探す", text)
        self.assertIn("youtube.com/results", text)

    def test_unknown_technique_fallback(self):
        import drills
        self.assertIn("ice+hockey+training+drill",
                      drills.drill_video_url(self._doc("unknown")))


class SetProfileTest(unittest.TestCase):
    def test_payloads_within_limits(self):
        import set_profile
        payloads = set_profile.profile_payloads("x" * 500, "y" * 900)
        self.assertEqual(len(payloads["/users/@me"]["bio"]), 190)
        self.assertEqual(
            len(payloads["/applications/@me"]["description"]), 400)

    def test_dry_run_no_network(self):
        import set_profile
        with mock.patch.object(set_profile.requests, "patch") as patch:
            self.assertEqual(set_profile.main(["--dry-run"]), 0)
            patch.assert_not_called()


class LeaderboardCommandTest(unittest.TestCase):
    def test_registered(self):
        import register_commands
        self.assertIn("leaderboard", register_commands.UI_ONLY_COMMANDS)
        self.assertNotIn("leaderboard",
                         [c["name"] for c in register_commands.COMMANDS])


class QuizScoresTest(unittest.TestCase):
    def test_record_and_summarize(self):
        import tempfile
        import quiz_scores
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "quiz_scores.json"
            quiz_scores.record("u1", "q01", True, path)
            quiz_scores.record("u1", "q02", False, path)
            quiz_scores.record("u2", "q01", True, path)
            entries = quiz_scores.load(path)
            self.assertEqual(len(entries), 3)
            s = quiz_scores.summarize(entries, "u1")
            self.assertEqual(s, {"answered": 2, "correct": 1, "rate": 0.5})
            self.assertIsNone(quiz_scores.summarize(entries, "zzz")["rate"])

    def test_quiz_job_cli(self):
        import tempfile
        import quiz_job
        import quiz_scores
        with tempfile.TemporaryDirectory() as td:
            path = str(Path(td) / "quiz_scores.json")
            rc = quiz_job.main(["--user-id", "u1", "--quiz-id", "q01",
                                "--correct", "true", "--path", path])
            self.assertEqual(rc, 0)
            entries = quiz_scores.load(Path(path))
            self.assertEqual(entries[0]["correct"], True)
            self.assertEqual(quiz_job.main(["--path", path]), 1)


class HandAndCaptureTest(unittest.TestCase):
    def test_analyze_hand_option_registered(self):
        import register_commands
        analyze = next(c for c in register_commands.COMMANDS
                       if c["name"] == "analyze")
        hand = next(o for o in analyze["options"] if o["name"] == "hand")
        self.assertEqual([c["value"] for c in hand["choices"]],
                         ["right", "left"])

    def test_capture_memo_and_embed_field(self):
        import run_job
        result = {"detection_rate": 0.92, "detected": 92, "frame_count": 100,
                  "duration_sec": 5.5, "genre": "skate_handling",
                  "hand": "left", "mirror": False}
        memo = run_job.capture_memo(result)
        self.assertIn("検出率 92%", memo)
        self.assertIn("尺 約5.5秒", memo)
        self.assertIn("スケート+ハンドリング", memo)
        self.assertIn("左利き", memo)
        embed = run_job.result_embed(80, False, 75, "cues", "視野", memo)
        self.assertEqual(len(embed["fields"]), 4)
        self.assertIn("撮影条件", embed["fields"][3]["name"])
        # without capture the embed keeps the original 3 fields
        self.assertEqual(len(run_job.result_embed(
            80, False, 75, "cues", "視野")["fields"]), 3)


class WeeklyQuizLeaderboardTest(unittest.TestCase):
    def test_summary_includes_quiz_and_leaderboard(self):
        from datetime import datetime, timezone
        import weekly
        now = datetime(2026, 12, 25, tzinfo=timezone.utc)
        entries = [{"technique": "wrist_shot", "overall": 88,
                    "user_id": "a", "ts": "2026-12-24T00:00:00+00:00"},
                   {"technique": "wrist_shot", "overall": 95,
                    "user_id": "b", "ts": "2026-12-24T00:00:00+00:00"}]
        quiz = [{"user_id": "a", "quiz_id": "q01", "correct": True,
                 "ts": "2026-12-24T00:00:00+00:00"},
                {"user_id": "a", "quiz_id": "q02", "correct": False,
                 "ts": "2026-12-24T00:00:00+00:00"},
                {"user_id": "b", "quiz_id": "q01", "correct": True,
                 "ts": "2026-12-01T00:00:00+00:00"}]  # last week: excluded
        text = weekly.summary_text(entries, now, quiz)
        self.assertIn("リーダーボード", text)
        self.assertIn("<@b> 95点", text)
        self.assertIn("今週のクイズ: 2問・正解1問", text)
        self.assertIn("クイズ最多正解: <@a> 1問", text)
        # no quiz data -> no quiz lines, still works
        self.assertNotIn("クイズ", weekly.summary_text(entries, now))


class FailedJobsRetryTest(unittest.TestCase):
    def test_record_prune_and_source_gate(self):
        import tempfile
        import failed_jobs
        self.assertFalse(failed_jobs.has_source(None))
        self.assertFalse(failed_jobs.has_source({"video_url": ""}))
        self.assertTrue(failed_jobs.has_source(
            {"video_url": "https://cdn.discordapp.com/a/v.mp4"}))
        self.assertTrue(failed_jobs.has_source(
            {"youtube_url": "https://youtu.be/x"}))
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "failed_jobs.json"
            for i in range(failed_jobs.MAX_ENTRIES + 5):
                entry = failed_jobs.record(
                    "analyze",
                    {"video_url": "https://cdn.discordapp.com/a/v.mp4",
                     "filename": "v.mp4", "drill": "skate", "mirror": True,
                     "unknown_key": "dropped"},
                    user_id="u1", path=path)
            entries = failed_jobs.load(path)
            self.assertEqual(len(entries), failed_jobs.MAX_ENTRIES)
            self.assertEqual(entries[-1]["id"], entry["id"])
            self.assertEqual(entries[-1]["source"]["drill"], "skate")
            self.assertNotIn("unknown_key", entries[-1]["source"])

    def test_low_detection_retry_button_only_with_source(self):
        import pipeline
        import run_job
        plain = run_job.low_detection_result(
            pipeline.LowDetectionError(10, 100), "clip.mp4")
        self.assertIsNone(plain["components"])
        self.assertIsNone(plain["_failed"])
        gated = run_job.low_detection_result(
            pipeline.LowDetectionError(10, 100), "clip.mp4",
            source={"video_url": "https://cdn.discordapp.com/a/v.mp4",
                    "filename": "v.mp4"},
            user_id="owner1")
        btn = gated["components"][0]["components"][0]
        self.assertIn("再試行", btn["label"])
        self.assertEqual(
            btn["custom_id"],
            f"result:retry:{gated['_failed']['id']}:owner1")
        self.assertIn("再試行ボタン", gated["embeds"][0]["description"])

    def test_pro_genre_option_registered(self):
        # /pro is UI-only now (stats modal); genre choices stay defined
        # for the modal normalization / analyze drill select.
        import register_commands
        self.assertIn("pro", register_commands.UI_ONLY_COMMANDS)
        self.assertEqual(
            [c["value"] for c in register_commands.GENRE_CHOICES
             if c["value"] != "auto"],
            ["skate", "handling", "skate_handling", "shooting", "passing"])


class RenderLayoutTest(unittest.TestCase):
    def _result(self):
        doc = {"meta": {"technique": "stickhandling",
                        "genre_label": "スケート+ハンドリング",
                        "video_width": 854, "video_height": 480},
               "scores": {"overall": 80, "axes": {
                   "stance": 90, "rom_power": 55, "vision": 70,
                   "tempo_release": 65, "stability": 85}},
               "summary": {"look_up_ratio": 0.8, "avg_knee_angle": 140,
                           "weight_transfer_vel": 1.2,
                           "top_hand_extension": 1.1,
                           "quick_release_ms": 600,
                           "release_head_up_ratio": 0.9,
                           "dribble_hz": 2.5, "puck_zone_width": 1.0},
               "frames": [{"t": i / 30, "pose_px": {}, "tracks_px": {}}
                          for i in range(90)],
               "events": [{"frame": 10, "label": "最深スタンス"},
                          {"frame": 45, "label": "最大リーチ"},
                          {"frame": 80, "label": ""}]}
        import numpy as np
        frames = [np.full((480, 854, 3), 40, dtype=np.uint8)
                  for _ in range(90)]
        return {"doc": doc, "pro_doc": doc, "frames_bgr": frames,
                "pro_video": Path("/nonexistent-pro.mp4"),
                "dtw_map": list(range(90))}

    def test_score_card_and_keyframe_sheet_render(self):
        import tempfile
        import render
        with tempfile.TemporaryDirectory() as td:
            card = render.score_card(self._result(), Path(td) / "s.png",
                                     {"overall": 88})
            from PIL import Image
            self.assertEqual(Image.open(card).size, (1200, 675))
            sheet = render.keyframe_sheet(self._result(),
                                          Path(td) / "k.png")
            # 3 columns x 420, header 54 + two 260px rows
            self.assertEqual(Image.open(sheet).size, (1260, 574))

    def test_fit_font_shrinks_long_title(self):
        import render
        from PIL import Image, ImageDraw
        d = ImageDraw.Draw(Image.new("RGB", (800, 100)))
        long_title = "HockeyMotion  スケート+ハンドリング / スティックハンドリング"
        font = render._fit_font(d, long_title, 400, 38)
        self.assertLessEqual(d.textlength(long_title, font=font), 400)


class UserSettingsDeleteTest(unittest.TestCase):
    def _seed(self, td):
        import json
        import failed_jobs
        import history
        import quiz_scores
        import user_settings
        data = Path(td)
        history.save([
            {"id": "h1", "user_id": "u1", "technique": "crossover",
             "overall": 80, "ts": "2026-12-24T00:00:00+00:00"},
            {"id": "h2", "user_id": "u2", "technique": "crossover",
             "overall": 90, "ts": "2026-12-24T00:00:00+00:00"},
            {"id": "h3", "user_id": None, "technique": "crossover",
             "overall": 70, "ts": "2026-12-24T00:00:00+00:00"},
        ], data / "history.json")
        quiz_scores.record("u1", "q01", True, data / "quiz_scores.json")
        quiz_scores.record("u2", "q01", False, data / "quiz_scores.json")
        failed_jobs.record("analyze", {"video_url": "https://x/v.mp4"},
                           user_id="u1", path=data / "failed_jobs.json")
        failed_jobs.record("analyze", {"video_url": "https://x/v.mp4"},
                           user_id="u2", path=data / "failed_jobs.json")
        settings = {"users": {}}
        user_settings.set_opt_out(settings, "u1", True)
        user_settings.set_opt_out(settings, "u2", False)
        user_settings.save(settings, data / "user_settings.json")
        return data

    def test_opt_out_default_and_toggle(self):
        import tempfile
        import user_data_job
        import user_settings
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "user_settings.json"
            self.assertFalse(user_settings.is_opted_out(
                user_settings.load(path), "u1"))  # default: listed
            user_data_job.set_leaderboard_opt_out("u1", True, path)
            settings = user_settings.load(path)
            self.assertTrue(user_settings.is_opted_out(settings, "u1"))
            self.assertEqual(user_settings.opted_out_ids(settings), {"u1"})
            # idempotent set (double tap / retry does not flip back)
            user_data_job.set_leaderboard_opt_out("u1", True, path)
            self.assertTrue(user_settings.is_opted_out(
                user_settings.load(path), "u1"))
            user_data_job.set_leaderboard_opt_out("u1", False, path)
            self.assertFalse(user_settings.is_opted_out(
                user_settings.load(path), "u1"))

    def test_delete_user_data_only_own_records(self):
        import tempfile
        import failed_jobs
        import history
        import quiz_scores
        import user_data_job
        import user_settings
        with tempfile.TemporaryDirectory() as td:
            data = self._seed(td)
            counts = user_data_job.delete_user_data(
                "u1", data / "history.json", data / "quiz_scores.json",
                data / "failed_jobs.json", data / "user_settings.json")
            self.assertEqual(counts, {"history": 1, "quiz_scores": 1,
                                      "failed_jobs": 1, "settings": 1})
            self.assertEqual(
                [e["id"] for e in history.load(data / "history.json")],
                ["h2", "h3"])  # other user + anonymous entries stay
            self.assertEqual(
                [e["user_id"] for e in quiz_scores.load(
                    data / "quiz_scores.json")], ["u2"])
            self.assertEqual(
                [e["user_id"] for e in failed_jobs.load(
                    data / "failed_jobs.json")], ["u2"])
            settings = user_settings.load(data / "user_settings.json")
            self.assertNotIn("u1", settings["users"])
            self.assertIn("u2", settings["users"])
            # second delete is a no-op
            counts = user_data_job.delete_user_data(
                "u1", data / "history.json", data / "quiz_scores.json",
                data / "failed_jobs.json", data / "user_settings.json")
            self.assertEqual(sum(counts.values()), 0)

    def test_user_data_job_cli(self):
        import tempfile
        import user_data_job
        import user_settings
        with tempfile.TemporaryDirectory() as td:
            rc = user_data_job.main([
                "--action", "set_leaderboard", "--user-id", "u1",
                "--leaderboard-opt-out", "true", "--data-dir", td])
            self.assertEqual(rc, 0)
            self.assertTrue(user_settings.is_opted_out(
                user_settings.load(Path(td) / "user_settings.json"), "u1"))
            self.assertEqual(user_data_job.main(["--data-dir", td]), 1)

    def test_weekly_leaderboard_excludes_opted_out(self):
        from datetime import datetime, timezone
        import weekly
        now = datetime(2026, 12, 25, tzinfo=timezone.utc)
        entries = [{"technique": "wrist_shot", "overall": 88,
                    "user_id": "a", "ts": "2026-12-24T00:00:00+00:00"},
                   {"technique": "wrist_shot", "overall": 95,
                    "user_id": "b", "ts": "2026-12-24T00:00:00+00:00"}]
        text = weekly.summary_text(entries, now, None, {"b"})
        self.assertIn("<@a> 88点", text)
        self.assertNotIn("<@b>", text)


class ProFallbackTest(unittest.TestCase):
    def test_load_pro_unregistered_cases(self):
        import json
        import tempfile
        import pipeline
        # registered built-in still loads
        doc, video = pipeline.load_pro("stickhandling")
        self.assertIsNotNone(doc)
        self.assertTrue(video.exists())
        with tempfile.TemporaryDirectory() as td:
            pro_dir = Path(td)
            # manifest without the template (admin deleted it)
            (pro_dir / "manifest.json").write_text(
                json.dumps({"templates": []}), encoding="utf-8")
            self.assertEqual(
                pipeline.load_pro("stickhandling", pro_dir), (None, None))
            # manifest lists it but local files are missing
            pro_id = pipeline.RULES["techniques"]["stickhandling"][
                "default_pro_id"]
            (pro_dir / "manifest.json").write_text(json.dumps(
                {"templates": [{"id": pro_id}]}), encoding="utf-8")
            self.assertEqual(
                pipeline.load_pro("stickhandling", pro_dir), (None, None))
            # no manifest at all
            (pro_dir / "manifest.json").unlink()
            self.assertEqual(
                pipeline.load_pro("stickhandling", pro_dir), (None, None))

    def test_render_score_only_without_pro(self):
        import tempfile
        import render
        result = RenderLayoutTest()._result()
        result["pro_doc"] = None
        result["pro_video"] = None
        result["pro_available"] = False
        with tempfile.TemporaryDirectory() as td:
            self.assertIsNone(render.compare_video(
                result, Path(td) / "c.mp4"))
            card = render.score_card(result, Path(td) / "s.png",
                                     {"overall": 88})
            from PIL import Image
            self.assertEqual(Image.open(card).size, (1200, 675))
            sheet = render.keyframe_sheet(result, Path(td) / "k.png")
            # mine-only: header 54 + one 260px row
            self.assertEqual(Image.open(sheet).size, (1260, 314))
        cues = render.coaching_cues(result, {"overall": 88})
        self.assertIn("プロ未登録のため単体解析", cues)
        self.assertNotIn("プロ比で大きな崩れなし", cues)

    def test_first_time_guide_gate(self):
        import run_job
        entries = [{"user_id": "u1"}, {"user_id": None}]
        self.assertTrue(run_job.is_first_user(entries, "new-user"))
        self.assertFalse(run_job.is_first_user(entries, "u1"))
        self.assertFalse(run_job.is_first_user(entries, ""))
        self.assertIn("3ステップ", run_job.FIRST_TIME_GUIDE)


class AccuracyTest(unittest.TestCase):
    """Zero-phase filter / shooting metrics / puck / perturbation."""

    def _synth(self, tech="stickhandling", bend_knees=True):
        import pipeline
        poses = [pipeline.B.synth_athletic_pose(i, 90, 854, 480, tech,
                                               "right")
                 for i in range(90)]
        if bend_knees:
            for p in poses:
                for side in ("l", "r"):
                    p[f"{side}_knee"][0] += 45  # athletic knee bend
        return poses

    def _score(self, poses, tracks=None, tech="stickhandling"):
        import numpy as np
        import pipeline
        frames = [np.full((480, 854, 3), 200, np.uint8) for _ in poses]
        tracks = tracks or pipeline.B.estimate_stick_and_puck(
            poses, frames, "ice_black", "right", 854, 480)
        spec = {"id": "t", "title": "t", "surface": "ice",
                "surface_preset": "ice_black", "technique": tech,
                "camera_angle": "front", "handedness": "right",
                "attribution": "t"}
        doc = pipeline.B.build_hymotion_json(
            spec, poses, [None] * len(poses), tracks, 854, 480, 30.0,
            pipeline.RULES)
        return doc, tracks

    def test_zero_phase_no_lag_and_denoises(self):
        import numpy as np
        import accuracy
        t = np.arange(90)
        clean = 200 + 80 * np.exp(-((t - 45) ** 2) / (2 * 6.0 ** 2))
        rng = np.random.default_rng(3)
        noisy = clean + rng.normal(0, 4, 90)
        sm = accuracy.zero_phase_filter(noisy, 30.0, 8.0)
        # Peak stays at the same frame (causal EMA would shift it).
        self.assertLessEqual(abs(int(np.argmax(sm))
                                 - int(np.argmax(clean))), 1)
        self.assertLess(float(np.std(sm - clean)),
                        float(np.std(noisy - clean)) * 0.75)

    def test_noise_perturbation_score_stable(self):
        import numpy as np
        import accuracy
        import pipeline
        poses = self._synth()
        base, tracks = self._score(poses)
        rng = np.random.default_rng(7)
        noisy = [{k: [v[0] + rng.normal(0, 2), v[1] + rng.normal(0, 2),
                      v[2]] for k, v in p.items()} for p in poses]
        refined = accuracy.refine_poses(noisy, pipeline.B.POSE_KEYS, 30.0)
        doc, _ = self._score(refined, tracks)
        self.assertLessEqual(
            abs(doc["scores"]["overall"] - base["scores"]["overall"]), 3)
        for axis in base["scores"]["axes"]:
            self.assertLessEqual(
                abs(doc["scores"]["axes"][axis]
                    - base["scores"]["axes"][axis]), 5, axis)

    def test_straight_knees_drop_stance_axis(self):
        import copy
        poses = self._synth()
        base, tracks = self._score(poses)
        straight = copy.deepcopy(poses)
        for p in straight:
            for side in ("l", "r"):
                p[f"{side}_knee"][0] -= 45  # undo the bend
        doc, _ = self._score(straight, tracks)
        self.assertGreater(doc["summary"]["avg_knee_angle"],
                           base["summary"]["avg_knee_angle"] + 30)
        self.assertLess(doc["scores"]["axes"]["stance"],
                        base["scores"]["axes"]["stance"] - 20)

    def test_heel_foot_boot_length_clamped(self):
        import math
        import accuracy
        import pipeline
        poses = self._synth()
        # One frame: toe snaps far away (blade/ice misdetection).
        poses[45]["l_foot"] = [poses[45]["l_heel"][0] + 400,
                                poses[45]["l_heel"][1], 0.9]
        refined = accuracy.refine_poses(poses, pipeline.B.POSE_KEYS, 30.0)
        heel, foot = refined[45]["l_heel"], refined[45]["l_foot"]
        span = math.hypot(foot[0]-heel[0], foot[1]-heel[1])
        self.assertLess(span, 200)

    def test_low_confidence_landmark_interpolated(self):
        import accuracy
        import pipeline
        poses = self._synth()
        for i in range(40, 50):  # wrist occluded + garbage position
            poses[i]["r_wrist"] = [0.0, 0.0, 0.2]
        refined = accuracy.refine_poses(poses, pipeline.B.POSE_KEYS, 30.0)
        mid = refined[45]["r_wrist"]
        self.assertGreater(mid[0], 100)  # interpolated, not 0
        self.assertGreater(mid[1], 100)

    def test_edge_extrapolation_and_nonfinite_guard(self):
        import math
        import accuracy
        import pipeline
        poses = self._synth()
        # First 5 frames missing + one NaN landmark: edges should
        # extrapolate (not flat-hold at frame 5) and stay finite.
        raw = [None] * 5 + poses[5:]
        raw[20] = dict(raw[20]); raw[20]["r_wrist"] = [math.nan, 0.0, 0.9]
        refined = accuracy.refine_poses(raw, pipeline.B.POSE_KEYS, 30.0)
        for p in refined:
            for v in p.values():
                self.assertTrue(all(math.isfinite(x) for x in v))
        self.assertNotEqual(refined[0]["r_wrist"][:2],
                            refined[5]["r_wrist"][:2])

    def test_velocity_clamp_limits_teleport(self):
        import accuracy
        import pipeline
        poses = self._synth()
        # Sustained teleport of torso key (identity swap): steps in
        # refined output must stay body-scaled, not jump 600px.
        for i in range(60, len(poses)):
            poses[i]["nose"] = [poses[i]["nose"][0] + 600,
                                poses[i]["nose"][1], 0.95]
        refined = accuracy.refine_poses(poses, pipeline.B.POSE_KEYS, 30.0)
        steps = [abs(refined[i+1]["nose"][0] - refined[i]["nose"][0])
                 for i in range(len(refined)-1)]
        self.assertLess(max(steps), 120)

    def test_shooting_metrics_and_text(self):
        import numpy as np
        import accuracy
        import pipeline
        poses = self._synth("wrist_shot", bend_knees=False)
        frames = [np.full((480, 854, 3), 200, np.uint8) for _ in poses]
        tracks = pipeline.B.estimate_stick_and_puck(
            poses, frames, "ice_black", "right", 854, 480)
        m = accuracy.shooting_metrics(poses, tracks, 30.0, "right")
        self.assertIsNotNone(m)
        for key in ("release_time_ms", "weight_transfer_ratio",
                    "shaft_angle_release_deg", "follow_through_deg",
                    "peak_wrist_speed_tl_s",
                    "peak_wrist_speed_err_pct"):
            self.assertIn(key, m)
        self.assertGreater(m["peak_wrist_speed_tl_s"], 0)
        self.assertIn("シュート指標", accuracy.shooting_text(m))
        self.assertEqual(accuracy.shooting_text(None), "")

    def test_reliability_uses_mean_visibility(self):
        import accuracy
        self.assertEqual(accuracy.reliability_grade(
            0.99, 165, mean_visibility=0.4)["grade"], "低")
        self.assertEqual(accuracy.reliability_grade(
            0.99, 165, mean_visibility=0.8)["grade"], "高")
        self.assertIn("関節信頼度 80%", accuracy.reliability_grade(
            0.99, 165, mean_visibility=0.8)["label"])

    def test_puck_track_synthetic_and_blank_fallback(self):
        import cv2
        import numpy as np
        import accuracy
        poses = [self._synth()[45] for _ in range(60)]
        frames, tracks = [], []
        for i in range(60):
            x = 400 + i * 3
            f = np.full((480, 854, 3), 220, np.uint8)
            cv2.circle(f, (x, 400), 11, (10, 10, 10), -1)
            frames.append(f)
            tracks.append({
                "stick_top": [x - 60, 200, 0.8],
                "stick_mid": [x - 30, 300, 0.8],
                "blade_heel": [x - 15, 395, 0.8],
                "blade_toe": [x + 15, 398, 0.8],
                "puck": [x, 400, 0.6]})
        track = accuracy.detect_puck_track(frames, poses, tracks)
        self.assertIsNotNone(track)
        self.assertGreaterEqual(track["rate"], 0.8)
        self.assertAlmostEqual(track["points"][-1]["x"], 400 + 59 * 3,
                               delta=6)
        blank = [np.full((480, 854, 3), 220, np.uint8) for _ in range(60)]
        self.assertIsNone(accuracy.detect_puck_track(blank, poses, tracks))

    def test_puck_candidate_area_plausibility(self):
        # A big dark blob (skate/shadow) right at the blade must not
        # outrank a puck-sized blob a bit farther away.
        import cv2
        import numpy as np
        import accuracy
        f = np.full((480, 854, 3), 220, np.uint8)
        cv2.circle(f, (400, 410), 19, (10, 10, 10), -1)   # skate-sized
        cv2.circle(f, (460, 410), 11, (10, 10, 10), -1)   # puck-sized
        cands = accuracy._dark_blob_candidates(f, 400, 400, 130, 150)
        self.assertGreaterEqual(len(cands), 2)
        self.assertAlmostEqual(float(cands[0][0][0]), 460, delta=4)

    def test_shooting_in_embed_and_history(self):
        import history
        import run_job
        embed = run_job.result_embed(80, False, None, "cues", "視野",
                                     shooting="リリース時間 300ms")
        names = [f["name"] for f in embed["fields"]]
        self.assertIn("🥅 シュート指標", names)
        doc = {"meta": {"technique": "wrist_shot", "genre": "shooting"},
               "scores": {"overall": 80, "axes": {}},
               "summary": {},
               "shooting": {"release_time_ms": 300}}
        entry = history.make_entry(doc, user_id="u1")
        self.assertEqual(entry["shooting"]["release_time_ms"], 300)


class ProSelectionUxTest(unittest.TestCase):
    def test_analyze_pro_options_registered(self):
        import register_commands
        analyze = next(c for c in register_commands.COMMANDS
                       if c["name"] == "analyze")
        opts = {o["name"]: o for o in analyze["options"]}
        self.assertEqual([c["value"] for c in opts["pro_mode"]["choices"]],
                         ["auto", "template", "custom"])
        self.assertIn("pro_handling_front",
                      [c["value"] for c in opts["pro_template"]["choices"]])
        self.assertEqual(opts["pro_video"]["type"], 11)  # attachment
        # drill stays optional (panel genre cache fills it in)
        self.assertFalse(opts["drill"]["required"])

    def test_load_pro_template_known_and_unknown(self):
        import pipeline
        doc, video, template = pipeline.load_pro_template(
            "pro_handling_front")
        self.assertIsNotNone(doc)
        self.assertTrue(video.exists())
        self.assertEqual(template["technique"], "stickhandling")
        doc, video, template = pipeline.load_pro_template("no_such_id")
        self.assertEqual((doc, video, template), (None, None, None))

    def test_result_components_pro_select_and_custom_button(self):
        import run_job
        rows = run_job.result_components(
            "entry1", "stickhandling", 80, "owner1",
            templates=[{"id": "pro_handling_front", "title": "ハンドリング"},
                       {"id": "pro_custom_x", "title": "外部",
                        "video_url": "https://example.com/v.mp4"}])
        self.assertEqual(len(rows), 3)
        select = rows[1]["components"][0]
        self.assertEqual(select["custom_id"], "result:pro:entry1:owner1")
        values = [o["value"] for o in select["options"]]
        self.assertEqual(values, ["auto", "template:pro_handling_front",
                                  "template:pro_custom_x", "custom"])
        self.assertIn("比較対象を変更", select["placeholder"])
        btn = rows[2]["components"][0]
        self.assertEqual(btn["custom_id"], "result:pro-custom:entry1:owner1")
        # same-technique templates come from the manifest by default
        defaults = run_job.pro_templates_for("stickhandling")
        self.assertTrue(any(t["id"] == "pro_handling_front"
                            for t in defaults))

    def test_source_and_capture_memo_carry_pro_selection(self):
        import argparse
        import run_job
        args = argparse.Namespace(
            video_url="https://cdn.discordapp.com/a/v.mp4",
            filename="v.mp4", youtube_url="", drill="handling",
            start="", end="", focus="center", hand="right", mirror=False,
            pro_mode="custom", pro_template="",
            pro_video_url="https://cdn.discordapp.com/a/pro.mp4",
            pro_filename="pro.mp4")
        source = run_job.source_from_args(args)
        self.assertEqual(source["pro_mode"], "custom")
        self.assertEqual(source["pro_video_url"],
                         "https://cdn.discordapp.com/a/pro.mp4")
        import failed_jobs
        entry = failed_jobs.make_entry("analyze", source, "u1")
        self.assertEqual(entry["source"]["pro_mode"], "custom")
        memo = run_job.capture_memo(
            {"detection_rate": 1.0, "detected": 10, "frame_count": 10,
             "genre": "handling", "hand": "right", "mirror": False,
             "pro_label": "自前プロ", "pro_available": True})
        self.assertIn("比較対象 自前プロ", memo)

    def test_panels_per_channel_no_genre_select_on_shared(self):
        import post_panels
        # reception panels: private button only, no genre select
        # (select lives inside the private channel)
        for kind in ("home", "form_inbox"):
            panel = post_panels.PANELS[kind]
            comps = [c for row in panel["components"]
                     for c in row["components"]]
            self.assertEqual([c["custom_id"] for c in comps
                              if c["type"] == 2][0], "panel:private")
            self.assertFalse(any(c["type"] == 3 for c in comps), kind)
            desc = panel["embeds"][0]["description"]
            self.assertIn("必須は動画だけ", desc)
        self.assertIn("受付専用",
                      post_panels.PANELS["form_inbox"]["embeds"][0]
                      ["description"])
        # other channels get their own guidance
        self.assertIn("プロ解説", post_panels.PANELS["match_iq"]["embeds"][0]
                      ["description"])
        self.assertIn("セレクト",
                      post_panels.PANELS["growth_log"]["embeds"][0]
                      ["description"])
        # growth_log: one select per record category, <=25 options
        rows = post_panels.PANELS["growth_log"]["components"]
        self.assertEqual(len(rows), 5)
        for row in rows:
            sel = row["components"][0]
            self.assertEqual(sel["type"], 3)
            self.assertTrue(sel["custom_id"].startswith("stats:run:"))
            self.assertLessEqual(len(sel["options"]), 25)
        # match_iq / admin panels are button entry points
        for kind in ("match_iq", "admin"):
            ids = [c["custom_id"]
                   for row in post_panels.PANELS[kind]["components"]
                   for c in row["components"]]
            self.assertTrue(ids, kind)
        self.assertIn("/admin", post_panels.PANELS["admin"]["embeds"][0]
                      ["description"])
        self.assertIs(post_panels.PANEL, post_panels.PANELS["form_inbox"])

    def test_verify_panel_button(self):
        import post_panels
        panel = post_panels.PANELS["verify"]
        comps = [c for row in panel["components"]
                 for c in row["components"]]
        self.assertEqual([c["custom_id"] for c in comps], ["panel:verify"])
        self.assertEqual(comps[0]["style"], 3)  # success (green)
        desc = panel["embeds"][0]["description"]
        self.assertIn("認証", desc)
        self.assertIn("全チャンネル", desc)

    def test_analyze_descriptions_beginner_friendly(self):
        import register_commands
        analyze = next(c for c in register_commands.COMMANDS
                       if c["name"] == "analyze")
        self.assertIn("必須は動画だけ", analyze["description"])
        opts = {o["name"]: o for o in analyze["options"]}
        self.assertIn("【必須】", opts["video"]["description"])
        for name in ("drill", "pro_mode", "pro_template", "pro_video",
                     "start", "end", "focus", "hand"):
            self.assertIn("【任意】", opts[name]["description"], name)
        for cmd in register_commands.COMMANDS:
            self.assertLessEqual(len(cmd["description"]), 100)
            for o in cmd.get("options", []):
                self.assertLessEqual(len(o["description"]), 100)

    def test_no_subcommand_options_mixed_into_analyze(self):
        # Regression: grade/records/improve (type 1 = subcommand) were
        # accidentally nested in /analyze options, making Discord reject
        # command registration with 400 (subcommands cannot be mixed with
        # regular options). They must exist only as top-level commands.
        import register_commands
        analyze = next(c for c in register_commands.COMMANDS
                       if c["name"] == "analyze")
        opt_names = [o["name"] for o in analyze["options"]]
        for name in ("grade", "records", "improve"):
            self.assertNotIn(name, opt_names)
        # No command may mix subcommand (type 1) options with others.
        for cmd in register_commands.COMMANDS:
            types = [o["type"] for o in cmd.get("options", [])]
            if 1 in types:
                self.assertTrue(all(t == 1 for t in types), cmd["name"])
        # grade/records/improve live in the UI menu, once each.
        for name in ("grade", "records", "improve"):
            self.assertEqual(
                register_commands.UI_ONLY_COMMANDS.count(name), 1, name)


class DownloadCapTest(unittest.TestCase):
    def _fake_resp(self, chunks, headers=None):
        resp = mock.MagicMock()
        resp.__enter__.return_value = resp
        resp.headers = headers or {}
        resp.iter_content.return_value = iter(chunks)
        resp.raise_for_status.return_value = None
        return resp

    def test_download_capped_ok(self):
        import tempfile
        import security
        with tempfile.TemporaryDirectory() as td:
            dst = Path(td) / "v.mp4"
            with mock.patch("requests.get",
                            return_value=self._fake_resp([b"ab", b"cd"])):
                security.download_capped(
                    "https://cdn.discordapp.com/a/v.mp4", dst, max_bytes=10)
            self.assertEqual(dst.read_bytes(), b"abcd")

    def test_download_capped_aborts_and_removes_partial(self):
        import tempfile
        import security
        with tempfile.TemporaryDirectory() as td:
            dst = Path(td) / "v.mp4"
            with mock.patch("requests.get",
                            return_value=self._fake_resp([b"12345", b"67890"])):
                with self.assertRaises(ValueError):
                    security.download_capped(
                        "https://cdn.discordapp.com/a/v.mp4", dst, max_bytes=8)
            self.assertFalse(dst.exists())

    def test_download_capped_rejects_declared_oversize(self):
        import tempfile
        import security
        with tempfile.TemporaryDirectory() as td:
            dst = Path(td) / "v.mp4"
            with mock.patch("requests.get", return_value=self._fake_resp(
                    [b"x"], {"Content-Length": "999999999"})):
                with self.assertRaises(ValueError):
                    security.download_capped(
                        "https://cdn.discordapp.com/a/v.mp4", dst, max_bytes=8)
            self.assertFalse(dst.exists())

    def test_redact_github_and_bearer_tokens(self):
        import security
        out = security.redact(
            "ghp_" + "A" * 36 + " Bot abcdefghijklmnopqrstuvwxyz.123456")
        self.assertNotIn("ghp_", out)
        self.assertNotIn("abcdefghijklmnopqrstuvwxyz", out)

    def test_redact_google_key_and_key_param(self):
        import security
        out = security.redact(
            "key AIza" + "B" * 35 + " api_key=secret123&x=1 token=abc")
        self.assertNotIn("AIza", out)
        self.assertNotIn("secret123", out)
        self.assertNotIn("token=abc", out)

    def test_redact_jwt_and_sk_key(self):
        import security
        jwt = "eyJ" + "a"*20 + "." + "b"*20 + "." + "c"*20
        out = security.redact(f"auth {jwt} key sk-" + "d"*30)
        self.assertNotIn("eyJ", out)
        self.assertNotIn("sk-", out)

class RedactMoreTokensTest(unittest.TestCase):
    def test_redact_shopify_square_discord_mfa(self):
        import security
        for raw in ("shpat_"+"a"*24, "sq0atp-"+"b"*22,
                    "mfa."+"c"*30):
            out = security.redact(f"leak {raw} end")
            self.assertNotIn(raw, out)
            self.assertIn("[token]", out)


class ReliabilityGradeTest(unittest.TestCase):
    def test_grades(self):
        import accuracy
        self.assertEqual(accuracy.reliability_grade(0.99, 165)["grade"], "高")
        self.assertEqual(accuracy.reliability_grade(0.8, 90)["grade"], "中")
        self.assertEqual(accuracy.reliability_grade(0.5, 165)["grade"], "低")
        self.assertEqual(accuracy.reliability_grade(0.99, 10)["grade"], "低")
        self.assertIn("パック追跡 42%",
                      accuracy.reliability_grade(0.99, 165, 0.42)["label"])


class JointAngleDtwTest(unittest.TestCase):
    def test_joint_angle(self):
        import pipeline
        self.assertAlmostEqual(
            pipeline._joint_angle([0, 1], [0, 0], [1, 0]), 90.0)
        self.assertAlmostEqual(
            pipeline._joint_angle([0, 1], [0, 0], [0, -1]), 180.0)
        self.assertEqual(pipeline._joint_angle([0, 0], [0, 0], [1, 0]), 180.0)

    def test_features_include_angles(self):
        import pipeline
        keys = pipeline._FEATURE_KEYS + ["l_elbow", "r_elbow"]
        frame = {"pose_norm": {k: [0.1 * i, 0.2] for i, k in enumerate(keys)}}
        feats = pipeline._features({"frames": [frame, frame]})
        self.assertEqual(feats.shape[1],
                         len(pipeline._FEATURE_KEYS) * 2 + 6)


class WorstFrameTest(unittest.TestCase):
    def test_worst_frame_finds_divergence(self):
        import pipeline
        keys = pipeline._FEATURE_KEYS + ["l_elbow", "r_elbow"]
        def doc(shift_at=None):
            frames = []
            for i in range(50):
                pn = {k: [0.05 * j, 0.1 * j] for j, k in enumerate(keys)}
                if shift_at is not None and abs(i - shift_at) <= 2:
                    pn["l_wrist"] = [2.0, 2.0]
                    pn["r_wrist"] = [-2.0, 2.0]
                frames.append({"pose_norm": pn})
            return {"frames": frames}
        wf = pipeline.worst_frame(doc(25), doc(), list(range(50)))
        self.assertLessEqual(abs(wf - 25), 3)
        self.assertEqual(pipeline.worst_frame({"frames": []}, doc(), []), 0)


class HumanizeErrorTest(unittest.TestCase):
    def test_messages(self):
        import security
        self.assertIn("期限", security.humanize_error(Exception("404 Not Found")))
        self.assertIn("通信", security.humanize_error(Exception("Read timed out")))
        self.assertIn("形式", security.humanize_error(Exception("ffmpeg invalid data")))
        self.assertIn("再試行", security.humanize_error(Exception("boom")))
        self.assertNotIn("boom", security.humanize_error(Exception("boom")))


class PersonalBestScopeTest(unittest.TestCase):
    def test_best_scoped_to_user(self):
        import history
        entries = [
            {"technique": "stickhandling", "overall": 99, "user_id": "other"},
            {"technique": "stickhandling", "overall": 80, "user_id": "me"},
            {"technique": "stickhandling", "overall": 95, "user_id": None},
        ]
        self.assertEqual(
            history.best(entries, "stickhandling", "me")["overall"], 80)
        self.assertEqual(
            history.best(entries, "stickhandling")["overall"], 99)

class ClassifyConfidenceTest(unittest.TestCase):
    def test_range(self):
        import pipeline
        poses=[{"l_hip":[100+i*5,200],"r_hip":[140+i*5,200],"l_ankle":[100,400],"r_ankle":[160,400],"l_wrist":[120,250],"r_wrist":[180,250]} for i in range(30)]
        tracks=[{"puck":[150+i*3,420]} for i in range(30)]
        tech,conf,runner=pipeline.classify_with_confidence(poses,tracks,640,480,30)
        self.assertIn(tech, pipeline.TECHNIQUES)
        self.assertTrue(0<=conf<=1)

class PoseCacheTest(unittest.TestCase):
    def test_roundtrip_and_key_mismatch(self):
        import pipeline, tempfile
        with tempfile.TemporaryDirectory() as td:
            cp = Path(td) / "c.json"
            poses = [{"nose": [1, 2, 0.9]}]
            pipeline.save_pose_cache(cp, "k1", poses, [(100.0, 110.0)], 640, 480, 30.0, 1)
            hit = pipeline.load_pose_cache(cp, "k1")
            self.assertEqual(hit[0], poses); self.assertEqual(hit[5], 1)
            self.assertIsNone(pipeline.load_pose_cache(cp, "other"))

class ConfidenceBlendTest(unittest.TestCase):
    def test_low_confidence_smoothed_more(self):
        import accuracy
        raw=[]
        for i in range(60):
            jitter = 30 if i%2 else -30
            raw.append({"l_wrist":[100+jitter,100,0.55],"r_wrist":[100+jitter,100,0.95]})
        out=accuracy.refine_poses(raw,["l_wrist","r_wrist"],30.0)
        import statistics
        low=statistics.pstdev([p["l_wrist"][0] for p in out[5:-5]])
        high=statistics.pstdev([p["r_wrist"][0] for p in out[5:-5]])
        self.assertLess(low, high)

class PoseCachePruneTest(unittest.TestCase):
    def test_prune_keeps_newest(self):
        import pipeline, tempfile, os, time
        with tempfile.TemporaryDirectory() as td:
            for i in range(5):
                f=Path(td)/f"{i}.json"; f.write_text("{}")
                os.utime(f,(time.time()+i,)*2)
            pipeline.prune_pose_cache(Path(td), max_files=2)
            self.assertEqual(sorted(p.name for p in Path(td).glob("*.json")),["3.json","4.json"])

class TrendStatsTest(unittest.TestCase):
    def test_delta_and_streak(self):
        import weekly
        e=[{"ts":f"2026-12-{d:02d}T00:00:00+00:00","overall":s,"technique":"crossover"}
           for d,s in [(20,50),(21,55),(22,60),(23,70),(24,75),(25,80)]]
        st=weekly.trend_stats(e)
        self.assertEqual(st["delta"],20); self.assertEqual(st["streak_days"],6)
        self.assertEqual(st["best"],80)

class DailyQuizTest(unittest.TestCase):
    def test_deterministic_pick_and_buttons(self):
        import daily_quiz, json
        qs=json.loads((Path(daily_quiz.__file__).parent/"quiz.json").read_text(encoding="utf-8"))["questions"]
        q1=daily_quiz.pick_question(qs,"2026-12-26")
        self.assertEqual(q1,daily_quiz.pick_question(qs,"2026-12-26"))
        body=daily_quiz.payload(q1,"2026-12-26")
        ids=[c["custom_id"] for c in body["components"][0]["components"]]
        self.assertTrue(all(i.startswith(f"quiz:ans:{q1['id']}:") for i in ids))

class ProForumPanelTest(unittest.TestCase):
    def test_panel_exists(self):
        import post_panels
        panel=post_panels.PANELS["pro_forum"]
        self.assertIn("プロ動画フォーラム",panel["embeds"][0]["title"])
        ids=[c["custom_id"] for c in panel["components"][0]["components"]]
        self.assertIn("help:pro",ids)

class NoMentionsTest(unittest.TestCase):
    def test_constant(self):
        from security import NO_MENTIONS
        self.assertEqual(NO_MENTIONS, {"parse": []})

class AdminValidationTest(unittest.TestCase):
    def test_rejects_non_https_and_mention_title(self):
        import admin_job
        m = {"templates": []}
        ok, _ = admin_job.add_template(m, {"title": "@everyone x",
            "url": "javascript:alert(1)", "genre": "skate"})
        self.assertFalse(ok)
        ok, _ = admin_job.add_template(m, {"title": "@everyone x",
            "url": "https://example.com/v.mp4", "genre": "skate"})
        self.assertTrue(ok)
        self.assertNotIn("@everyone", m["templates"][0]["title"])

class ReliabilityMarginTest(unittest.TestCase):
    def test_margin_widens_with_poor_detection(self):
        import accuracy
        self.assertEqual(accuracy.reliability_grade(0.95, 120)["score_margin"], 3)
        self.assertEqual(accuracy.reliability_grade(0.5, 20)["score_margin"], 12)

class SafeNameTest(unittest.TestCase):
    def test_caps_and_strips(self):
        import run_job
        self.assertEqual(run_job.safe_name("../../etc/passwd"), "passwd.mp4")
        self.assertLessEqual(len(run_job.safe_name("a" * 300 + ".mp4")), 71)
        self.assertEqual(run_job.safe_name(".hidden"), "hidden.mp4")


class TestTags(unittest.TestCase):
    def test_parse_tags_caps_and_sanitizes(self):
        import history as hist
        self.assertEqual(hist.parse_tags("#試合前, 膝 <@123>"), ["試合前", "膝", "123"])
        self.assertEqual(len(hist.parse_tags(" ".join(f"t{i}" for i in range(20)))), 8)


class TestWeeklyInsights(unittest.TestCase):
    def test_week_over_week_and_weak_axis(self):
        import weekly
        from datetime import datetime, timezone, timedelta
        now = datetime(2026, 12, 27, tzinfo=timezone.utc)
        def e(days, score, tags=None):
            return {"ts": (now - timedelta(days=days)).isoformat(),
                    "technique": "crossover", "overall": score,
                    "axes": {"stance": 80, "vision": 40}, "tags": tags or []}
        lines = weekly.weekly_insights([e(1, 80, ["試合前"]), e(10, 60)], now)
        text = "\n".join(lines)
        self.assertIn("+20点", text); self.assertIn("視野", text)
        self.assertIn("#試合前×1", text)


class TestHistoryValidation(unittest.TestCase):
    def test_malformed_rows_dropped(self):
        import history as hist, json, tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "h.json"
            p.write_text(json.dumps({"entries": [
                {"ts": "2026-12-01T00:00:00+00:00", "technique": "crossover", "overall": "80"},
                {"technique": "crossover", "overall": 90},
                "junk", {"ts": "x", "technique": "crossover", "overall": "bad"},
            ]}))
            rows = hist.load(p)
            self.assertEqual(len(rows), 1); self.assertEqual(rows[0]["overall"], 80)

class ClassifyMarginTest(unittest.TestCase):
    def _poses(self, hip_move=0.0, puck_move=0.0):
        poses=[]; tracks=[]
        for i in range(60):
            x=320+hip_move*i; base={"nose":[x,100,0.9],"l_hip":[x-20,300,0.9],"r_hip":[x+20,300,0.9],
              "l_ankle":[x-30,500,0.9],"r_ankle":[x+30,500,0.9],
              "l_wrist":[x-40,350,0.9],"r_wrist":[x+40,350,0.9]}
            poses.append(base); tracks.append({"puck":[320+puck_move*i,520,0.9]})
        return poses,tracks
    def test_runner_up_is_real_second(self):
        import pipeline
        poses,tracks=self._poses(puck_move=6)
        tech,conf,runner=pipeline.classify_with_confidence(poses,tracks,640,720,30)
        self.assertNotEqual(tech,runner); self.assertIsNotNone(runner)
        self.assertGreaterEqual(conf,0.45); self.assertLessEqual(conf,0.95)
    def test_tie_low_confidence(self):
        import pipeline
        poses,tracks=self._poses()
        _,conf,_=pipeline.classify_with_confidence(poses,tracks,640,720,30,
            candidates=["wrist_shot","sweep_pass"])
        self.assertLess(conf,0.75)

class SpikeRejectionTest(unittest.TestCase):
    def test_single_frame_teleport_removed(self):
        import accuracy
        keys=["l_wrist"]
        raw=[{"l_wrist":[100.0+i,200.0,0.95]} for i in range(30)]
        raw[15]={"l_wrist":[500.0,200.0,0.95]}
        out=accuracy.refine_poses(raw,keys,30)
        self.assertLess(abs(out[15]["l_wrist"][0]-115),20)
    def test_small_subject_spike_removed(self):
        # Distant subject: torso ~40px, a 20px teleport is half a
        # torso and must be rejected (old fixed 25px floor kept it).
        import accuracy
        keys=["l_wrist","l_shoulder","r_shoulder","l_hip","r_hip"]
        raw=[]
        for i in range(30):
            raw.append({"l_wrist":[100.0+i,200.0,0.95],
                        "l_shoulder":[90.0,100.0,0.95],"r_shoulder":[110.0,100.0,0.95],
                        "l_hip":[95.0,140.0,0.95],"r_hip":[105.0,140.0,0.95]})
        raw[15]["l_wrist"]=[135.0,200.0,0.95]
        out=accuracy.refine_poses(raw,keys,30)
        self.assertLess(abs(out[15]["l_wrist"][0]-115),8)
    def test_two_frame_plateau_spike_removed(self):
        import accuracy
        raw=[{"l_wrist":[100.0+i,200.0,0.95]} for i in range(40)]
        raw[20]={"l_wrist":[400.0,200.0,0.95]}
        raw[21]={"l_wrist":[400.0,200.0,0.95]}
        out=accuracy.refine_poses(raw,["l_wrist"],30)
        self.assertLess(abs(out[20]["l_wrist"][0]-120),25)
        self.assertLess(abs(out[21]["l_wrist"][0]-121),25)
    def test_fast_real_motion_kept(self):
        import accuracy
        raw=[{"l_wrist":[100.0+8*i,200.0,0.95]} for i in range(30)]
        out=accuracy.refine_poses(raw,["l_wrist"],30)
        self.assertGreater(out[-1]["l_wrist"][0]-out[0]["l_wrist"][0],180)

class ClassifyHintTest(unittest.TestCase):
    def test_low_confidence_hint(self):
        import run_job
        h=run_job.classify_hint({"classify_confidence":0.5,"classify_runner_up":"crossover"})
        self.assertIn("クロスオーバー",h); self.assertIn("ジャンルを指定",h)
    def test_high_confidence_no_hint(self):
        import run_job
        self.assertEqual(run_job.classify_hint(
            {"classify_confidence":0.9,"classify_runner_up":"crossover"}),"")
        self.assertEqual(run_job.classify_hint({}),"")

class SecurityAudit6Test(unittest.TestCase):
    def test_safe_model_name(self):
        import security
        self.assertEqual(security.safe_model_name("gemini-2.5-flash"),"gemini-2.5-flash")
        self.assertEqual(security.safe_model_name("../../etc"),"gemini-2.5-flash")
        self.assertEqual(security.safe_model_name("a?key=x"),"gemini-2.5-flash")
        self.assertEqual(security.safe_model_name(None),"gemini-2.5-flash")
    def test_download_redirect_off_cdn_rejected(self):
        import security, tempfile
        from pathlib import Path
        class Resp:
            url="https://evil.example.com/x.mp4"; headers={}
            def __enter__(self): return self
            def __exit__(self,*a): pass
            def raise_for_status(self): pass
            def iter_content(self,n): yield b"x"
        with mock.patch.dict("sys.modules",{"requests":mock.Mock(
                get=lambda *a,**k: Resp())}):
            with self.assertRaises(ValueError):
                security.download_capped(
                    "https://cdn.discordapp.com/a.mp4",
                    Path(tempfile.mkdtemp())/"v.mp4")

class CommandConsistencyTest(unittest.TestCase):
    def test_registered_commands_wired_in_worker(self):
        # Every registered command must be handled by the Worker
        # (instant set, KNOWN_COMMANDS, or admin) so /goal-style
        # additions cannot ship as "未対応のコマンド".
        import register_commands, re
        from pathlib import Path
        worker = (Path(__file__).resolve().parents[2] /
                  "worker" / "index.js").read_text(encoding="utf-8")
        handled = set(re.findall(r'"([a-z]+)"', worker.split(
            "INSTANT_COMMANDS")[1].split("]")[0]))
        handled |= {"analyze", "iq", "match", "admin"}
        for cmd in register_commands.COMMANDS:
            self.assertIn(cmd["name"], handled, cmd["name"])
            self.assertLessEqual(len(cmd["description"]), 100)
            self.assertLessEqual(len(cmd.get("options", [])), 25)
    def test_new_commands_registered(self):
        import register_commands
        names = [c["name"] for c in register_commands.COMMANDS]
        self.assertEqual(names, ["analyze", "help", "admin"])
        for n in ("goal", "drill", "streak", "report", "checklist",
                  "badge", "today"):
            self.assertIn(n, register_commands.UI_ONLY_COMMANDS)


class HistorySanitizeTest(unittest.TestCase):
    def test_load_rejects_nonfinite_out_of_range_and_cleans_axes(self):
        import history, json, tempfile
        from pathlib import Path
        rows=[{"ts":"2026-12-26","technique":"crossover","overall":80,
               "axes":{"stance":120,"vision":"bad","tempo_release":50},
               "tags":"#試合前 @everyone"},
              {"ts":"2026-12-26","technique":"crossover","overall":999},
              {"ts":"2026-12-26","technique":"crossover","overall":True},
              {"ts":"2026-12-26","technique":"crossover","overall":float("nan")}]
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/"history.json"; path.write_text(json.dumps({"entries":rows}))
            loaded=history.load(path)
        self.assertEqual(len(loaded),1)
        self.assertEqual(loaded[0]["axes"],{"stance":100.0,"tempo_release":50.0})
        self.assertNotIn("@everyone",loaded[0]["tags"])


class CommandSurfaceConsistencyTest(unittest.TestCase):
    def test_next_consistency_in_help_panels_readme(self):
        # next/consistency are UI-menu items now: they must appear in
        # the Worker menu, the Python menu and the README category list.
        # post_panels builds its selects from UI_MENU, so check that
        # wiring instead of literal names.
        from pathlib import Path
        root=Path(__file__).resolve().parents[2]
        for rel in ("worker/index.js","bot/README.md",
                    "bot/register_commands.py"):
            text=(root/rel).read_text(encoding="utf-8")
            self.assertIn("next",text,rel)
            self.assertIn("consistency",text,rel)
        panels=(root/"bot/post_panels.py").read_text(encoding="utf-8")
        self.assertIn("UI_MENU",panels)
        self.assertIn("stats:run:",panels)


class DtwBandTest(unittest.TestCase):
    def _doc(self, xs):
        import pipeline
        keys = pipeline._FEATURE_KEYS + ["l_elbow", "r_elbow"]
        frames = []
        for x in xs:
            pn = {k: [0.0, 0.0] for k in keys}
            pn["l_hip"] = [-0.1, 0.0]; pn["r_hip"] = [0.1, 0.0]
            pn["l_shoulder"] = [-0.1, -1.0]; pn["r_shoulder"] = [0.1, -1.0]
            pn["l_wrist"] = [x, -0.5]; pn["r_wrist"] = [x, -0.5]
            frames.append({"pose_norm": pn})
        return {"frames": frames}

    def test_identical_sequences_zero_distance(self):
        import pipeline
        doc = self._doc([i / 10 for i in range(20)])
        amap, dist = pipeline.dtw_align(doc, doc)
        self.assertAlmostEqual(dist, 0.0, places=6)
        self.assertEqual(len(amap), 20)

    def test_band_blocks_pathological_warp(self):
        # Mine holds start pose 90% then jumps; pro moves steadily.
        # Banded DTW must not map early mine frames to late pro frames.
        import pipeline
        mine = self._doc([0.0] * 18 + [1.8, 1.9])
        pro = self._doc([i / 10 for i in range(20)])
        amap, dist = pipeline.dtw_align(mine, pro)
        self.assertLessEqual(amap[0], 6)  # within 25% band + slack
        self.assertTrue(all(b >= a for a, b in zip(amap, amap[1:])))

class RedactMoreTest(unittest.TestCase):
    def test_redact_aws_slack_pem_cookie(self):
        import security
        out = security.redact(
            "AKIA" + "A"*16 + " xoxb-" + "1"*12 +
            " -----BEGIN PRIVATE KEY-----abc-----END PRIVATE KEY-----"
            " Cookie: session=secretvalue")
        self.assertNotIn("AKIA", out)
        self.assertNotIn("xoxb-", out)
        self.assertNotIn("PRIVATE KEY", out)
        self.assertNotIn("secretvalue", out)

class JerkSpikeTest(unittest.TestCase):
    def test_isolated_acceleration_spike_removed(self):
        import accuracy
        keys=["l_wrist"]
        raw=[]
        for i in range(15):
            x=100.0+i*2
            if i==7: x+=80  # isolated snap
            raw.append({"l_wrist":[x,100.0,0.99]})
        out=accuracy.refine_poses(raw,keys,30.0)
        self.assertLess(abs(out[7]["l_wrist"][0]-(100+14)),20)

class EdgeSpikeTest(unittest.TestCase):
    def test_first_frame_snap_removed(self):
        import accuracy
        raw=[]
        for i in range(15):
            x=100.0+i*2
            if i==0: x+=120
            raw.append({"l_wrist":[x,100.0,0.99]})
        out=accuracy.refine_poses(raw,["l_wrist"],30.0)
        self.assertLess(abs(out[0]["l_wrist"][0]-100.0),25)

class RedactMoreTestB2(unittest.TestCase):
    def test_webhook_password_auth(self):
        import security
        out=security.redact("webhooks/123456/abcDEF123 password=hunter2 Authorization: Bot xyz")
        self.assertNotIn("abcDEF123",out); self.assertNotIn("hunter2",out); self.assertNotIn("xyz",out)

class RedactMore2Test(unittest.TestCase):
    def test_gitlab_npm_pypi_dsn(self):
        import security
        out=security.redact("glpat-"+"a"*25+" npm_"+"b"*36+" pypi-"+"c"*25+" postgres://u:p@host/db")
        for leak in ("glpat-","npm_","pypi-","u:p@host"):
            self.assertNotIn(leak,out)

class BoneLengthTest(unittest.TestCase):
    def test_stretched_forearm_pulled_back(self):
        import accuracy
        raw=[]
        for i in range(30):
            x=200.0 if i==15 else 140.0
            raw.append({"l_shoulder":[100.0,100.0,0.99],"l_elbow":[100.0,140.0,0.99],
                        "l_wrist":[x,140.0,0.99]})
        out=accuracy.refine_poses(raw,["l_shoulder","l_elbow","l_wrist"],30.0)
        import math
        d=math.hypot(out[15]["l_wrist"][0]-out[15]["l_elbow"][0],
                     out[15]["l_wrist"][1]-out[15]["l_elbow"][1])
        self.assertLess(d,75)  # median 40 -> cap 60 + smoothing slack

class CommandDefinitionAuditTest(unittest.TestCase):
    def test_discord_registration_rules(self):
        # Discord rejects the whole PUT (400) if any definition breaks
        # its schema, so validate every rule locally: name pattern,
        # no subcommand/group mixing, required-before-optional,
        # choice/option caps, and value bounds.
        import re
        import register_commands
        name_re = re.compile(r"^[a-z0-9_-]{1,32}$")
        seen = set()
        for cmd in register_commands.COMMANDS:
            self.assertRegex(cmd["name"], name_re)
            self.assertNotIn(cmd["name"], seen)
            seen.add(cmd["name"])
            self.assertEqual(cmd.get("type", 1), 1, cmd["name"])
            self.assertTrue(1 <= len(cmd["description"]) <= 100)
            opts = cmd.get("options", [])
            self.assertLessEqual(len(opts), 25, cmd["name"])
            types = [o["type"] for o in opts]
            # Subcommands (1) / groups (2) must never mix with leaf
            # options; this bot uses none at all.
            self.assertNotIn(1, types, cmd["name"])
            self.assertNotIn(2, types, cmd["name"])
            opt_names = [o["name"] for o in opts]
            self.assertEqual(len(opt_names), len(set(opt_names)),
                             cmd["name"])
            seen_optional = False
            for o in opts:
                self.assertRegex(o["name"], name_re)
                self.assertTrue(1 <= len(o["description"]) <= 100)
                if o.get("required"):
                    self.assertFalse(seen_optional,
                                     f"{cmd['name']}.{o['name']}")
                else:
                    seen_optional = True
                choices = o.get("choices", [])
                self.assertLessEqual(len(choices), 25)
                for c in choices:
                    self.assertTrue(1 <= len(c["name"]) <= 100)
                    self.assertTrue(1 <= len(str(c["value"])) <= 100)
                if "min_value" in o and "max_value" in o:
                    self.assertLessEqual(o["min_value"], o["max_value"])
                if "max_length" in o:
                    self.assertTrue(1 <= o["max_length"] <= 6000)
                if "min_length" in o and "max_length" in o:
                    self.assertLessEqual(o["min_length"],
                                         o["max_length"])

class ConfidenceSpikeTest(unittest.TestCase):
    def test_low_visibility_moderate_spike_removed(self):
        # 22px jump at vis 0.55: under the plain floor for a large
        # subject, but low visibility makes it a likely snap.
        import accuracy
        keys=["l_wrist","l_shoulder","r_shoulder","l_hip","r_hip"]
        raw=[]
        for i in range(30):
            raw.append({"l_wrist":[100.0+i,200.0,0.95],
                        "l_shoulder":[90.0,100.0,0.95],
                        "r_shoulder":[190.0,100.0,0.95],
                        "l_hip":[95.0,300.0,0.95],
                        "r_hip":[185.0,300.0,0.95]})
        raw[15]["l_wrist"]=[137.0,200.0,0.55]
        out=accuracy.refine_poses(raw,keys,30)
        self.assertLess(abs(out[15]["l_wrist"][0]-115),10)


class TorsoWidthTest(unittest.TestCase):
    def test_shoulder_swap_width_clamped(self):
        from bot import accuracy
        keys=["l_shoulder","r_shoulder","l_hip","r_hip"]
        raw=[]
        for i in range(30):
            raw.append({"l_shoulder":[90.0,100.0,0.95],
                        "r_shoulder":[190.0,100.0,0.95],
                        "l_hip":[95.0,300.0,0.95],
                        "r_hip":[185.0,300.0,0.95]})
        # sustained-ish widening frames (swap snap) at 14-16
        for i in (14,15,16):
            raw[i]["l_shoulder"]=[10.0,100.0,0.95]
            raw[i]["r_shoulder"]=[270.0,100.0,0.95]
        out=accuracy.refine_poses(raw,keys,30)
        w=abs(out[15]["r_shoulder"][0]-out[15]["l_shoulder"][0])
        self.assertLess(w,160)  # 260 -> clamped toward 1.45*100=145

class NeckConsistencyTest(unittest.TestCase):
    def test_nose_snap_pulled_to_boundary(self):
        import accuracy
        keys=["nose","l_shoulder","r_shoulder"]
        raw=[]
        for i in range(15):
            nose=[200.0,100.0,0.99]
            if i==7: nose=[200.0,-80.0,0.99]  # head snap far above
            raw.append({"nose":nose,"l_shoulder":[180.0,160.0,0.99],
                        "r_shoulder":[220.0,160.0,0.99]})
        out=accuracy.refine_poses(raw,keys,30.0)
        # median neck length 60px, boundary 90px above midpoint y=160
        self.assertGreater(out[7]["nose"][1],40.0)

class RedactMore2TestB2(unittest.TestCase):
    def test_redact_hf_stripe_twilio_sendgrid(self):
        import security
        out=security.redact("hf_"+"a"*24+" sk_live_"+"b"*24+" SK"+"0"*32+
                            " SG."+"c"*20+"."+"d"*20)
        for frag in ("hf_","sk_live","SK000","SG."):
            self.assertNotIn(frag,out)

class FootBoneLengthTest(unittest.TestCase):
    def test_stretched_foot_pulled_back(self):
        import accuracy, math
        raw=[]
        for i in range(30):
            x=320.0 if i==15 else 160.0
            raw.append({"l_ankle":[100.0,300.0,0.99],"l_foot":[x,300.0,0.99],
                        "l_heel":[90.0,305.0,0.99]})
        out=accuracy.refine_poses(raw,["l_ankle","l_foot","l_heel"],30.0)
        d=math.hypot(out[15]["l_foot"][0]-out[15]["l_ankle"][0],
                     out[15]["l_foot"][1]-out[15]["l_ankle"][1])
        self.assertLess(d,120)  # median 60 -> cap 90 + smoothing slack

class RedactAiKeysTest(unittest.TestCase):
    def test_anthropic_xai_openai_proj(self):
        import security
        out=security.redact("sk-ant-"+"a"*30+" xai-"+"b"*30+" sk-proj-"+"c"*30)
        for frag in ("sk-ant","xai-","sk-proj"):
            self.assertNotIn(frag,out)


class TorsoDiagonalTest(unittest.TestCase):
    def test_hip_snap_pulled_to_boundary(self):
        import accuracy, math
        keys=["l_shoulder","r_shoulder","l_hip","r_hip"]
        raw=[]
        for i in range(15):
            r_hip=[185.0,300.0,0.95]
            if i==7: r_hip=[185.0,700.0,0.95]
            raw.append({"l_shoulder":[90.0,100.0,0.95],"r_shoulder":[190.0,100.0,0.95],
                        "l_hip":[95.0,300.0,0.95],"r_hip":r_hip})
        out=accuracy.refine_poses(raw,keys,30.0)
        d=math.hypot(out[7]["r_hip"][0]-out[7]["l_shoulder"][0],
                     out[7]["r_hip"][1]-out[7]["l_shoulder"][1])
        self.assertLess(d,380)


class RedactTelegramNotionLinearTest(unittest.TestCase):
    def test_redact(self):
        import security
        out=security.redact("123456789:AA"+"a"*32+" secret_"+"b"*24+" lin_api_"+"c"*24)
        for frag in ("AAaaa","secret_","lin_api"):
            self.assertNotIn(frag,out)


class TorsoLengthTest(unittest.TestCase):
    def test_both_hips_snap_pulled_back(self):
        import accuracy, math
        keys=["l_shoulder","r_shoulder","l_hip","r_hip"]
        raw=[]
        for i in range(15):
            y=300.0 if i!=7 else 650.0  # both hips snap down together
            raw.append({"l_shoulder":[90.0,100.0,0.95],"r_shoulder":[190.0,100.0,0.95],
                        "l_hip":[95.0,y,0.95],"r_hip":[185.0,y,0.95]})
        out=accuracy.refine_poses(raw,keys,30.0)
        hip_y=0.5*(out[7]["l_hip"][1]+out[7]["r_hip"][1])
        self.assertLess(hip_y,430)  # boundary 100+1.4*200=380, smoothing slack
        self.assertAlmostEqual(out[7]["r_hip"][0]-out[7]["l_hip"][0],90,delta=15)


class RedactOAuthSupabaseTest(unittest.TestCase):
    def test_redact(self):
        import security
        out=security.redact("GOCSPX-"+"a"*24+" ya29."+"b"*24+" sbp_"+"c"*24
                            +" dop_v1_"+"d"*24+" EAACEdEose0cBA"+"e"*24)
        for frag in ("GOCSPX","ya29","sbp_","dop_v1","EAACEdEose0cBA"):
            self.assertNotIn(frag,out)


class SameSideTorsoTest(unittest.TestCase):
    def test_one_hip_snap_pulled_to_boundary(self):
        import accuracy, math
        keys=["l_shoulder","r_shoulder","l_hip","r_hip"]
        raw=[]
        for i in range(15):
            l_hip=[95.0,300.0,0.95]
            if i==7: l_hip=[95.0,620.0,0.95]  # one hip snaps down
            raw.append({"l_shoulder":[90.0,100.0,0.95],"r_shoulder":[190.0,100.0,0.95],
                        "l_hip":l_hip,"r_hip":[185.0,300.0,0.95]})
        out=accuracy.refine_poses(raw,keys,30.0)
        d=math.hypot(out[7]["l_hip"][0]-out[7]["l_shoulder"][0],
                     out[7]["l_hip"][1]-out[7]["l_shoulder"][1])
        self.assertLess(d,340)  # boundary 1.4*~200=280, smoothing slack


class RedactResendMailgunTest(unittest.TestCase):
    def test_redact(self):
        import security
        out=security.redact("re_"+"a"*24+" key-"+"0123456789abcdef"*2
                            +" pscale_tkn_"+"b"*24+" dp.st."+"c"*24
                            +" hvs."+"d"*24)
        for frag in ("re_aaa","key-0123","pscale","dp.st","hvs."):
            self.assertNotIn(frag,out)


class RedactFigmaReplicateTest(unittest.TestCase):
    def test_redact(self):
        import security
        out = security.redact("figd_" + "a" * 24 + " r8_" + "b" * 24
                              + " pplx-" + "c" * 24 + " gsk_" + "d" * 24)
        for frag in ("figd_", "r8_bbb", "pplx-", "gsk_"):
            self.assertNotIn(frag, out)


class HeadSegmentStretchTest(unittest.TestCase):
    def test_ear_snap_pulled_back(self):
        import accuracy, math
        keys=["nose","l_ear","r_ear","l_shoulder","r_shoulder","l_hip","r_hip"]
        raw=[]
        for i in range(15):
            ear=[70.0,80.0,0.95]
            if i==7: ear=[-200.0,80.0,0.95]  # ear snaps far away
            raw.append({"nose":[100.0,80.0,0.95],"l_ear":ear,
                        "r_ear":[130.0,80.0,0.95],
                        "l_shoulder":[90.0,100.0,0.95],"r_shoulder":[190.0,100.0,0.95],
                        "l_hip":[95.0,300.0,0.95],"r_hip":[185.0,300.0,0.95]})
        out=accuracy.refine_poses(raw,keys,30.0)
        d=math.hypot(out[7]["l_ear"][0]-out[7]["nose"][0],
                     out[7]["l_ear"][1]-out[7]["nose"][1])
        self.assertLess(d,90)  # boundary 1.8*30=54, smoothing slack


class RedactFireworksPineconeTest(unittest.TestCase):
    def test_redact(self):
        import security
        out = security.redact("fw_" + "a" * 24 + " pcsk_" + "b" * 24
                              + " lsv2_pt_" + "c" * 24 + " ak-" + "d" * 24)
        for frag in ("fw_aaa", "pcsk_", "lsv2_", "ak-ddd"):
            self.assertNotIn(frag, out)


class EyeSegmentStretchTest(unittest.TestCase):
    def test_eye_snap_pulled_back(self):
        import accuracy, math
        keys=["nose","l_eye","r_eye","l_shoulder","r_shoulder","l_hip","r_hip"]
        raw=[]
        for i in range(15):
            eye=[85.0,75.0,0.95]
            if i==7: eye=[-300.0,75.0,0.95]  # eye snaps far away
            raw.append({"nose":[100.0,80.0,0.95],"l_eye":eye,
                        "r_eye":[115.0,75.0,0.95],
                        "l_shoulder":[90.0,100.0,0.95],"r_shoulder":[190.0,100.0,0.95],
                        "l_hip":[95.0,300.0,0.95],"r_hip":[185.0,300.0,0.95]})
        out=accuracy.refine_poses(raw,keys,30.0)
        d=math.hypot(out[7]["l_eye"][0]-out[7]["r_eye"][0],
                     out[7]["l_eye"][1]-out[7]["r_eye"][1])
        self.assertLess(d,90)  # boundary 1.8*30=54, smoothing slack


class RedactCerebrasSentryTest(unittest.TestCase):
    def test_redact(self):
        import security
        out = security.redact("csk-" + "a" * 24 + " sntrys_" + "b" * 24
                              + " phx_" + "c" * 24 + " xaat-" + "d" * 24)
        for frag in ("csk-aaa", "sntrys_", "phx_", "xaat-"):
            self.assertNotIn(frag, out)


class WholeLimbStretchTest(unittest.TestCase):
    def test_arm_snap_together_pulled_back(self):
        import accuracy, math
        keys=["l_shoulder","l_elbow","l_wrist",
              "r_shoulder","l_hip","r_hip"]
        raw=[]
        for i in range(15):
            elbow=[90.0,200.0,0.95]; wrist=[90.0,300.0,0.95]
            if i==7:  # elbow+wrist snap together (stick / other player)
                elbow=[90.0,700.0,0.95]; wrist=[90.0,800.0,0.95]
            raw.append({"l_shoulder":[90.0,100.0,0.95],"l_elbow":elbow,
                        "l_wrist":wrist,"r_shoulder":[190.0,100.0,0.95],
                        "l_hip":[95.0,300.0,0.95],"r_hip":[185.0,300.0,0.95]})
        out=accuracy.refine_poses(raw,keys,30.0)
        d=math.hypot(out[7]["l_wrist"][0]-out[7]["l_shoulder"][0],
                     out[7]["l_wrist"][1]-out[7]["l_shoulder"][1])
        # straight-arm length 200 -> cap 260, smoothing slack
        self.assertLess(d,290)


class RedactOpenRouterVoyageTest(unittest.TestCase):
    def test_redact(self):
        import security
        out = security.redact("sk-or-v1-" + "a" * 24 + " pa-" + "b" * 24
                              + " jina_" + "c" * 24 + " tvly-" + "d" * 24)
        for frag in ("sk-or-", "pa-bbb", "jina_", "tvly-"):
            self.assertNotIn(frag, out)


class EarShoulderStretchTest(unittest.TestCase):
    def test_whole_head_snap_ears_pulled_back(self):
        import accuracy, math
        keys=["nose","l_ear","r_ear","l_shoulder","r_shoulder","l_hip","r_hip"]
        raw=[]
        for i in range(15):
            dx=-400.0 if i==7 else 0.0  # whole head snaps away
            raw.append({"nose":[140.0+dx,70.0,0.95],
                        "l_ear":[110.0+dx,75.0,0.95],
                        "r_ear":[170.0+dx,75.0,0.95],
                        "l_shoulder":[90.0,120.0,0.95],
                        "r_shoulder":[190.0,120.0,0.95],
                        "l_hip":[95.0,320.0,0.95],
                        "r_hip":[185.0,320.0,0.95]})
        out=accuracy.refine_poses(raw,keys,30.0)
        d=math.hypot(out[7]["l_ear"][0]-out[7]["l_shoulder"][0],
                     out[7]["l_ear"][1]-out[7]["l_shoulder"][1])
        # normal ear-shoulder ~49 -> cap ~79, smoothing slack
        self.assertLess(d,120)


class RedactCredUrlSlackConfigTest(unittest.TestCase):
    def test_redact(self):
        import security
        out = security.redact(
            "amqp://user:s3cretpass@mq.example.com/vhost "
            "ftp://admin:hunter2pass@files.example.com/x "
            "xoxe.xoxp-1-" + "a" * 24 + " sk_" + "0123456789abcdef" * 3)
        for frag in ("s3cretpass", "hunter2pass", "xoxe", "sk_0123"):
            self.assertNotIn(frag, out)


class EyeShoulderStretchTest(unittest.TestCase):
    def test_whole_head_snap_eyes_pulled_back(self):
        import accuracy, math
        keys=["nose","l_eye","r_eye","l_ear","r_ear",
              "l_shoulder","r_shoulder","l_hip","r_hip"]
        raw=[]
        for i in range(15):
            dx=-400.0 if i==7 else 0.0  # whole head snaps away
            raw.append({"nose":[140.0+dx,70.0,0.95],
                        "l_eye":[125.0+dx,68.0,0.95],
                        "r_eye":[155.0+dx,68.0,0.95],
                        "l_ear":[110.0+dx,75.0,0.95],
                        "r_ear":[170.0+dx,75.0,0.95],
                        "l_shoulder":[90.0,120.0,0.95],
                        "r_shoulder":[190.0,120.0,0.95],
                        "l_hip":[95.0,320.0,0.95],
                        "r_hip":[185.0,320.0,0.95]})
        out=accuracy.refine_poses(raw,keys,30.0)
        d=math.hypot(out[7]["l_eye"][0]-out[7]["l_shoulder"][0],
                     out[7]["l_eye"][1]-out[7]["l_shoulder"][1])
        # normal eye-shoulder ~62 -> cap ~100, smoothing slack
        self.assertLess(d,140)


class RedactDatabricksClerkTest(unittest.TestCase):
    def test_redact(self):
        import security
        out = security.redact(
            "dapi" + "0123456789abcdef" * 2 + " pk_live_" + "a" * 24
            + " rpa_" + "b" * 24 + " BSA" + "c" * 24)
        for frag in ("dapi0123", "pk_live_", "rpa_bbb", "BSAccc"):
            self.assertNotIn(frag, out)


class PuckAspectPenaltyTest(unittest.TestCase):
    def test_tall_boot_blob_does_not_outrank_puck(self):
        import accuracy, cv2, numpy as np
        f=np.full((800,1000,3),240,np.uint8)
        # Tall dark ellipse (boot-like) right at the search centre.
        cv2.ellipse(f,(400,400),(8,16),0,0,360,(10,10,10),-1)
        cv2.circle(f,(460,410),11,(10,10,10),-1)   # puck-sized
        cands=accuracy._dark_blob_candidates(f,400,400,130,150)
        self.assertTrue(cands)
        self.assertGreater(cands[0][0][0],430)


class RedactRenderFlyDockerTest(unittest.TestCase):
    def test_redact(self):
        import security
        out = security.redact(
            "rnd_" + "a" * 24 + " FlyV1 fm1_" + "b" * 24
            + " dckr_pat_" + "c" * 24 + " ops_eyJ" + "d" * 24)
        for frag in ("rnd_aaa", "FlyV1", "fm1_bbb", "dckr_pat_", "ops_eyJ"):
            self.assertNotIn(frag, out)


class ColabProTierTest(unittest.TestCase):
    """上位版 (tier=pro): Colab MCP client mocked, no network."""

    def _payload_blob(self, frames=3):
        import base64, gzip, json
        keys = ["nose", "l_eye", "r_eye", "l_ear", "r_ear",
                "l_shoulder", "r_shoulder", "l_elbow", "r_elbow",
                "l_wrist", "r_wrist", "l_hip", "r_hip", "l_knee",
                "r_knee", "l_ankle", "r_ankle", "l_heel", "r_heel",
                "l_foot", "r_foot"]
        pose = [[100.0 + i, 200.0, 0.9] for i in range(len(keys))]
        payload = {"poses": [pose] * frames, "pose_keys": keys,
                   "w": 1280, "h": 720, "fps": 30.0,
                   "detected": frames, "device": "cuda",
                   "mode": "balanced", "backend": "rtmpose-colab"}
        return base64.b64encode(gzip.compress(
            json.dumps(payload).encode())).decode()

    def _fake_client(self, execute_text=None, fail_execute=False):
        import colab_pro
        calls = []

        class FakeClient(colab_pro.ColabMCPClient):
            def __init__(self):
                self.calls = calls

            def call_tool(self, name, arguments=None, timeout=60):
                calls.append((name, arguments or {}))
                if name == "list_runtime_specs":
                    return {"structuredContent": {"runtimeSpecs": [
                        {"eligible": True, "key": {
                            "variant": "VARIANT_CPU",
                            "accelerator": "NONE",
                            "shape": "SHAPE_STANDARD"}},
                        {"eligible": True, "key": {
                            "variant": "VARIANT_GPU",
                            "accelerator": "T4",
                            "shape": "SHAPE_HIGHMEM"}},
                        {"eligible": True, "key": {
                            "variant": "VARIANT_GPU",
                            "accelerator": "T4",
                            "shape": "SHAPE_STANDARD"}}]}}
                if name == "list_runtimes":
                    return {"structuredContent": {"runtimes": []}}
                if name == "create_runtime":
                    return {"structuredContent":
                            {"name": "runtimes/rt-1"}}
                if name == "create_session":
                    return {"structuredContent": {"name":
                            "runtimes/rt-1/sessions/sess-1"}}
                if name == "execute_code":
                    if fail_execute:
                        raise colab_pro.ColabError("boom")
                    return {"content": [{"type": "text", "text":
                            "log\nHM_PRO_RESULT:" +
                            (execute_text or self_blob())}]}
                if name == "delete_runtime":
                    return {}
                raise AssertionError(name)

        def self_blob():
            return self._payload_blob()
        return FakeClient(), calls

    def test_unconfigured_raises_not_configured(self):
        import colab_pro
        self.assertFalse(colab_pro.configured({}))
        with self.assertRaises(colab_pro.ColabNotConfigured):
            colab_pro.fetch_access_token({})
        with self.assertRaises(colab_pro.ColabNotConfigured):
            colab_pro.extract_poses_colab(
                "https://cdn.discordapp.com/x.mp4", env={})

    def test_gpu_spec_preferred_and_cpu_never_chosen(self):
        import colab_pro
        value, _ = colab_pro.select_gpu_spec(
            {"structuredContent": {"runtimeSpecs": [
                {"eligible": True, "key": {"variant": "VARIANT_CPU",
                 "accelerator": "NONE", "shape": "SHAPE_STANDARD"}},
                {"eligible": False, "key": {"variant": "VARIANT_GPU",
                 "accelerator": "H100", "shape": "SHAPE_STANDARD"}},
                {"eligible": True, "key": {"variant": "VARIANT_GPU",
                 "accelerator": "T4", "shape": "SHAPE_STANDARD"}}]}})
        self.assertEqual(value["accelerator"], "T4")
        with self.assertRaises(colab_pro.ColabError):
            colab_pro.select_gpu_spec(
                {"structuredContent": {"specs": [{"id": "cpu"}]}})

    def test_extract_flow_and_runtime_deleted(self):
        import colab_pro
        client, calls = self._fake_client()
        out = colab_pro.extract_poses_colab(
            "https://cdn.discordapp.com/attachments/1/2/v.mp4",
            client=client)
        self.assertEqual(out["detected"], 3)
        self.assertEqual(out["device"], "cuda")
        self.assertIn("nose", out["poses"][0])
        names = [c[0] for c in calls]
        self.assertEqual(names, ["list_runtime_specs", "list_runtimes",
                                 "create_runtime", "create_session",
                                 "execute_code", "delete_runtime"])
        create_args = dict(calls)["create_runtime"]
        spec = create_args["runtime"]["runtimeSpec"]
        self.assertEqual(spec["accelerator"], "T4")
        self.assertEqual(spec["shape"], "SHAPE_STANDARD")
        self.assertEqual(dict(calls)["create_session"],
                         {"parent": "runtimes/rt-1"})
        self.assertEqual(dict(calls)["execute_code"]["session"],
                         "runtimes/rt-1/sessions/sess-1")
        self.assertIn("requestId", create_args)
        # Secrets never go to Colab: only the video URL + params.
        code = dict(calls)["execute_code"]["code"]
        self.assertIn("cdn.discordapp.com", code)
        self.assertNotIn("DISCORD_TOKEN", code)
        self.assertNotIn("COLAB_OAUTH", code)

    def test_runtime_deleted_even_when_execute_fails(self):
        import colab_pro
        client, calls = self._fake_client(fail_execute=True)
        with self.assertRaises(colab_pro.ColabError):
            colab_pro.extract_poses_colab(
                "https://cdn.discordapp.com/x.mp4", client=client)
        self.assertEqual(calls[-1][0], "delete_runtime")
        self.assertEqual(calls[-1][1], {"name": "runtimes/rt-1",
                                        "allowMissing": True})

    def test_parse_remote_result_rejects_garbage(self):
        import colab_pro
        with self.assertRaises(colab_pro.ColabError):
            colab_pro.parse_remote_result("no marker here")
        with self.assertRaises(colab_pro.ColabError):
            colab_pro.parse_remote_result("HM_PRO_RESULT:not-base64!!")

    def test_mcp_client_json_and_sse_and_error(self):
        import json as _json
        import colab_pro

        class Resp:
            def __init__(self, text, status=200, headers=None):
                self.text, self.status_code = text, status
                self.ok = status < 300
                self.headers = headers or {}

        seen = []

        def post(url, headers=None, json=None, timeout=None):
            seen.append((url, headers, json))
            if json["method"] == "initialize":
                return Resp(_json.dumps({"jsonrpc": "2.0", "id": 1,
                                         "result": {}}),
                            headers={"Mcp-Session-Id": "s-9"})
            if json["method"] == "notifications/initialized":
                return Resp("", status=202)
            return Resp("event: message\ndata: " + _json.dumps(
                {"jsonrpc": "2.0", "id": 2, "result": {
                    "content": [{"type": "text", "text": "ok"}]}}) + "\n")

        client = colab_pro.ColabMCPClient("tok", post=post)
        result = client.call_tool("list_runtimes", {})
        self.assertEqual(colab_pro.tool_text(result), "ok")
        # Session id from initialize is echoed on later calls.
        self.assertEqual(seen[-1][1].get("Mcp-Session-Id"), "s-9")
        self.assertEqual(seen[-1][1]["Authorization"], "Bearer tok")

        def post_err(url, headers=None, json=None, timeout=None):
            if json["method"] == "initialize":
                return Resp(_json.dumps({"result": {}}))
            if json["method"].startswith("notifications"):
                return Resp("", status=202)
            return Resp(_json.dumps({"error": {"message": "nope"}}))

        with self.assertRaises(colab_pro.ColabError):
            colab_pro.ColabMCPClient("tok", post=post_err).call_tool(
                "execute_code", {"code": "x"})

    def test_remote_code_embeds_only_params(self):
        import colab_pro
        code = colab_pro.build_remote_code(
            "https://cdn.discordapp.com/a/b.mp4?ex=1", start=1.5,
            end=9, mirror=True, focus="left")
        self.assertIn("cdn.discordapp.com", code)
        self.assertIn("rtmlib", code)
        self.assertIn("HM_PRO_RESULT:", code)
        compile(code, "<remote>", "exec")  # syntactically valid

    def test_pipeline_tier_fallback_unconfigured(self):
        # tier=pro without secrets/URL must not fail: standard tier
        # extraction is used and tier_fallback explains it. MediaPipe
        # is mocked out via extract_poses_cached.
        import pipeline
        from pathlib import Path
        import tempfile
        sample = (Path(__file__).resolve().parents[2] / "shared" /
                  "pro_library" / "pro_handling_front.mp4")
        if not sample.exists():
            self.skipTest("pro sample missing")
        real = pipeline.extract_poses_cached
        calls = {}

        def fake_cached(norm, focus, cache_path, key_override=None):
            calls["used"] = True
            return real(norm, focus, cache_path, key_override)

        with tempfile.TemporaryDirectory() as td, \
                mock.patch.dict(os.environ, {}, clear=False), \
                mock.patch.object(pipeline, "extract_poses_cached",
                                  fake_cached):
            for k in ("COLAB_OAUTH_CLIENT_ID",
                      "COLAB_OAUTH_CLIENT_SECRET",
                      "COLAB_OAUTH_REFRESH_TOKEN"):
                os.environ.pop(k, None)
            result = pipeline.analyze_video(
                sample, Path(td), tier="pro",
                colab_video_url="https://cdn.discordapp.com/x.mp4")
        self.assertEqual(result["tier"], "standard")
        self.assertEqual(result["tier_requested"], "pro")
        self.assertIn("未設定", result["tier_fallback"])
        self.assertEqual(result["doc"]["meta"]["tier"], "standard")
        self.assertTrue(calls.get("used"))

    def test_history_tier_roundtrip_and_legacy(self):
        import history as hist
        doc = {"meta": {"technique": "stickhandling", "genre": "handling",
                        "tier": "pro", "reliability": {"grade": "high"},
                        "detection_rate": 1.0},
               "scores": {"overall": 80, "axes": {"stance": 80}},
               "summary": {}, "shooting": None, "comparison": {}}
        self.assertEqual(hist.make_entry(doc)["tier"], "pro")
        doc["meta"].pop("tier")
        self.assertEqual(hist.make_entry(doc)["tier"], "standard")
        import json as _json, tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "h.json"
            p.write_text(_json.dumps({"entries": [
                {"ts": "2026-01-01", "technique": "crossover",
                 "overall": 70},
                {"ts": "2026-01-02", "technique": "crossover",
                 "overall": 71, "tier": "pro"},
                {"ts": "2026-01-03", "technique": "crossover",
                 "overall": 72, "tier": "bogus"}]}))
            tiers = [e["tier"] for e in hist.load(p)]
        self.assertEqual(tiers, ["standard", "pro", "standard"])

    def test_register_commands_tier_option(self):
        import register_commands
        analyze = next(c for c in register_commands.COMMANDS
                       if c["name"] == "analyze")
        tier = next(o for o in analyze["options"] if o["name"] == "tier")
        self.assertFalse(tier["required"])
        self.assertEqual([c["value"] for c in tier["choices"]],
                         ["standard", "pro"])

    def test_run_job_tier_wiring(self):
        import run_job
        args = run_job.parse_args(["--tier", "pro"])
        self.assertEqual(args.tier, "pro")
        self.assertEqual(run_job.source_from_args(args)["tier"], "pro")
        embed = run_job.result_embed(80, False, 75, "cues", "視野",
                                     tier="上位版（Colab GPU・RTMPose）")
        fields = {f["name"]: f["value"] for f in embed["fields"]}
        self.assertIn("上位版", fields["解析版"])
        memo = run_job.capture_memo(
            {"tier": "pro", "detection_rate": 1.0, "detected": 10,
             "frame_count": 10, "genre": "auto"})
        self.assertIn("上位版", memo)
        self.assertIn("直接比較できない", run_job.PRO_TIER_NOTE)

    def test_colab_auth_url_and_exchange(self):
        import colab_auth
        url = colab_auth.build_auth_url("cid", "http://127.0.0.1:9/",
                                        "state1")
        self.assertIn("access_type=offline", url)
        self.assertIn("colaboratory", url)
        self.assertIn("state=state1", url)

        class Resp:
            ok = True
            status_code = 200

            def json(self):
                return {"refresh_token": "rt", "access_token": "at"}

        out = colab_auth.exchange_code(
            "cid", "sec", "code", "http://127.0.0.1:9/",
            post=lambda *a, **k: Resp())
        self.assertEqual(out["refresh_token"], "rt")


class ButtonFirstUiTest(unittest.TestCase):
    # Fixed list of the pre-2026-12-27 registered commands (94).
    OLD_COMMANDS = [
        "analyze", "iq", "pb", "leaderboard", "pro", "admin", "help",
        "mystats", "quiz", "compare", "find", "goal", "drill", "streak",
        "report", "checklist", "badge", "today", "next", "consistency",
        "forecast", "axis", "plan", "warmup", "season", "milestone",
        "calendar", "export", "sessions", "peak", "volume", "recovery",
        "distribution", "weekday", "balance", "momentum", "hour", "grade",
        "records", "improve", "focus", "tags", "recent", "synergy", "gap",
        "range", "plateau", "firstlast", "variety", "percentile",
        "efficiency", "heatmap", "volatility", "bestday", "axisgap",
        "depth", "weekend", "ceiling", "peakwindow", "rhythm", "weaktrend",
        "drought", "sessionbest", "techgap", "quality", "coverage",
        "metrics", "genremix", "promix", "shooting", "handmix", "tagrate",
        "prouse", "detecttrend", "archive", "strongtrend", "techtrend",
        "conftrend", "topclips", "floortrend", "lowclips", "genretrend",
        "recentbest", "tagperf", "handperf", "mirrorperf", "voltrend",
        "consisttrend", "comeback", "outlier", "dormant", "climb", "voice",
        "match",
    ]

    def test_three_registered_and_91_in_ui(self):
        import register_commands
        self.assertEqual(
            [c["name"] for c in register_commands.COMMANDS],
            ["analyze", "help", "admin"])
        reachable = (set(register_commands.UI_ONLY_COMMANDS)
                     | {"analyze", "help", "admin"})
        self.assertEqual(reachable, set(self.OLD_COMMANDS))
        self.assertEqual(len(self.OLD_COMMANDS), 94)
        for key, (label, items) in register_commands.UI_MENU.items():
            self.assertLessEqual(len(items), 25, key)

    def test_worker_menu_matches_python_menu(self):
        import re
        import register_commands
        from pathlib import Path
        worker = (Path(__file__).resolve().parents[2] /
                  "worker" / "index.js").read_text(encoding="utf-8")
        block = worker.split("const STATS_CATEGORIES = {")[1] \
                      .split("\n};")[0]
        worker_names = re.findall(r'\["([a-z]+)",', block)
        menu_names = [n for _, items in register_commands.UI_MENU.values()
                      for n, _ in items]
        self.assertEqual(worker_names, menu_names)
        # iq/match modal buttons + analyze modal exist in the Worker
        for token in ('"panel:iq"', '"panel:match"', '"modal:iq"',
                      '"modal:match"', '"modal:analyze"',
                      '"panel:analyze"', '"panel:records"'):
            self.assertIn(token, worker)
