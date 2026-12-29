"""Exercise a Windows source checkout or a portable build via its actual .cmd files."""

import http.client
import json
import os
import socket
import subprocess
import sys
import time
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin

HOST = "127.0.0.1"


class PageAssets(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.files: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in ("script", "link"):
            for key, value in attrs:
                if key in ("src", "href") and value:
                    self.files.append(urljoin("/", value))


def check_response(port: int, path: str, body: str | None = None) -> bytes:
    connection = http.client.HTTPConnection(HOST, port, timeout=5)
    try:
        connection.request(
            "POST" if body else "GET", path, body, {"Content-Type": "application/json"}
        )
        response = connection.getresponse()
        data = response.read()
        if response.status != 200 or not data:
            raise RuntimeError(f"{path}: {response.status}, {len(data)} bytes")
        return data
    finally:
        connection.close()


def exercise(port: int) -> None:
    health = json.loads(check_response(port, "/lab/v1/health"))
    if health.get("product") != "Observatory":
        raise RuntimeError("Wrong service")
    page = PageAssets()
    page.feed(check_response(port, "/").decode("utf-8"))
    if not any(path.endswith(".js") for path in page.files):
        raise RuntimeError("Missing JS bundle")
    for path in page.files:
        if not path.startswith("/") or path.startswith("//"):
            raise RuntimeError("Non-local dependency in HTML")
        check_response(port, path)
    cluster = dict(
        worker_count=2,
        gpus_per_worker=4,
        worker_cpu_millicores=32000,
        worker_memory_mb=131072,
        worker_concurrency=64,
    )
    jobs = [
        dict(
            id=i,
            arrival_time=t,
            duration_seconds=d,
            gpu_count=g,
            cpu_millicores=g * 2000,
            memory_mb=g * 8192,
            priority=0,
        )
        for i, t, d, g in [(1, 0, 10, 1), (2, 0, 10, 1), (3, 1, 1, 4)]
    ]
    payload = json.dumps({"scenario": {"cluster": cluster, "jobs": jobs, "fit_target": 0}})
    first = check_response(port, "/lab/v1/compare", payload)
    if first != check_response(port, "/lab/v1/compare", payload):
        raise RuntimeError("Identical inputs returned different calculations")
    results = json.loads(first)["results"]
    for policy, expected in (("spread", 54), ("binpack", 0)):
        actual = results[policy]
        if actual["summary"]["fragmented_gpu_seconds"] != expected or not actual["events"]:
            raise RuntimeError(f"Invalid {policy} engine result")
    print(f"v{health['version']}, {len(page.files)} assets, deterministic simulation and traces OK")


def smoke(folder: Path, cycles: int = 3) -> None:
    with socket.socket() as occupied:
        occupied.bind((HOST, 0))
        occupied.listen(1)
        port = occupied.getsockname()[1]

        def invoke(action: str, *, expect_failure: bool = False) -> None:
            cmd = folder / f"{action}-Observatory.cmd"
            if not cmd.is_file():
                raise FileNotFoundError(cmd)
            result = subprocess.run(
                ["cmd.exe", "/d", "/c", cmd.name],
                cwd=folder,
                env={**os.environ, "OBSERVATORY_NO_BROWSER": "1", "OBSERVATORY_PORT": str(port)},
                timeout=50,
                capture_output=True,
            )
            if (result.returncode != 0) != expect_failure:
                raise RuntimeError(
                    f"{action} failed ({result.returncode}): {result.stdout!r} {result.stderr!r}"
                )

        invoke("Start", expect_failure=True)
        invoke("Stop")
        with socket.create_connection((HOST, port), timeout=3), occupied.accept()[0]:
            print("Occupied port preserved")
    for idx in range(cycles):
        start = time.perf_counter()
        try:
            invoke("Start")
            elapsed = time.perf_counter() - start
            print(f"Cold start {idx + 1}: {elapsed:.3f}s")
            if idx == 0:
                invoke("Start")  # Re-open the same instance.
            exercise(port)
        finally:
            invoke("Stop")
        with socket.socket() as probe:
            probe.settimeout(0.5)
            if probe.connect_ex((HOST, port)) == 0:
                raise RuntimeError("Server still accepts connections after Stop")
    invoke("Stop")
    print("Stop and repeated stop OK")


if __name__ == "__main__":
    smoke(Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve())
