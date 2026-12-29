"""Launch the Windows demo without inheriting the caller's redirected pipes."""

import subprocess
import sys
from pathlib import Path

if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    logs = root / "build" / "convergence"
    with (
        (logs / "mini.stdout.log").open("wb") as out,
        (logs / "mini.stderr.log").open("wb") as err,
    ):
        child = subprocess.Popen(
            [sys.executable, "-m", "scripts.observatory_demo", *sys.argv[1:]],
            cwd=root.parent / "Convergence-Mini",
            stdin=subprocess.DEVNULL,
            stdout=out,
            stderr=err,
            close_fds=True,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        print(child.pid, flush=True)
