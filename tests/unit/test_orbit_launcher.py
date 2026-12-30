"""Exercise launcher ownership and recovery without a checkout of Mini or Lab."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import socket
import subprocess
import sys
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from observatory.orbit_api import Trial
from observatory.orbit_process import Lab
from observatory.orbit_store import Experiments
from scripts import orbit


@pytest.fixture
def root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    # Use pytest's installed interpreter. The only UI check is the entry file.
    monkeypatch.setattr(orbit, "PYTHON", sys.executable)
    web = tmp_path / "ui"
    (web / "dist").mkdir(parents=True)
    (web / "dist/index.html").write_text("<title>offline</title>", encoding="utf-8")
    monkeypatch.setattr(orbit, "WEB", web)
    return orbit.ensure_state(tmp_path / "independent state")


def test_unrelated_directory_and_unknown_state_version_are_never_claimed(tmp_path: Path) -> None:
    note = tmp_path / "keep"
    note.write_bytes(b"unrelated")
    with pytest.raises(orbit.LaunchError):
        orbit.ensure_state(tmp_path)
    assert list(tmp_path.iterdir()) == [note]
    marker = tmp_path / ".orbit"
    marker.write_bytes(b"observatory.orbit/unknown")
    with pytest.raises(orbit.LaunchError):
        orbit.ensure_state(tmp_path)
    assert marker.read_bytes() == b"observatory.orbit/unknown"
    assert note.read_bytes() == b"unrelated"


def make_directory_link(link: Path, target: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    link.parent.mkdir(parents=True, exist_ok=True)
    if os.name != "nt":
        link.symlink_to(target, target_is_directory=True)
        return
    import _winapi

    try:
        _winapi.CreateJunction(str(target), str(link))
    except OSError as exc:
        if exc.winerror not in (5, 1314):
            raise
        # Restricted Windows sandboxes deny creation of any reparse point.
        # Exercise the recursive guard with the same Path predicate in that case.
        link.mkdir(exist_ok=True)
        native = Path.is_junction
        monkeypatch.setattr(Path, "is_junction", lambda path: path == link or native(path))


@pytest.mark.parametrize("entry", [".orbit", "data", "data/control", "data/demo/experiments"])
def test_rejects_linked_marker_and_nested_state(
    tmp_path: Path, entry: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    external = tmp_path / "unrelated"
    external.mkdir()
    root = tmp_path / "state"
    if entry != ".orbit":
        orbit.ensure_state(root)
    make_directory_link(root / entry, external, monkeypatch)
    with pytest.raises(orbit.LaunchError):
        orbit.ensure_state(root)
    assert not list(external.iterdir())


def test_restore_rejects_nested_link_before_moving_current_data(
    root: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    active = root / "data"
    active.mkdir()
    (active / "keep").write_bytes(b"current")
    outside = tmp_path / "outside"
    outside.mkdir()
    previous = root / "archives" / "20260101000000000000-12345678"
    make_directory_link(previous / "demo/snapshots", outside, monkeypatch)
    with pytest.raises(orbit.LaunchError):
        orbit.archive(root, restore=True)
    assert (active / "keep").read_bytes() == b"current"
    assert previous.exists() and not list(outside.iterdir())


def test_archive_restore_round_trip_keeps_both_generations(root: Path) -> None:
    active = root / "data"
    fixture = active / "demo/experiments/original/record.json"
    fixture.parent.mkdir(parents=True)
    fixture.write_bytes(b'{"generation":1}')
    with pytest.raises(orbit.LaunchError):
        orbit.archive(root, restore=True)
    assert fixture.is_file()
    orbit.archive(root, restore=False)
    assert not active.exists()
    fixture.parent.mkdir(parents=True)
    fixture.write_bytes(b'{"generation":2}')
    orbit.archive(root, restore=True)
    assert fixture.read_bytes() == b'{"generation":1}'
    orbit.archive(root, restore=True)
    assert fixture.read_bytes() == b'{"generation":2}'
    archived = list((root / "archives").glob("*/demo/experiments/original/record.json"))
    assert [entry.read_bytes() for entry in archived] == [b'{"generation":1}']


def test_restore_rolls_back_on_second_rename_failure(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    active = root / "data"
    active.mkdir()
    (active / "keep").write_bytes(b"one")
    orbit.archive(root, restore=False)
    (previous,) = (root / "archives").iterdir()
    active.mkdir()
    (active / "keep").write_bytes(b"two")
    rename = Path.rename

    def interrupt(path: Path, destination: Path) -> Path:
        if path == previous and destination == active:
            raise PermissionError("destination locked")
        return rename(path, destination)

    monkeypatch.setattr(Path, "rename", interrupt)
    with pytest.raises(PermissionError):
        orbit.archive(root, restore=True)
    assert (active / "keep").read_bytes() == b"two"
    assert (previous / "keep").read_bytes() == b"one"


def test_process_locks_prevent_archive_and_release_after_error(root: Path) -> None:
    (root / "data").mkdir()
    with orbit.held(root / "server.lock"):
        assert orbit.running(root)
        with pytest.raises(orbit.LaunchError):
            orbit.archive(root, restore=False)
    assert not orbit.running(root) and (root / "data").is_dir()
    with (
        pytest.raises(BlockingIOError),
        orbit.held(root / "command.lock"),
        orbit.held(root / "command.lock"),
    ):
        pytest.fail("concurrent command acquired the same lock")
    with orbit.held(root / "command.lock"):
        assert (root / "command.lock").is_file()


@pytest.mark.parametrize("malformed", [None, [], {"id": 1, "port": 50001}, {"port": True}])
def test_invalid_server_metadata_is_rejected(root: Path, malformed: object) -> None:
    (root / "instance.json").write_text(json.dumps(malformed), encoding="utf-8")
    with pytest.raises(orbit.LaunchError):
        orbit.instance(root)


def test_distribution_verification_guards_against_external_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bundle = tmp_path / "bundle"
    repo = bundle / "Observatory"
    source = repo / "scripts/orbit.py"
    source.parent.mkdir(parents=True)
    source.write_bytes(b"tracked")
    monkeypatch.setattr(orbit, "ROOT", repo)
    manifest = bundle / "ORBIT-MANIFEST.json"
    files = {"Observatory/scripts/orbit.py": hashlib.sha256(b"tracked").hexdigest()}
    manifest.write_text(json.dumps({"files": files}), encoding="utf-8")
    orbit.verify()
    outside = tmp_path / "outside"
    outside.write_bytes(b"tracked")
    files["../outside"] = files["Observatory/scripts/orbit.py"]
    manifest.write_text(json.dumps({"files": files}), encoding="utf-8")
    with pytest.raises(orbit.LaunchError):
        orbit.verify()


class OtherService(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"id":"unrelated"}')

    def log_message(self, *args: object) -> None:
        pass


def test_occupied_port_does_not_replace_last_good_instance_or_touch_data(root: Path) -> None:
    with ThreadingHTTPServer((orbit.HOST, 0), OtherService) as http:
        port = http.server_port
        server = threading.Thread(target=http.serve_forever, daemon=True)
        server.start()
        try:
            metadata = {"port": port, "id": uuid.uuid4().hex, "mini_url": None}
            (root / "instance.json").write_text(json.dumps(metadata), encoding="utf-8")
            with pytest.raises(orbit.LaunchError):
                orbit.ready(root)
            args = argparse.Namespace(port=port, mini_url=None)
            with pytest.raises(orbit.LaunchError):
                orbit.launch(args, root, root / "missing-mini", root / "missing-lab")
            orbit.stop(root)
            assert orbit.request(port, "instance", timeout=3) == {"id": "unrelated"}
            assert orbit.instance(root) == metadata
            assert not (root / "data").exists()
        finally:
            http.shutdown()
            server.join(timeout=5)


def test_stale_pid_never_terminates_an_unrelated_process(root: Path) -> None:
    with subprocess.Popen(
        [sys.executable, "-I", "-c", "import sys; print(sys.stdin.readline().strip())"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as child:
        stale = {"pid": child.pid, "port": 50001, "id": uuid.uuid4().hex, "mini_url": None}
        (root / "instance.json").write_text(json.dumps(stale), encoding="utf-8")
        orbit.stop(root)
        result, _ = child.communicate("still alive\n", timeout=15)
    assert child.returncode == 0 and result.strip() == "still alive"
    assert not (root / "stop").exists()


def recover(root: Path, monkeypatch: pytest.MonkeyPatch, *args: str) -> None:
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "orbit.py",
            "recover",
            "--offline",
            "--no-browser",
            "--state",
            str(root),
            "--mini",
            str(root / "missing-mini"),
            "--lab",
            str(root / "missing-lab"),
            *args,
        ],
    )
    orbit.main()


def test_connected_recovery_checks_exact_endpoint_before_stopping(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    current = {"port": 50001, "id": uuid.uuid4().hex, "mini_url": "http://127.0.0.1:50002"}
    (root / "instance.json").write_text(json.dumps(current), encoding="utf-8")
    monkeypatch.setattr(orbit, "stop", lambda _: pytest.fail("stopped the previous instance"))
    for args in [(), ("--mini-url", "http://127.0.0.1:50003")]:
        with pytest.raises(orbit.LaunchError):
            recover(root, monkeypatch, *args)


async def test_offline_history_survives_archive_and_real_recovery(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = Experiments(root / "data/demo", Lab(root / "missing-lab"), asyncio.Semaphore(1))
    trial = Trial(source="synthetic", policies=["binpack", "spread"])
    row = store.create(trial.model_dump(exclude_none=True))
    await store.active[row["id"]]
    await store.close()
    assert row["error"]["code"] == "LAB_UNAVAILABLE"
    orbit.archive(root, restore=False)
    orbit.archive(root, restore=True)
    with socket.socket() as available:
        available.bind((orbit.HOST, 0))
        port = available.getsockname()[1]
    try:
        recover(root, monkeypatch, "--port", str(port))
        assert orbit.ready(root)["port"] == port
        status = orbit.request(port, "status", timeout=10)
        assert status["mode"] == "demo" and not status["lab"] and not status["mini"]
        previous = orbit.request(port, "experiments/" + row["id"], timeout=3)
        assert previous["status"] == "failed"
        assert previous["input_digest"] == row["input_digest"]
        assert previous["error"] == row["error"]
        first = orbit.ready(root)
        with pytest.raises(orbit.LaunchError):
            recover(root, monkeypatch, "--port", str(50001 if port != 50001 else 50002))
        assert orbit.ready(root) == first
        recover(root, monkeypatch)
        restarted = orbit.ready(root)
        assert restarted["port"] == port and restarted["id"] != first["id"]
        assert orbit.request(port, "experiments/" + row["id"], timeout=3) == previous
    finally:
        orbit.stop(root)
    assert not orbit.running(root)
