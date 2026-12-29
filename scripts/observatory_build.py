"""Freeze an already-built Observatory SPA with its Windows loopback service."""

import argparse
import importlib.metadata as metadata
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from scripts.observatory_smoke import smoke

ROOT = Path(__file__).resolve().parents[1]


def copy_notices(bundle: Path) -> None:
    """Keep license texts for the portable runtime and bundled browser assets."""
    target = bundle / "notices"
    target.mkdir()
    python_license = Path(sys.base_prefix) / "LICENSE.txt"
    if python_license.is_file():
        shutil.copy2(python_license, target / "Python.txt")
    for package in (
        "fastapi",
        "pydantic",
        "pydantic-core",
        "starlette",
        "uvicorn",
        "h11",
        "anyio",
        "click",
        "idna",
        "annotated-types",
        "annotated-doc",
        "typing-extensions",
        "typing-inspection",
        "pywin32",
        "pyinstaller",
        "colorama",
    ):
        try:
            dist = metadata.distribution(package)
        except metadata.PackageNotFoundError:
            continue
        for file in dist.files or ():
            if (
                file.name.lower().startswith(("license", "copying", "notice"))
                and file.suffix != ".py"
            ):
                source = Path(file.locate())
                if source.is_file():
                    shutil.copy2(source, target / (package + "-" + file.name))
    modules = ROOT / "web" / "observatory" / "node_modules"
    for package in ("react", "react-dom", "lucide-react", "scheduler"):
        for source in (modules / package).glob("LICENSE*"):
            shutil.copy2(source, target / (package + "-" + source.name))


def build(name: str) -> None:
    if sys.platform != "win32":
        raise SystemExit("Build the Windows application on Windows.")
    if not re.fullmatch(r"Observatory-[A-Za-z0-9_-]+", name):
        raise SystemExit("Use a name like Observatory-C0 or Observatory-C0-r2.")
    destination = ROOT / "dist" / name
    if destination.exists():
        raise SystemExit("Build already exists. Choose a new --name to retain the old version.")
    web = ROOT / "web/observatory/dist"
    if not (web / "index.html").is_file():
        raise SystemExit("Build web/observatory before freezing the service.")
    (ROOT / "build").mkdir(exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix="desktop-", dir=ROOT / "build"))
    subprocess.run(
        [
            sys.executable,
            "-m",
            "PyInstaller",
            "--onedir",
            "--noupx",
            "--name",
            "Observatory",
            "--log-level",
            "WARN",
            "--distpath",
            str(stage),
            "--specpath",
            str(stage),
            "--workpath",
            str(stage / "work"),
            "--paths",
            str(ROOT),
            "--add-data",
            f"{web};web/observatory/dist",
            "--hidden-import",
            "uvicorn.protocols.http.h11_impl",
            "--hidden-import",
            "uvicorn.loops.asyncio",
            "--hidden-import",
            "uvicorn.lifespan.on",
            "--exclude-module",
            "pytest",
            "--exclude-module",
            "mypy",
            str(ROOT / "scripts/observatory_desktop.py"),
        ],
        cwd=ROOT,
        check=True,
    )
    bundle = stage / "Observatory"
    for relative in (
        "Start-Observatory.cmd",
        "Stop-Observatory.cmd",
        "LICENSE",
        "docs/observatory-offline.md",
        "docs/observatory-engine.md",
        "docs/observatory-demo.md",
    ):
        shutil.copy2(ROOT / relative, bundle)
    copy_notices(bundle)
    smoke(bundle)
    destination.parent.mkdir(exist_ok=True)
    bundle.rename(destination)
    print(f"Windows portable package: {destination}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--name", default="Observatory-C0")
    build(parser.parse_args().name)
