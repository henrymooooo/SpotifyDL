import json
import os
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from _support import TEST_ROOT  # noqa: F401

os.environ.setdefault("PROTOCOL_BUFFERS_PYTHON_IMPLEMENTATION", "python")

from onthespot import downloader, runtimedata, utils
from onthespot.api import spotify
from onthespot.basemodels import DownloadProfile, ItemStatus, QueueItem
from onthespot.otsconfig import config
from onthespot.runtimedata import (
    clear_cooldown,
    cooldown_lock,
    download_queue,
    download_queue_lock,
    get_cooldown_remaining,
    get_cooldown_state,
    pending,
    record_spotify_download,
    reset_spotify_cooldown,
    spotify_cooldown_state,
)

TRACK_METADATA = {
    "title": "Showdown",
    "artists": "Pendulum",
    "album_name": "Showdown",
    "length": 180000,
}


class MetadataDelayTests(unittest.TestCase):
    def test_disabled_lookups_do_not_sleep(self):
        track = {"id": "abc", "album": {"release_date": "2020"}, "artists": [{"name": "Artist"}]}
        with (
            patch.object(spotify, "spotify_get_auth_header", return_value={}),
            patch.object(spotify, "make_call", side_effect=[track, {}]) as request,
            patch.object(config, "get", side_effect=lambda k, default=None: {
                "metadata_separator": ", ", "fetch_extended_album_metadata": False, "fetch_genre_metadata": False,
                "fetch_audio_features": False, "fetch_track_credits": True, "api_request_delay": 1,
            }.get(k, default)),
            patch("time.sleep") as sleep,
        ):
            spotify.spotify_get_track_metadata(Mock(), "abc")
            self.assertEqual(request.call_count, 2)
            self.assertEqual(sleep.call_count, 2)


def queue_item(local_id: int, service: str) -> QueueItem:
    return QueueItem(
        local_id=local_id,
        item_service=service,
        item_type="track",
        item_id=f"id{local_id}",
        item_url=f"https://example.com/{local_id}",
        parent_category="track",
        item_status=ItemStatus.WAITING,
        download_profile=DownloadProfile(id="p1", name="test", format="mp3", bitrate=320),
    )


class SpotifyCooldownStateTests(unittest.TestCase):
    def setUp(self):
        reset_spotify_cooldown()

    def tearDown(self):
        reset_spotify_cooldown()

    def test_record_triggers_cooldown_on_threshold_and_clears_once(self):
        with (
            patch("onthespot.runtimedata.notification_hook") as notify_mock,
            patch("onthespot.runtimedata.websocket_event") as ws_mock,
        ):
            self.assertEqual(record_spotify_download(2, 1200), 0.0)
            self.assertFalse(get_cooldown_state()["active"])
            self.assertEqual(get_cooldown_state()["completed_in_batch"], 1)

            duration = record_spotify_download(2, 1200)
            self.assertEqual(duration, 1200.0)

            state = get_cooldown_state()
            self.assertTrue(state["active"])
            self.assertEqual(state["completed_in_batch"], 0)
            self.assertGreater(state["seconds_remaining"], 1190)
            self.assertIn("2 Spotify downloads", state["reason"])

            notify_mock.assert_called_once()
            ws_mock.assert_called_once()
            self.assertEqual(ws_mock.call_args.args[0], "COOLDOWN_UPDATE")

            self.assertTrue(clear_cooldown(notify=True))
            self.assertFalse(get_cooldown_state()["active"])
            self.assertFalse(clear_cooldown(notify=True))

    def test_diagnostics_endpoint_reports_active_cooldown(self):
        from fastapi.testclient import TestClient
        from onthespot.main import app

        client = TestClient(app)
        record_spotify_download(1, 1200)
        resp = client.get("/system/diagnostics")
        self.assertEqual(resp.status_code, 200)
        cooldown = resp.json()["cooldown"]
        self.assertTrue(cooldown["active"])
        self.assertGreater(cooldown["seconds_remaining"], 1190)
        self.assertIn("1 Spotify downloads", cooldown["reason"])


class SpotifyCooldownWorkerTests(unittest.TestCase):
    def setUp(self):
        reset_spotify_cooldown()
        self.root = Path(tempfile.mkdtemp(prefix="ots-cooldown-"))
        self.values = {
            "audio_download_path": str(self.root),
            "spotify_cooldown_after_downloads": 2,
            "spotify_cooldown_minutes": 20,
            "download_delay": 0,
            "download_delay_variance": 0,
        }
        real_get = config.get
        self.worker = downloader.DownloadWorker()
        while not pending.empty():
            pending.get_nowait()
        with download_queue_lock:
            download_queue.clear()

        def fake_download(item, metadata, service, item_type, item_id, token, temp_path):
            Path(temp_path + ".mp3").write_bytes(b"audio")
            return ".mp3", 320, []

        def fake_finalize(item, metadata, service, item_type, item_id, token, final_path, *_args):
            out = final_path + ".mp3"
            Path(out).parent.mkdir(parents=True, exist_ok=True)
            Path(out).write_bytes(b"final")
            item.file_path = out
            return 320, out

        for patcher in (
            patch.object(
                config,
                "get",
                side_effect=lambda key, default=None: self.values[key] if key in self.values else real_get(key, default),
            ),
            patch.object(downloader, "get_account_token", return_value=object()),
            patch.object(downloader, "get_metadata_function", return_value=lambda *_: TRACK_METADATA),
            patch.object(downloader, "format_item_path", side_effect=lambda item, _meta: f"Track-{item.local_id}"),
            patch.object(downloader, "remember_item"),
            patch.object(self.worker, "_download", side_effect=fake_download),
            patch.object(self.worker, "_finalize_audio", side_effect=fake_finalize),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def tearDown(self):
        reset_spotify_cooldown()

    def test_desktop_restore_is_paused_and_keeps_queue_order(self):
        import importlib.util

        path = Path(__file__).resolve().parents[2] / "desktop" / "server.py"
        spec = importlib.util.spec_from_file_location("desktop_server", path)
        server = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, {"LOCALAPPDATA": str(self.root)}):
            spec.loader.exec_module(server)
        server.snapshot = self.root / "queue.json"
        self.addCleanup(runtimedata.download_paused.clear)
        self.addCleanup(download_queue.clear)
        self.addCleanup(pending.replace_items, [])
        done = queue_item(4, "spotify")
        done.item_status = ItemStatus.DOWNLOADED
        download_queue[4] = done
        pending.put_nowait(queue_item(7, "spotify"))
        pending.put_nowait(queue_item(5, "spotify"))
        server.save()
        download_queue.clear()
        pending.replace_items([])
        with patch.object(utils, "local_id_counter"):
            server.restore()
            self.assertEqual(next(utils.local_id_counter), 8)
        self.assertTrue(runtimedata.download_paused.is_set())
        self.assertEqual(download_queue[4].item_status, ItemStatus.DOWNLOADED)
        self.assertEqual([item.local_id for item in pending], [7, 5])

    def test_overall_queue_counts_pending_once_and_estimates_successful_work(self):
        import asyncio
        from onthespot import main

        items = [queue_item(i, "spotify") for i in range(5)]
        for item, status in zip(items, [ItemStatus.DOWNLOADED, ItemStatus.ALREADY_EXISTS, ItemStatus.FAILED,
                                        ItemStatus.WAITING, ItemStatus.CANCELLED]):
            item.item_status = status
            download_queue[item.local_id] = item
        pending.put_nowait(items[3])
        pending.put_nowait(queue_item(5, "spotify"))
        self.worker.durations.extend([9, 10, 200])
        self.values["download_delay"] = 3
        self.addCleanup(runtimedata.download_paused.clear)
        with patch.object(main, "downloadworker", self.worker):
            state = asyncio.run(main.query_download_state())
            self.assertEqual((state["total"], state["downloaded"], state["skipped"], state["failed"]), (5, 1, 1, 1))
            self.assertEqual(state["eta_seconds"], 23)
            asyncio.run(main.set_download_pause(True))
            self.assertIsNone(asyncio.run(main.query_download_state())["eta_seconds"])
            asyncio.run(main.set_download_pause(False))
            self.assertFalse(runtimedata.download_paused.is_set())

    def test_paused_stream_resumes_same_item(self):
        item = queue_item(1, "spotify")
        item.item_status = ItemStatus.DOWNLOADING
        item.progress = 42
        runtimedata.download_paused.set()
        self.addCleanup(runtimedata.download_paused.clear)

        def resume(_):
            self.assertEqual(item.item_status, ItemStatus.PAUSED)
            runtimedata.download_paused.clear()

        with patch("time.sleep", side_effect=resume):
            runtimedata.wait_for_download_resume(item)
        self.assertEqual((item.item_status, item.progress), (ItemStatus.DOWNLOADING, 42))

    def test_stalled_stream_fails_and_next_track_downloads(self):
        from onthespot.services_middleware import _SpotifyChunkCondition

        first, second = [queue_item(n, "spotify") for n in (1, 2)]
        pending.put_nowait(first)
        pending.put_nowait(second)
        download = self.worker._download.side_effect

        def simulate(item, *args):
            if item is first:
                lock = _SpotifyChunkCondition()
                with lock:
                    lock.wait_for(lambda: False, timeout=0.01)
            self.worker.is_running = False
            return download(item, *args)

        self.worker._download.side_effect = simulate
        with patch("time.sleep"):
            self.worker.run()
        self.assertEqual(first.item_status, ItemStatus.FAILED)
        self.assertIn("No Spotify audio", first.error)
        self.assertEqual(second.item_status, ItemStatus.DOWNLOADED)

    def test_consecutive_refusals_pause_until_manual_resume(self):
        import asyncio
        from onthespot import main

        self.addCleanup(runtimedata.download_paused.clear)
        self.addCleanup(pending.replace_items, [])
        items = [queue_item(n, "spotify") for n in range(5)]
        for item in items:
            pending.put_nowait(item)
        self.values["spotify_cooldown_after_downloads"] = 0
        download = self.worker._download.side_effect

        def simulate(item, *args):
            if item.local_id == 1:
                return download(item, *args)
            raise downloader.SpotifyAudioKeyRefused()

        self.worker._download.side_effect = simulate
        def stop_on_pause(_):
            if runtimedata.download_paused.is_set() or pending.empty():
                self.worker.is_running = False

        with patch.object(main, "downloadworker", self.worker), patch("time.sleep", side_effect=stop_on_pause):
            self.worker.run()
            state = asyncio.run(main.query_download_state())
            self.assertTrue(state["paused"])
            self.assertIn("audio keys", state["pause_reason"])
            self.assertEqual(pending.get_items(), [items[-1]])
            self.assertEqual(state["failed"], 3)
            asyncio.run(main.set_download_pause(False))
            self.assertFalse(self.worker.pause_reason)
            self.assertEqual(self.worker.refusals, 0)

    def test_network_wait_retries_metadata_after_five_minutes(self):
        import requests
        item = queue_item(1, "spotify")
        pending.put_nowait(item)
        session = Mock()
        session.get.side_effect = [requests.ConnectionError(), Mock(status_code=200, headers={}, text=json.dumps(TRACK_METADATA))]
        def metadata(*args):
            return utils.make_call("https://api.spotify.com/v1/tracks/test", session=session,
                                   skip_cache=True, spotify_download=True)

        def sleep(seconds):
            clock.return_value += seconds
            if item.item_status == ItemStatus.DOWNLOADED or clock.return_value > 301:
                self.worker.is_running = False

        with (
            patch.object(downloader, "get_metadata_function", return_value=metadata),
            patch("time.monotonic", return_value=0) as clock,
            patch("time.sleep", side_effect=sleep),
        ):
            self.worker.run()
        self.assertEqual(clock.return_value, 300)
        self.assertEqual(session.get.call_count, 2)
        self.assertEqual(item.item_status, ItemStatus.DOWNLOADED)
        self.assertEqual(self.worker.wait_reason, "")

    def test_repeated_limits_wait_and_resume_same_track_without_using_retry_budget(self):
        item = queue_item(1, "spotify")
        pending.put_nowait(item)
        session = Mock()
        calls = []
        headers = iter([{}, {}, {"Retry-After": "125"}, {"Retry-After": "2"}])

        def get(url, **kwargs):
            calls.append(time.time())
            retry = next(headers, None)
            if retry is not None:
                return Mock(status_code=429, headers=retry)
            return Mock(status_code=200, headers={}, text=json.dumps(TRACK_METADATA))

        def metadata(*args):
            return utils.make_call("https://api.spotify.com/v1/tracks/abc", session=session,
                                   skip_cache=True, spotify_download=True)

        def sleep(seconds):
            clock.return_value += seconds
            if item.item_status == ItemStatus.DOWNLOADED or clock.return_value > 1500:
                self.worker.is_running = False

        session.get.side_effect = get
        with (
            patch.dict(runtimedata.rate_limit_until, clear=True),
            patch.dict(runtimedata.rate_limit_state),
            patch.object(runtimedata, "notification_hook"),
            patch.object(downloader, "get_metadata_function", return_value=metadata),
            patch("time.time", return_value=1000) as clock,
            patch("time.sleep", side_effect=sleep),
        ):
            self.worker.run()
        self.assertEqual(calls, [1000, 1060, 1120, 1246, 1249])
        self.assertEqual(item.item_status, ItemStatus.DOWNLOADED)
        self.worker._download.assert_called_once()

    def test_stop_during_rate_limit_keeps_track_pending(self):
        item = queue_item(1, "spotify")
        pending.put_nowait(item)
        metadata = Mock(side_effect=downloader.SpotifyRateLimited("api.spotify.com"))
        with (
            patch.object(downloader, "get_metadata_function", return_value=metadata),
            patch.object(downloader, "get_rate_limit_delay", return_value=3600),
            patch("time.sleep", side_effect=lambda _: setattr(self.worker, "is_running", False)) as sleep,
        ):
            self.worker.run()
        sleep.assert_called_once_with(1.0)
        self.assertIs(pending.get_nowait(), item)
        self.assertEqual(item.item_status, ItemStatus.WAITING)
        self.worker._download.assert_not_called()

    def test_worker_pauses_after_spotify_threshold_ignores_tidal_and_resumes(self):
        cooldown_waits = 0

        def fake_sleep(seconds):
            nonlocal cooldown_waits
            if get_cooldown_remaining() > 0:
                cooldown_waits += 1
                with cooldown_lock:
                    spotify_cooldown_state["until"] = time.time() - 1.0

        items = [
            queue_item(1, "tidal"),
            queue_item(2, "spotify"),
            queue_item(3, "spotify"),
            queue_item(4, "spotify"),
        ]
        for item in items:
            pending.put_nowait(item)

        with patch.object(downloader.time, "sleep", side_effect=fake_sleep):
            thread = threading.Thread(target=self.worker.run, daemon=True)
            thread.start()
            deadline = time.monotonic() + 5
            while thread.is_alive() and items[-1].item_status != ItemStatus.DOWNLOADED and time.monotonic() < deadline:
                thread.join(timeout=0.05)
            self.worker.is_running = False
            thread.join(timeout=5)

        self.assertEqual([i.item_status for i in items], [ItemStatus.DOWNLOADED] * 4)
        self.assertGreaterEqual(cooldown_waits, 1)
        self.assertFalse(get_cooldown_state()["active"])
        self.assertEqual(get_cooldown_state()["completed_in_batch"], 1)

    def test_worker_stop_returns_promptly_during_active_cooldown(self):
        record_spotify_download(1, 1200)
        self.assertTrue(get_cooldown_state()["active"])

        self.worker.start()
        time.sleep(0.2)
        started = time.monotonic()
        self.worker.stop()
        elapsed = time.monotonic() - started

        self.assertLess(elapsed, 2.0)
        self.assertFalse(self.worker.thread.is_alive())

    def test_cancel_endpoint_clears_cooldown_and_resumes_waiting_worker(self):
        from fastapi.testclient import TestClient
        from onthespot.main import app

        record_spotify_download(1, 1200)
        self.assertTrue(get_cooldown_state()["active"])

        item = queue_item(10, "spotify")
        pending.put_nowait(item)
        self.worker.start()
        time.sleep(0.2)
        self.assertEqual(item.item_status, ItemStatus.WAITING)

        client = TestClient(app)
        resp = client.post("/system/cooldown/cancel")
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertTrue(body["cancelled"])
        self.assertFalse(body["cooldown"]["active"])

        deadline = time.monotonic() + 2.0
        while item.item_status != ItemStatus.DOWNLOADED and time.monotonic() < deadline:
            time.sleep(0.05)
        self.worker.stop()

        self.assertEqual(item.item_status, ItemStatus.DOWNLOADED)


if __name__ == "__main__":
    unittest.main()
