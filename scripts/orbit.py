"""Run the isolated ORBIT workbench on loopback, on Windows or Linux."""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import hashlib
import http.client
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import uuid
import webbrowser
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import tomllib

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web/observatory"
WIN = os.name == "nt"
PYTHON = ".venv/Scripts/python.exe" if WIN else ".venv/bin/python"
HOST = "127.0.0.1"
DEFAULT_PORT = 18896
STATE_ID = "observatory.orbit/1"
type Row = dict[str, Any]


class LaunchError(RuntimeError):
    pass


def project(name: str, path: Path | None, *, recovery: bool = False) -> Path:
    """Match project identity rather than a developer's checkout folder name."""
    matches = []
    marker = {
        "mini-ai-cloud": "scripts/orbit_demo.py",
        "gpu-scheduler-lab": "gpu_scheduler_lab/orbit/__main__.py",
    }[name]
    for entry in [path] if path is not None else ROOT.parent.iterdir():
        meta = entry / "pyproject.toml"
        if meta.is_file() and (entry / marker).is_file():
            try:
                identity = tomllib.loads(meta.read_text("utf-8"))["project"]["name"]
            except (KeyError, OSError, ValueError):
                continue
            if identity == name:
                matches.append(entry.resolve())
    if not matches and recovery:
        # Keep history available without falling through to a different checkout.
        return ROOT / "build" / ("unavailable-" + uuid.uuid4().hex)
    if len(matches) != 1:
        raise LaunchError(f"Expected exactly one {name} checkout. Pass --mini and --lab.")
    return matches[0]


def verify() -> None:
    """In a distribution validate every tracked file before executing peer code."""
    bundle = ROOT.parent
    manifest = bundle / "ORBIT-MANIFEST.json"
    if not manifest.is_file():
        if (bundle / "ORBIT.cmd").is_file() and (bundle / "SETUP.cmd").is_file():
            raise LaunchError("Missing ORBIT-MANIFEST.json. Extract a fresh copy.")
        return
    files = json.loads(manifest.read_text("utf-8"))["files"]
    if not files or "Observatory/scripts/orbit.py" not in files:
        raise LaunchError("Invalid distribution manifest.")
    for rel, expected in files.items():
        target = (bundle / rel).resolve()
        if not target.is_relative_to(bundle) or not target.is_file():
            raise LaunchError(f"Missing distribution file: {rel}")
        with target.open("rb") as stream:
            actual = hashlib.file_digest(stream, "sha256").hexdigest()
        if actual != expected:
            raise LaunchError(f"File has changed: {rel}. Use a fresh download.")


def setup(mini: Path, lab: Path, offline: bool) -> None:
    if not shutil.which("uv"):
        raise LaunchError(
            "Install uv first. The source edition uses Python 3.12 and locked environments."
        )
    for directory in (mini, lab, ROOT):
        cmd = ["uv", "sync", "--locked", "--python", "3.12"]
        if offline:
            cmd += ["--offline", "--no-python-downloads"]
        env = os.environ.copy()
        for key in ("UV_PROJECT_ENVIRONMENT", "VIRTUAL_ENV", "PYTHONPATH", "PYTHONHOME"):
            env.pop(key, None)
        subprocess.run(cmd, cwd=directory, env=env, check=True)
    if not (WEB / "dist/index.html").is_file():
        npm = shutil.which("npm.cmd" if WIN else "npm")
        if not npm:
            raise LaunchError("Source checkout needs Node.js 24. The joint kit includes the UI.")
        subprocess.run([npm, "ci", *(["--offline"] if offline else [])], cwd=WEB, check=True)
        subprocess.run([npm, "run", "build"], cwd=WEB, check=True)


def check_tree(root: Path) -> None:
    if root.is_symlink() or root.is_junction():
        raise LaunchError(f"Refusing linked state entry {root.name}.")
    if root.is_dir():
        with os.scandir(root) as entries:
            for entry in entries:
                if entry.is_symlink() or entry.is_junction():
                    raise LaunchError(f"Refusing linked state entry {entry.name}.")
                if entry.is_dir(follow_symlinks=False):
                    check_tree(Path(entry.path))


def ensure_state(path: Path) -> Path:
    if path.is_symlink() or path.is_junction():
        raise LaunchError("Use a dedicated, unlinked state directory.")
    root = path.resolve()
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    marker = root / ".orbit"
    if marker.is_symlink() or marker.is_junction():
        raise LaunchError("Refusing a linked state marker.")
    if not marker.exists():
        if any(root.iterdir()):
            raise LaunchError("State directory is not empty and does not belong to ORBIT.")
        with marker.open("x", encoding="ascii") as file:
            file.write(STATE_ID)
    if marker.read_text("ascii") != STATE_ID:
        raise LaunchError("Unsupported ORBIT workspace.")
    check_tree(root / "data")
    for name in (
        "data",
        "archives",
        "instance.json",
        "server.lock",
        "command.lock",
        "stop",
        "startup.log",
    ):
        entry = root / name
        if entry.is_symlink() or entry.is_junction():
            raise LaunchError(f"Refusing linked state entry {name}.")
    return root


@contextlib.contextmanager
def held(path: Path) -> Iterator[None]:
    # OS-managed locks are released even when the server exits abnormally.
    with path.open("a+b") as stream:
        try:
            if WIN:
                import msvcrt

                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise BlockingIOError("ORBIT workspace is busy.") from exc
        yield


def running(root: Path) -> bool:
    try:
        with held(root / "server.lock"):
            return False
    except BlockingIOError:
        return True


def request(port: int, path: str, body: Row | None = None, timeout: float = 165) -> Row:
    client = http.client.HTTPConnection(HOST, port, timeout=timeout)
    try:
        client.request(
            "GET" if body is None else "POST",
            "/orbit/v1/" + path,
            body=json.dumps(body).encode() if body is not None else None,
            headers={
                "X-Orbit": "1",
                "Content-Type": "application/json",
                "Origin": f"http://{HOST}:{port}",
            },
        )
        response = client.getresponse()
        data = json.loads(response.read())
        if not isinstance(data, dict):
            raise LaunchError("Unexpected response from the selected port.")
        if response.status != 200:
            detail = data.get("error")
            code = detail.get("code") if isinstance(detail, dict) else "failed"
            raise LaunchError(f"{response.status} {path}: {code}")
        return data
    finally:
        client.close()


def instance(root: Path) -> Row:
    current = json.loads((root / "instance.json").read_text("utf-8"))
    if (
        not isinstance(current, dict)
        or type(current.get("port")) is not int
        or not 1024 <= current["port"] <= 65535
        or not isinstance(current.get("id"), str)
        or not re.fullmatch("[0-9a-f]{32}", current["id"])
    ):
        raise LaunchError("Invalid server record.")
    return current


def ready(root: Path) -> Row:
    current = instance(root)
    reply = request(current["port"], "instance", timeout=3)
    if not isinstance(reply, dict) or reply.get("id") != current["id"]:
        raise LaunchError("Another service owns this port.")
    return current


async def serve(args: argparse.Namespace, root: Path) -> None:
    import uvicorn

    sys.path.insert(0, str(ROOT))
    os.environ.update(
        OBSERVATORY_ORBIT="1",
        ORBIT_STATE=str(root / "data"),
        ORBIT_MINI=str(args.mini),
        ORBIT_LAB=str(args.lab),
    )
    os.environ.pop("ORBIT_MINI_URL", None)
    if args.mini_url:
        os.environ["ORBIT_MINI_URL"] = args.mini_url
    from observatory.app import app

    info = {"port": args.port, "id": uuid.uuid4().hex, "mini_url": args.mini_url}
    app.state.orbit_instance = info["id"]
    server = uvicorn.Server(
        uvicorn.Config(
            app,
            host=HOST,
            port=args.port,
            access_log=False,
            proxy_headers=False,
            log_level="warning",
            loop="asyncio",
        )
    )
    with held(root / "server.lock"), socket.socket() as listener:
        if WIN:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        # Reserve the port before ASGI startup can recover or touch a workspace.
        listener.bind((HOST, args.port))
        listener.listen()
        listener.setblocking(False)
        task = asyncio.create_task(server.serve(sockets=[listener]))
        while not server.started and not task.done():
            await asyncio.sleep(0.05)
        if task.done():
            await task
            return
        pending = root / ("instance-" + info["id"] + ".tmp")
        with pending.open("x", encoding="utf-8") as stream:
            json.dump(info, stream)
        pending.replace(root / "instance.json")
        while not task.done():
            marker = root / "stop"
            if marker.exists() and marker.read_text("ascii") == info["id"]:
                server.should_exit = True
                break
            await asyncio.sleep(0.2)
        await task


def launch(args: argparse.Namespace, root: Path, mini: Path, lab: Path) -> Row:
    if running(root):
        info = ready(root)
        if info["mini_url"] != args.mini_url or (args.port and args.port != info["port"]):
            raise LaunchError("Stop the existing workbench before changing endpoint or port.")
        return info
    port = args.port or DEFAULT_PORT
    cmd = [
        str(ROOT / PYTHON),
        "-I",
        "-B",
        "-X",
        "utf8",
        str(Path(__file__).resolve()),
        "_serve",
        "--port",
        str(port),
        "--state",
        str(root),
        "--mini",
        str(mini),
        "--lab",
        str(lab),
    ]
    if args.mini_url:
        cmd.extend(["--mini-url", args.mini_url])
    flags = (subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP) if WIN else 0
    with (root / "startup.log").open("ab") as log:
        proc = subprocess.Popen(
            cmd,
            cwd=ROOT,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=log,
            creationflags=flags,
            start_new_session=not WIN,
        )
    deadline = time.monotonic() + 80
    while proc.poll() is None and time.monotonic() < deadline:
        if running(root):
            with contextlib.suppress(
                OSError, KeyError, ValueError, LaunchError, http.client.HTTPException
            ):
                return ready(root)
        time.sleep(0.25)
    if proc.poll() is None:
        proc.terminate()
        proc.wait(timeout=10)
    raise LaunchError(f"Startup failed on port {port}. Check {root / 'startup.log'}.")


def stop(root: Path) -> None:
    if not running(root):
        return
    info = instance(root)
    (root / "stop").write_text(info["id"], encoding="ascii")
    deadline = time.monotonic() + 45
    while running(root):
        if time.monotonic() >= deadline:
            raise LaunchError(
                "A control-plane operation is still finishing. Check status before retrying."
            )
        time.sleep(0.25)


def archive(root: Path, restore: bool) -> str:
    if running(root):
        raise LaunchError("Stop ORBIT before changing the active data directory.")
    data, history = root / "data", root / "archives"
    check_tree(data)
    check_tree(history)
    history.mkdir(exist_ok=True)
    previous = sorted(
        p
        for p in history.iterdir()
        if re.fullmatch(r"\d{20}-[0-9a-f]{8}", p.name)
        and p.is_dir()
        and not p.is_symlink()
        and not p.is_junction()
    )
    if restore and not previous:
        raise LaunchError("No prior archive in this workspace.")
    key = datetime.now(UTC).strftime("%Y%m%d%H%M%S%f") + "-" + uuid.uuid4().hex[:8]
    if data.exists():
        data.rename(history / key)
    elif not restore:
        return "No active data."
    if restore:
        try:
            previous[-1].rename(data)
        except OSError:
            if (history / key).exists():
                (history / key).rename(data)
            raise
        return f"Restored {previous[-1].name}."
    return f"Archived data to {history / key}."


def demo(port: int) -> str:
    snapshot = request(port, "snapshots", {})
    run = request(
        port,
        "experiments",
        {
            "source": "snapshot",
            "snapshot_id": snapshot["id"],
            "policies": ["mini-spread", "mini-binpack"],
            "seeds": [42],
        },
    )
    deadline = time.monotonic() + 150
    while run["status"] in ("queued", "running") and time.monotonic() < deadline:
        time.sleep(0.35)
        run = request(port, "experiments/" + run["id"])
    if run["status"] != "succeeded":
        raise LaunchError("Comparison incomplete. Open the experiment history for details.")
    return run["id"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "action",
        nargs="?",
        default="start",
        choices=(
            "setup",
            "verify",
            "start",
            "status",
            "demo",
            "stop",
            "clean",
            "restore",
            "recover",
            "_serve",
        ),
    )
    parser.add_argument("--state", type=Path, default=ROOT / "build/orbit-state")
    parser.add_argument("--mini", type=Path)
    parser.add_argument("--lab", type=Path)
    parser.add_argument(
        "--mini-url", help="Existing development control plane at http://127.0.0.1:PORT"
    )
    parser.add_argument("--port", type=int)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args()
    if args.port is not None and not 1024 <= args.port <= 65535:
        raise LaunchError("Use a port from 1024 through 65535.")
    if args.mini_url:
        if args.action == "demo" or not re.fullmatch(
            r"http://(127\.0\.0\.1|localhost):[0-9]{1,5}", args.mini_url
        ):
            raise LaunchError("Connected mode requires start --mini-url http://127.0.0.1:PORT.")
        if not 1 <= int(args.mini_url.rsplit(":", 1)[1]) <= 65535:
            raise LaunchError("Invalid Mini port.")
    action = args.action
    if action == "verify":
        verify()
        print("Distribution file check complete.")
        return
    root = ensure_state(args.state)
    if action == "_serve":
        asyncio.run(serve(args, root))
        return
    with held(root / "command.lock"):
        if action == "stop":
            stop(root)
            print("ORBIT stopped.")
            return
        if action in ("clean", "restore"):
            print(archive(root, action == "restore"))
            return
        if action == "status" and not running(root):
            print(json.dumps({"running": False}))
            return
        if action == "status":
            info = ready(root)
        else:
            recovery = action == "recover"
            mini = project("mini-ai-cloud", args.mini, recovery=recovery)
            lab = project("gpu-scheduler-lab", args.lab, recovery=recovery)
            if recovery:
                if (root / "instance.json").exists():
                    last = instance(root)
                    args.port = args.port or last["port"]
                    if last.get("mini_url") != args.mini_url:
                        raise LaunchError("Recover connected mode with the original --mini-url.")
                    if args.port != last["port"] and running(root):
                        raise LaunchError("Stop the active instance before changing its port.")
                if not (ROOT / PYTHON).is_file() or not (WEB / "dist/index.html").is_file():
                    raise LaunchError("Install the Observatory environment and UI before recovery.")
                stop(root)
            else:
                verify()
                missing = any(not (path / PYTHON).is_file() for path in (ROOT, mini, lab))
                if action == "setup" or missing or not (WEB / "dist/index.html").is_file():
                    if running(root):
                        raise LaunchError("Stop ORBIT before setup.")
                    setup(mini, lab, args.offline)
                if action == "setup":
                    print("ORBIT setup complete.")
                    return
            info = launch(args, root, mini, lab)
        port = info["port"]
        status = request(port, "status")
        url = f"http://{HOST}:{port}/orbit"
        summary = {
            "running": True,
            "url": url,
            "mode": status["mode"],
            "observatory": status["version"],
            "mini": status["mini"],
            "lab": status.get("engine"),
            "problem": status.get("problem"),
            "policy": (status.get("policy") or {}).get("policy"),
            "version": (status.get("policy") or {}).get("version"),
        }
        if action == "demo":
            if status["mode"] != "demo" or not status["mini"] or not status["lab"]:
                raise LaunchError("Demo requires both isolated services. Check status.")
            summary["experiment"] = demo(port)
        print(json.dumps(summary, ensure_ascii=False))
        if action != "status" and not args.no_browser:
            webbrowser.open(url)


if __name__ == "__main__":
    try:
        main()
    except (
        LaunchError,
        OSError,
        KeyError,
        ValueError,
        subprocess.SubprocessError,
        http.client.HTTPException,
    ) as error:
        print(f"ORBIT: {error}", file=sys.stderr)
        raise SystemExit(1) from None
