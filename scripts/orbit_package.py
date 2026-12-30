"""Assemble the ORBIT source distribution from three clean Git checkouts and a built UI.

Python 3.12 and Git are sufficient for packaging. Build the Observatory UI first,
keeping its locked runtime dependency licenses available in node_modules.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import stat
import subprocess
import tomllib
import unicodedata
from pathlib import Path
from typing import Any
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
WEB = "web/observatory"
MANIFEST = "ORBIT-MANIFEST.json"
PROJECTS = {
    "Observatory": ("mini-ai-cloud-observatory", "scripts/orbit.py"),
    "Mini-AI-Cloud": ("mini-ai-cloud", "scripts/orbit_demo.py"),
    "GPU-Scheduler-Lab": ("gpu-scheduler-lab", "gpu_scheduler_lab/orbit/__main__.py"),
}
RUNTIME = {"react", "react-dom", "lucide-react", "scheduler"}
SOURCE_SUFFIXES = {
    ".cmd",
    ".css",
    ".html",
    ".ini",
    ".js",
    ".json",
    ".lock",
    ".mako",
    ".md",
    ".mjs",
    ".patch",
    ".ps1",
    ".py",
    ".sh",
    ".svg",
    ".toml",
    ".tpl",
    ".ts",
    ".tsx",
    ".txt",
    ".yaml",
    ".yml",
}
SOURCE_NAMES = {
    ".dockerignore",
    ".gitattributes",
    ".gitignore",
    ".python-version",
    "Dockerfile",
    "LICENSE",
    "Makefile",
}
FIXTURES = {
    "tests/fixtures/inventory/nvidia-smi.csv",
    "tests/fixtures/alibaba_trace_sample/job_info_df.csv",
    "tests/fixtures/alibaba_trace_sample/node_info_df.csv",
}
PRIVATE_PATH = re.compile(
    r"(^|/)(?:\.git|\.ai|\.env(?:\.[^/]*)?|\.venv|venv|node_modules|__pycache__|"
    r"\.pytest_cache|\.mypy_cache|\.ruff_cache|\.ssh|\.aws|\.orbit|\.storm|"
    r"build|temp|tmp|logs?|archives|results|data|datasets?|dist|"
    r"id_(?:rsa|dsa|ecdsa|ed25519)|(?:credentials?|secrets?|private[-_]key)(?:\.(?:json|ya?ml|ini|txt))?)"
    r"(?:/|$)",
    re.IGNORECASE,
)
SENSITIVE = re.compile(
    rb"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|"
    rb"\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{30,}"
    rb"|mkc_[0-9a-f]{16}_[A-Za-z0-9_-]{43}|sk-(?:proj-)?[A-Za-z0-9_-]{32,})\b|"
    rb"(?i:\b(?:api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|"
    rb"client[_-]?secret|secret[_-]?key|private[_-]?key)[\"']?\s*[:=]\s*"
    rb"(?:[\"'][A-Za-z0-9_+./=-]{20,}[\"']|[A-Za-z0-9_+-]{20,}(?=\s|$))|"
    rb"\bbearer\s+[A-Za-z0-9_+./=-]{30,})|"
    rb"(?i:(?:[a-z]:[\\/]+(?:users|projects)[\\/]|/(?:home|users)/[\w.-]+/))"
)

type Files = dict[str, bytes]
type Row = dict[str, Any]


class PackageError(ValueError):
    """An input is unsuitable for distribution."""


def require(value: object, message: str) -> None:
    if not value:
        raise PackageError(message)


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def json_object(data: bytes) -> Row:
    def unique(items: list[tuple[str, Any]]) -> Row:
        result = dict(items)
        require(len(result) == len(items), "Duplicate key in JSON metadata")
        return result

    result = json.loads(data.decode("utf-8"), object_pairs_hook=unique)
    require(isinstance(result, dict), "Expected a JSON object")
    return result


def safe_path(name: str) -> None:
    for part in name.split("/"):
        require(
            part
            and part not in {".", ".."}
            and not part.endswith((" ", "."))
            and not re.search(r'[<>:"\\|?*\x00-\x1f]', part)
            and not re.fullmatch(
                r"(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?", part, re.IGNORECASE
            ),
            "Unsafe or non-portable archive path",
        )


def check_names(files: Files) -> None:
    seen: dict[str, str] = {}
    for name in files:
        safe_path(name)
        parts = name.split("/")
        for end in range(1, len(parts) + 1):
            prefix = "/".join(parts[:end])
            key = unicodedata.normalize("NFC", prefix).casefold()
            require(seen.setdefault(key, prefix) == prefix, "Case or Unicode path collision")
            require(prefix == name or prefix not in files, "File and directory path collision")


def include_source(name: str) -> bool:
    # Old videos, browser screenshots and archived runs are separate evidence, not source.
    if (
        name.startswith(("docs/storm-evidence/", "docs/storm-media/", "evidence/"))
        or name in {".env.example", "docs/benchmark.json", "docs/security-alerts.csv"}
        or (
            name.startswith(("docs/", WEB + "/e2e/snapshots/"))
            and name.endswith((".png", ".gif", ".mp4"))
        )
    ):
        return False
    require(not PRIVATE_PATH.search(name), f"Private or generated path: {name}")
    leaf = Path(name)
    require(
        name in FIXTURES or leaf.name in SOURCE_NAMES or leaf.suffix in SOURCE_SUFFIXES,
        f"Unsupported source file: {name}",
    )
    if leaf.suffix == ".json":
        require(
            name.startswith(
                (
                    "contracts/",
                    "runtime_profiles/",
                    "tests/fixtures/",
                    "scenarios/",
                    "study/",
                    "deploy/helm/",
                    "benchmarks/",
                    "grafana/dashboards/",
                    WEB + "/",
                )
            ),
            f"Unexpected data file: {name}",
        )
    return True


def check_text(name: str, data: bytes) -> None:
    require(
        b"\0" not in data and not data.startswith(b"version https://git-lfs.github.com/spec/"),
        f"Binary or LFS pointer: {name}",
    )
    require(not SENSITIVE.search(data), f"Private data marker: {name}")
    try:
        data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise PackageError(f"Non-UTF-8 member: {name}") from exc


def git(repo: Path, *args: str, stdin: bytes = b"") -> bytes:
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("GIT_")}
    env.update(
        GIT_OPTIONAL_LOCKS="0",
        GIT_NO_REPLACE_OBJECTS="1",
        GIT_NO_LAZY_FETCH="1",
        GIT_TERMINAL_PROMPT="0",
    )
    proc = subprocess.run(
        ["git", "-C", str(repo), *args],
        input=stdin,
        capture_output=True,
        env=env,
        check=False,
    )
    require(proc.returncode == 0, f"Local Git command failed: {args[0]}")
    return proc.stdout


def head(repo: Path) -> str:
    require(
        not git(repo, "status", "--porcelain=v1", "-z", "--untracked-files=all"),
        "Refusing a dirty checkout",
    )
    commit = git(repo, "rev-parse", "--verify", "HEAD^{commit}").decode().strip()
    require(re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", commit), "Invalid Git commit")
    return commit


def sources(repo: Path, folder: str, commit: str) -> tuple[Files, Row]:
    requests = []
    for entry in git(repo, "ls-tree", "-rz", "--full-tree", commit).split(b"\0")[:-1]:
        meta, raw = entry.split(b"\t", 1)
        mode, kind, oid = meta.split()
        require(kind == b"blob" and mode in {b"100644", b"100755"}, "Non-regular Git member")
        name = raw.decode("utf-8")
        safe_path(name)
        if include_source(name):
            requests.append((oid, name))
    stream = io.BytesIO(
        git(repo, "cat-file", "--batch", stdin=b"".join(oid + b"\n" for oid, _ in requests))
    )
    files = {}
    for oid, name in requests:
        actual, kind, raw_size = stream.readline().split()
        require(oid == actual and kind == b"blob", "Unexpected Git object")
        size = int(raw_size)
        data = stream.read(size)
        require(len(data) == size and stream.read(1) == b"\n", "Truncated Git object")
        check_text(name, data)
        files[name] = data
    require(not stream.read(1), "Trailing data from Git")
    project, entrypoint = PROJECTS[folder]
    required = {"pyproject.toml", "uv.lock", "LICENSE", "README.md", entrypoint}
    require(all(files.get(path) for path in required), f"Incomplete {folder} project")
    meta = tomllib.loads(files["pyproject.toml"].decode())["project"]
    require(
        meta["name"] == project and re.fullmatch(r"\d+\.\d+\.\d+", meta["version"]),
        f"Wrong project or release version: {folder}",
    )
    packages = tomllib.loads(files["uv.lock"].decode())["package"]
    require(
        [p["version"] for p in packages if p["name"] == project] == [meta["version"]],
        f"Stale uv.lock: {folder}",
    )
    return files, {
        "version": meta["version"],
        "commit": commit,
        "source_files": len(files),
        "tree": git(repo, "rev-parse", commit + "^{tree}").decode().strip(),
        "uv_lock_sha256": sha(files["uv.lock"]),
    }


def regular(path: Path, *, directory: bool = False) -> None:
    require(
        not path.is_symlink()
        and not path.is_junction()
        and (path.is_dir() if directory else path.is_file() and path.stat().st_nlink == 1),
        "Missing, linked or non-regular build input",
    )


def notices(web: Path, packages: Row) -> bytes:
    """Retain permission and copyright texts for the libraries in the Vite output."""
    modules = web / "node_modules"
    regular(modules, directory=True)
    runtime = {name for name, pkg in packages.items() if name and not pkg.get("dev")}
    require(
        runtime == {"node_modules/" + name for name in RUNTIME},
        "Review changed frontend runtime dependencies before distribution",
    )
    entries = []
    for name in sorted(RUNTIME):
        folder = modules / name
        regular(folder, directory=True)
        regular(folder / "package.json")
        regular(folder / "LICENSE")
        installed = json_object((folder / "package.json").read_bytes())
        version = packages["node_modules/" + name]["version"]
        require(
            installed["name"] == name and installed["version"] == version,
            f"Installed version differs from package-lock.json: {name}",
        )
        text = (folder / "LICENSE").read_text("utf-8").strip()
        require(
            "copyright" in text.lower() and "permission" in text.lower(),
            f"Missing runtime license text: {name}",
        )
        entries.append(f"{name} {version}\n\n{text}\n")
    result = "\n--------------------\n\n".join(entries).encode()
    check_text("THIRD-PARTY-NOTICES.txt", result)
    return result


def frontend(repo: Path, files: Files, metadata: Row) -> Files:
    web = repo / WEB
    dist = web / "dist"
    for folder in (web.parent, web, dist, dist / "assets"):
        regular(folder, directory=True)
    payload = {}
    for folder in (dist, dist / "assets"):
        for file in folder.iterdir():
            if file == dist / "assets":
                continue
            regular(file)
            name = file.relative_to(dist).as_posix()
            require(
                name in {"index.html", "mark.svg", "observatory.json"}
                or re.fullmatch(r"assets/[A-Za-z0-9_.-]+\.(js|css|svg)", name),
                "Unexpected file in Vite output",
            )
            payload[name] = file.read_bytes()
            check_text(name, payload[name])
    require(
        all(payload.get(k) for k in ("index.html", "mark.svg", "observatory.json"))
        and any(k.endswith(".js") for k in payload),
        "Incomplete frontend",
    )
    manifest = json_object(payload["observatory.json"])
    app = json_object(files[WEB + "/package.json"])
    lock = json_object(files[WEB + "/package-lock.json"])
    info = lock["packages"][""]
    require(
        app["name"] == info["name"] == lock["name"] == "@mini-ai-cloud/observatory"
        and manifest["version"]
        == app["version"]
        == lock["version"]
        == info["version"]
        == metadata["version"]
        and manifest["api"] == "mini.observatory/v1",
        "Frontend release or API version mismatch",
    )
    require(
        manifest["files"]
        == {name: sha(data) for name, data in payload.items() if name != "observatory.json"},
        "Frontend files or checksums do not match observatory.json",
    )
    metadata.update(
        package_lock_sha256=sha(files[WEB + "/package-lock.json"]),
        dist_manifest_sha256=sha(payload["observatory.json"]),
    )
    return {WEB + "/dist/" + name: data for name, data in payload.items()} | {
        "THIRD-PARTY-NOTICES.txt": notices(web, lock["packages"])
    }


def entrypoints() -> Files:
    windows = "@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n"
    storm = r"""set "PYTHONHOME="
set "PYTHONPATH="
set "VIRTUAL_ENV="
for %%R in (Observatory Mini-AI-Cloud GPU-Scheduler-Lab) do (
    if not exist "%~dp0%%R\.venv\Scripts\python.exe" goto prepare
)
goto verify
:prepare
call "%~dp0SETUP.cmd"
if errorlevel 1 exit /b 1
:verify
call "%~dp0Observatory\ORBIT.cmd" verify >nul
if errorlevel 1 exit /b 1
"%~dp0Observatory\Storm.cmd" %*
"""
    return {
        "ORBIT.cmd": (windows + '"%~dp0Observatory\\ORBIT.cmd" %*\r\n').encode(),
        "SETUP.cmd": (windows + '"%~dp0Observatory\\ORBIT.cmd" setup %*\r\n').encode(),
        "STORM.cmd": (windows + storm.replace("\n", "\r\n")).encode(),
        "orbit.sh": b'#!/usr/bin/env bash\nset -eu\nexec bash "$(dirname -- "$0")/Observatory/orbit.sh" "$@"\n',
    }


def assemble(observatory: Path, mini: Path, lab: Path) -> Files:
    roots = {"Observatory": observatory, "Mini-AI-Cloud": mini, "GPU-Scheduler-Lab": lab}
    revisions = {}
    for name, repo in roots.items():
        regular(repo, directory=True)
        top = Path(git(repo, "rev-parse", "--show-toplevel").decode().strip())
        require(top.samefile(repo), f"Use the Git root of {name}")
        revisions[name] = head(repo)
    members = entrypoints()
    projects = {}
    for name, repo in roots.items():
        files, projects[name] = sources(repo, name, revisions[name])
        if name == "Observatory":
            require(
                all(files.get(k) for k in ("ORBIT.cmd", "Storm.cmd", "orbit.sh", "docs/orbit.md")),
                "Missing Observatory launchers or installation guide",
            )
            members["INSTALL.md"] = files["docs/orbit.md"]
            extra = frontend(repo, files, projects[name])
            require(not files.keys() & extra.keys(), "Tracked frontend output or notices")
            files.update(extra)
        members.update({name + "/" + key: data for key, data in files.items()})
    for name, repo in roots.items():
        require(head(repo) == revisions[name], "Checkout changed while packaging")
    check_names(members)
    manifest = {
        "contract_version": "orbit.package/v1",
        "hardware": "REAL_HW_NOT_RUN",
        "repositories": projects,
        "files": {path: sha(data) for path, data in members.items()},
    }
    members[MANIFEST] = (json.dumps(manifest, sort_keys=True, indent=2) + "\n").encode()
    return members


def build(observatory: Path, mini: Path, lab: Path, output: Path) -> Row:
    require(
        output.suffix.lower() == ".zip" and not output.exists() and not output.is_symlink(),
        "Choose a new ZIP file",
    )
    members = assemble(observatory, mini, lab)
    buffer = io.BytesIO()
    with ZipFile(buffer, "w") as archive:
        for name, data in sorted(members.items()):
            entry = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (stat.S_IFREG | (0o755 if name.endswith(".sh") else 0o644)) << 16
            archive.writestr(entry, data, compress_type=ZIP_DEFLATED, compresslevel=6)
    with ZipFile(buffer) as archive:
        require(
            archive.namelist() == sorted(members)
            and all(archive.read(name) == data for name, data in members.items()),
            "ZIP member verification failed",
        )
    payload = buffer.getvalue()
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("xb") as stream:
        stream.write(payload)
    require(sha(output.read_bytes()) == sha(payload), "ZIP read-back verification failed")
    return {
        "files": len(members),
        "bytes": len(payload),
        "sha256": sha(payload),
        "repositories": json_object(members[MANIFEST])["repositories"],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--mini", required=True, type=Path)
    parser.add_argument("--lab", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    try:
        report = build(ROOT, args.mini, args.lab, args.output)
    except PackageError as exc:
        raise SystemExit(f"ORBIT: {exc}") from None
    except (KeyError, OSError, TypeError, ValueError) as exc:
        raise SystemExit(f"ORBIT: invalid or unavailable input ({type(exc).__name__})") from None
    print(json.dumps(report, sort_keys=True))


if __name__ == "__main__":
    main()
