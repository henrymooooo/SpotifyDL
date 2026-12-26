"""Local server for the SpotifyDL desktop window."""
import itertools
import json
import os
import sys
import threading
from pathlib import Path

if __name__ == "__main__":
    logs = Path(os.environ["LOCALAPPDATA"]) / "SpotifyDL"
    logs.mkdir(exist_ok=True)
    sys.stderr = open(logs / "server-error.log", "w", encoding="utf-8", buffering=1)
    sys.stdout = open(os.devnull, "w")

import uvicorn

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api" / "src"))
from onthespot import main, utils
from onthespot.basemodels import QueueItem
from onthespot.constants import ItemStatus
from onthespot.runtimedata import download_paused, download_queue, download_queue_lock, pending

snapshot = Path(os.environ["LOCALAPPDATA"]) / "SpotifyDL" / "handoff.json"
snapshot.parent.mkdir(exist_ok=True)
finished = {ItemStatus.DOWNLOADED, ItemStatus.ALREADY_EXISTS, ItemStatus.UNAVAILABLE,
            ItemStatus.FAILED, ItemStatus.CANCELLED, ItemStatus.DELETED}


def restore():
    if not snapshot.exists():
        return
    items = [QueueItem.model_validate(row) for row in json.loads(snapshot.read_text(encoding="utf-8-sig"))]
    if not items:
        return
    if sum(item.item_status not in finished for item in items) > 1000:
        raise ValueError("Saved queue exceeds the pending queue capacity")
    download_paused.set()
    utils.local_id_counter = itertools.count(max(item.local_id for item in items) + 1)
    for item in items:
        if item.item_status in finished:
            download_queue[item.local_id] = item
        else:
            item.item_status = ItemStatus.WAITING
            item.progress = 0
            pending.put_nowait(item)


def save():
    with download_queue_lock:
        items = {**download_queue, **{item.local_id: item for item in pending.get_items()}}
        rows = [item.model_dump(mode="json") for item in items.values()]
    if all(item.item_status in finished for item in items.values()):
        rows = []
    temp = snapshot.with_suffix(".tmp")
    temp.write_text(json.dumps(rows), encoding="utf-8")
    temp.replace(snapshot)


if __name__ == "__main__":
    restore()
    server = uvicorn.Server(uvicorn.Config(main.app, host="127.0.0.1", port=6767, timeout_graceful_shutdown=3))

    def watch_window():
        sys.stdin.readline()
        download_paused.set()
        save()
        server.should_exit = True

    threading.Thread(target=watch_window, daemon=True).start()
    server.run()
