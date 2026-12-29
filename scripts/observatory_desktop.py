"""Launch and stop the local lab on Windows without terminating other processes."""

import argparse
import hashlib
import http.client
import json
import os
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

if sys.platform != "win32":
    raise SystemExit("Use uvicorn observatory.app:app on non-Windows hosts.")

import pywintypes  # type: ignore[import-untyped]
import win32con  # type: ignore[import-untyped]
import win32event  # type: ignore[import-untyped]

HOST = "127.0.0.1"
FROZEN = getattr(sys, "frozen", False)
ROOT = Path(sys.executable).parent if FROZEN else Path(__file__).resolve().parents[1]


def signal_name(port: int) -> str:
    folder = hashlib.sha256(str(ROOT).casefold().encode()).hexdigest()[:24]
    return rf"Local\MiniAICloud.Observatory.{folder}.{port}"


def running(port: int, *, stop: bool = False) -> bool:
    try:
        handle = win32event.OpenEvent(win32con.EVENT_MODIFY_STATE, False, signal_name(port))
    except pywintypes.error as error:
        if error.winerror == 2:  # No matching named event in this logon session.
            return False
        raise
    try:
        if stop:
            win32event.SetEvent(handle)
        return True
    finally:
        handle.Close()


def serve(port: int) -> None:
    import uvicorn

    from observatory.app import app

    server = uvicorn.Server(
        uvicorn.Config(
            app,
            host=HOST,
            port=port,
            http="h11",
            ws="none",
            loop="asyncio",
            access_log=False,
            # A client may never finish uploading. Leave time for the 15s stop handshake.
            timeout_graceful_shutdown=5,
            log_level="warning",
        )
    )
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        listener.bind((HOST, port))
        # Only the successful owner of the loopback port creates this stop signal.
        handle = win32event.CreateEvent(None, True, False, signal_name(port))

        def await_stop() -> None:
            win32event.WaitForSingleObject(handle, win32event.INFINITE)
            server.should_exit = True

        watcher = threading.Thread(target=await_stop, daemon=True)
        watcher.start()
        try:
            server.run(sockets=[listener])
        finally:
            win32event.SetEvent(handle)
            watcher.join()
            handle.Close()


def healthy(port: int) -> bool:
    connection = http.client.HTTPConnection(HOST, port, timeout=0.5)
    try:
        connection.request("GET", "/lab/v1/health")
        response = connection.getresponse()
        data = json.loads(response.read(4096))
        return (
            response.status == 200
            and isinstance(data, dict)
            and data.get("product") == "Observatory"
        )
    except (OSError, ValueError, http.client.HTTPException):
        return False
    finally:
        connection.close()


def start(port: int) -> None:
    url = f"http://{HOST}:{port}/"
    child = None
    if not running(port):
        assets = Path(__file__).parent if FROZEN else ROOT
        if not (assets / "web/observatory/dist/index.html").is_file():
            if FROZEN:
                raise SystemExit("Missing offline assets. Restore the full _internal folder.")
            raise SystemExit("Build web/observatory first: npm ci && npm run build")
        log_dir = Path(os.environ["LOCALAPPDATA"]) / "Mini-AI-Cloud" / "Observatory"
        log_dir.mkdir(parents=True, exist_ok=True)
        log = log_dir / f"startup-{port}.log"
        command = [sys.executable]
        if not FROZEN:
            command.extend(["-m", "scripts.observatory_desktop"])
        with log.open("wb") as output:
            child = subprocess.Popen(
                [*command, "serve"],
                cwd=ROOT,
                stdin=subprocess.DEVNULL,
                stdout=output,
                stderr=subprocess.STDOUT,
                creationflags=subprocess.CREATE_NO_WINDOW,
                env={**os.environ, "PYINSTALLER_RESET_ENVIRONMENT": "1"},
            )
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if running(port) and healthy(port):
            print(url)
            if os.getenv("OBSERVATORY_NO_BROWSER") != "1":
                os.startfile(url)
            return
        if child is not None and child.poll() is not None:
            raise SystemExit(
                f"Lab could not start. Check port {port} and {log}. "
                "To change ports set OBSERVATORY_PORT for both Start and Stop."
            )
        time.sleep(0.15)
    raise SystemExit("Health check timed out. Run Stop-Observatory.cmd before retrying.")


def stop(port: int) -> None:
    if not running(port, stop=True):
        print(f"No lab started by this copy on port {port}.")
        return
    deadline = time.monotonic() + 15
    while running(port):
        if time.monotonic() >= deadline:
            raise SystemExit("Shutdown is still pending. No process was force-terminated.")
        time.sleep(0.15)
    print(f"Observatory stopped on port {port}.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["start", "stop", "serve"])
    action = parser.parse_args().action
    value = os.getenv("OBSERVATORY_PORT", "8893")
    if len(value) > 5 or not value.isdecimal() or not 1024 <= int(value) <= 65535:
        parser.error("OBSERVATORY_PORT must be an integer in 1024..65535")
    {"start": start, "stop": stop, "serve": serve}[action](int(value))
