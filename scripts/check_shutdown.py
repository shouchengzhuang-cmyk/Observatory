"""Windows source smoke test. Requires pwsh, sibling Mini, both venvs and built UI."""

import os
import shutil
import socket
import subprocess
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MINI = ROOT.parent / "Convergence-Mini"
if not (MINI / "scripts/observatory_demo.py").is_file():
    MINI = ROOT.parent / "Mini-AI-Cloud"
HOST = "127.0.0.1"


def stage(base: Path, mini: int, lab: int) -> Path:
    # Only change ports and interpreter paths in the disposable launcher.
    app = base / ROOT.name
    (app / "scripts").mkdir(parents=True)
    for name in (
        "Start-Convergence.cmd",
        "Stop-Convergence.cmd",
        "scripts/convergence_child.py",
        "scripts/observatory_desktop.py",
    ):
        shutil.copyfile(ROOT / name, app / name)
    source = ROOT / "scripts/convergence.ps1"
    script = source.read_text(encoding="utf-8")
    for key, value in (("miniPort", mini), ("labPort", lab)):
        line = f"${key} = " + ("18891" if key == "miniPort" else "18892")
        if script.count(line) != 1:
            raise ValueError("Check isolated launcher port assignments")
        script = script.replace(line, f"${key} = {value}")
    script = script.replace(
        "$portal = ",
        "$miniPython = $env:TEST_MINI_PYTHON\n$labPython = $env:TEST_LAB_PYTHON\n$portal = ",
    )
    (app / "scripts/convergence.ps1").write_text(script, encoding="utf-8")
    for src, packages in (
        (ROOT, ["observatory", "web/observatory/dist"]),
        (
            MINI,
            [
                "api",
                "core",
                "models",
                "repositories",
                "runtime_profiles",
                "scheduler",
                "scripts",
                "worker",
            ],
        ),
    ):
        for package in packages:
            shutil.copytree(
                src / package,
                base / src.name / package,
                ignore=shutil.ignore_patterns("__pycache__", ".env*"),
            )
    return app


def main() -> None:
    if os.name != "nt" or not shutil.which("pwsh.exe"):
        raise SystemExit("Run with PowerShell 7 on Windows.")
    build = ROOT / "build"
    build.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="shutdown test ", dir=build) as path:
        base = Path(path)
        with socket.socket() as a, socket.socket() as b:
            a.bind((HOST, 0))
            b.bind((HOST, 0))
            mini, lab = a.getsockname()[1], b.getsockname()[1]
            if min(mini, lab) < 1024 or {mini, lab} & {8765, 8891, 8892, 8893, 18891, 18892}:
                raise RuntimeError("Retry with fresh ports")
            app = stage(base, mini, lab)
        env = {
            k: v
            for k, v in os.environ.items()
            if k.upper()
            in {
                "SYSTEMROOT",
                "PATH",
                "WINDIR",
                "PATHEXT",
                "COMSPEC",
                "USERPROFILE",
                "PROGRAMFILES",
            }
        }
        env.update(
            TEMP=path,
            TMP=path,
            LOCALAPPDATA=path,
            CONVERGENCE_ISOLATED="1",
            TEST_MINI_PYTHON=str(MINI / ".venv/Scripts/python.exe"),
            TEST_LAB_PYTHON=str(ROOT / ".venv/Scripts/python.exe"),
        )

        def invoke(action: str) -> None:
            t = time.monotonic()
            command = (
                f"& .\\{action}-Convergence.cmd -NoBrowser *> {action}.log; exit $LASTEXITCODE"
            )
            subprocess.run(
                ["pwsh.exe", "-NoProfile", "-NonInteractive", "-Command", command],
                stdin=subprocess.DEVNULL,
                cwd=app,
                env=env,
                check=True,
                timeout=120,
            )
            print(f"{action} returned in {time.monotonic() - t:.2f}s", flush=True)

        print(f"Isolated Mini {mini}, Lab {lab}", flush=True)
        with ExitStack() as clients:
            try:
                invoke("Start")
                for port, route in (
                    (mini, "/observatory-demo/submit"),
                    (lab, "/lab/v1/compare"),
                ):
                    conn = clients.enter_context(socket.create_connection((HOST, port), timeout=5))
                    conn.sendall(
                        (
                            f"POST {route} HTTP/1.1\r\nHost: {HOST}:{port}\r\n"
                            f"Origin: http://{HOST}:{port}\r\nContent-Type: application/json\r\n"
                            "Content-Length: 20\r\nExpect: 100-continue\r\n\r\n"
                        ).encode()
                    )
                    with conn.makefile("rb") as stream:
                        if b"100 Continue" not in stream.readline(128):
                            raise RuntimeError(f"Port {port} did not accept upload")
                invoke("Stop")
            finally:
                clients.close()
                invoke("Stop")
        for port in (mini, lab):
            with socket.socket() as check:
                check.settimeout(2)
                if check.connect_ex((HOST, port)) == 0:
                    raise RuntimeError(f"Port {port} still accepts connections")


if __name__ == "__main__":
    main()
