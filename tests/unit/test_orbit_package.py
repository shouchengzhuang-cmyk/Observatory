"""Create only miniature local Git repositories. No real release inputs are modified."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path
from zipfile import ZipFile

import pytest

from scripts import orbit
from scripts import orbit_package as package

type Repos = tuple[Path, Path, Path]


def write(root: Path, name: str, data: str | bytes) -> None:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data.encode() if isinstance(data, str) else data)


def git(root: Path, *args: str, data: bytes = b"") -> str:
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull)
    return (
        subprocess.run(
            [
                "git",
                "-C",
                str(root),
                "-c",
                "user.name=ORBIT fixture",
                "-c",
                "user.email=fixture@example.invalid",
                *args,
            ],
            input=data,
            env=env,
            check=True,
            capture_output=True,
        )
        .stdout.decode()
        .strip()
    )


def build_ui(repo: Path) -> None:
    web = repo / package.WEB
    app = {"name": "@mini-ai-cloud/observatory", "version": "1.2.3"}
    packages = {"": app}
    for name in sorted(package.RUNTIME):
        folder = "node_modules/" + name
        packages[folder] = {"version": "1.0.0"}
        write(web, folder + "/package.json", json.dumps({"name": name, "version": "1.0.0"}))
        write(web, folder + "/LICENSE", "Copyright fixture\r\nPermission for test only.\r\n")
    write(web, "package.json", json.dumps(app))
    write(web, "package-lock.json", json.dumps(app | {"packages": packages}))
    assets = {"index.html": b"<html></html>", "mark.svg": b"<svg/>", "assets/Orbit.js": b"1+1"}
    for path, data in assets.items():
        write(web, "dist/" + path, data)
    write(
        web,
        "dist/observatory.json",
        json.dumps(
            {
                "version": app["version"],
                "api": "mini.observatory/v1",
                "files": {name: hashlib.sha256(data).hexdigest() for name, data in assets.items()},
            }
        ),
    )


@pytest.fixture(scope="module")
def repos(tmp_path_factory: pytest.TempPathFactory) -> Repos:
    parent = tmp_path_factory.mktemp("git-inputs")
    obs, mini, lab = (parent / name for name in ("ui copy", "control", "engine"))
    for root, (project, marker) in zip((obs, mini, lab), package.PROJECTS.values(), strict=True):
        meta = f'name = "{project}"\nversion = "1.2.3"\n'
        write(root, "pyproject.toml", "[project]\n" + meta)
        write(root, "uv.lock", "[[package]]\n" + meta)
        write(root, "README.md", "Fixture\n")
        write(root, "LICENSE", "Copyright test\n")
        write(root, marker, "pass\n")
        write(root, ".gitignore", ".venv/\nnode_modules/\ndist/\n*.sqlite3\n")
        write(root, "docs/screenshot.png", b"\x00media")
        write(root, "private.sqlite3", b"never packaged")
        write(root, ".venv/bin/python", b"ignored")
        if root == obs:
            write(root, "docs/orbit.md", "Install instructions\n")
            write(root, "ORBIT.cmd", "@echo off\necho orbit-%*\nexit /b 0\n")
            write(root, "Storm.cmd", "@echo off\necho storm-%*\nexit /b 0\n")
            write(root, "orbit.sh", 'echo orbit-"$@"\n')
            build_ui(root)
        git(root, "init", "-q")
        git(root, "add", ".")
        git(root, "commit", "-q", "-m", "Test fixture")
    return obs, mini, lab


def test_reproducible_zip_and_launcher_readback(
    repos: Repos, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = tmp_path / "first.zip"
    second = tmp_path / "second.zip"
    summary = package.build(*repos, first)
    assert package.build(*repos, second) == summary
    assert first.read_bytes() == second.read_bytes()
    assert hashlib.sha256(first.read_bytes()).hexdigest() == summary["sha256"]
    with pytest.raises(package.PackageError):
        package.build(*repos, first)
    assert first.read_bytes() == second.read_bytes()
    destination = tmp_path / "unpacked kit"
    with ZipFile(first) as z:
        names = z.namelist()
        assert len(names) == len(set(names)) == summary["files"]
        assert names == sorted(names)
        assert {n.split("/")[0] for n in names} == set(package.PROJECTS) | {
            "ORBIT.cmd",
            "SETUP.cmd",
            "STORM.cmd",
            "orbit.sh",
            "INSTALL.md",
            package.MANIFEST,
        }
        assert not any(
            ".venv/" in n or "node_modules/" in n or n.endswith((".sqlite3", ".png")) for n in names
        )
        assert all(i.date_time == (1980, 1, 1, 0, 0, 0) for i in z.infolist())
        assert (z.getinfo("orbit.sh").external_attr >> 16) & 0o111
        manifest = json.loads(z.read(package.MANIFEST))
        assert manifest["files"] == {
            p: hashlib.sha256(z.read(p)).hexdigest() for p in names if p != package.MANIFEST
        }
        assert z.read("INSTALL.md") == z.read("Observatory/docs/orbit.md")
        assert z.read("Observatory/THIRD-PARTY-NOTICES.txt").count(b"Permission for test") == 4
        for name, repo in zip(package.PROJECTS, repos, strict=True):
            record = summary["repositories"][name]
            assert record["commit"] == git(repo, "rev-parse", "HEAD")
            assert record["version"] == "1.2.3"
            assert z.read(name + "/LICENSE") == b"Copyright test\n"
        z.extractall(destination)
    monkeypatch.setattr(orbit, "ROOT", destination / "Observatory")
    orbit.verify()
    write(destination, "Mini-AI-Cloud/README.md", "changed")
    with pytest.raises(orbit.LaunchError):
        orbit.verify()
    # Entrypoints call our fixture's echo-only scripts, never uv, npm or STORM.
    if os.name == "nt":
        for name, arg, expected in (
            ("ORBIT.cmd", "demo", "orbit-demo"),
            ("SETUP.cmd", "--offline", "orbit-setup --offline"),
            ("STORM.cmd", "status", "orbit-setup\nstorm-status"),
        ):
            out = subprocess.check_output(
                ["cmd.exe", "/d", "/c", name, arg], cwd=destination, text=True
            )
            assert out.strip() == expected
    else:
        out = subprocess.check_output(
            ["bash", "orbit.sh", "demo", "--offline"], cwd=destination, text=True
        )
        assert out.strip() == "orbit-demo --offline"


@pytest.mark.parametrize("path", ["new.py", "README.md"])
def test_changes_are_never_silently_packaged(repos: Repos, tmp_path: Path, path: str) -> None:
    copy = tmp_path / "edited"
    shutil.copytree(repos[0], copy)
    write(copy, path, "changed")
    target = tmp_path / "release.zip"
    with pytest.raises(package.PackageError, match="dirty"):
        package.build(copy, repos[1], repos[2], target)
    assert not target.exists()


def test_git_link_object_is_rejected_even_without_local_symlink_support(
    repos: Repos, tmp_path: Path
) -> None:
    root = tmp_path / "control"
    shutil.copytree(repos[1], root)
    oid = git(root, "hash-object", "-w", "--stdin", data=b"../outside")
    git(root, "update-index", "--add", "--cacheinfo", f"120000,{oid},linked.py")
    git(root, "commit", "-q", "-m", "Non-regular member")
    with pytest.raises(package.PackageError, match="Non-regular"):
        package.sources(root, "Mini-AI-Cloud", git(root, "rev-parse", "HEAD"))


def test_committed_objects_take_priority_and_versions_must_match(
    repos: Repos, tmp_path: Path
) -> None:
    root = tmp_path / "engine"
    shutil.copytree(repos[2], root)
    original = git(root, "rev-parse", "HEAD")
    write(root, "README.md", "uncommitted")
    files, _ = package.sources(root, "GPU-Scheduler-Lab", original)
    assert files["README.md"] == b"Fixture\n"
    write(root, "uv.lock", '[[package]]\nname = "gpu-scheduler-lab"\nversion = "0.0.1"\n')
    git(root, "add", "uv.lock")
    git(root, "commit", "-q", "-m", "Stale lock")
    with pytest.raises(package.PackageError, match="uv.lock"):
        package.sources(root, "GPU-Scheduler-Lab", git(root, "rev-parse", "HEAD"))


@pytest.mark.parametrize(
    "change", ["extra", "hash", "api", "version", "duplicate", "license", "dependency"]
)
def test_wrong_or_unlicensed_frontend_is_refused(tmp_path: Path, change: str) -> None:
    base = tmp_path / "ui"
    build_ui(base)
    web = base / package.WEB
    path = web / "dist/observatory.json"
    if change == "extra":
        write(web, "dist/assets/extra.js", "extra")
    elif change == "hash":
        write(web, "dist/assets/Orbit.js", "changed")
    elif change in {"api", "version"}:
        path.write_text(
            json.dumps(json.loads(path.read_bytes()) | {change: "stale"}), encoding="utf-8"
        )
    elif change == "duplicate":
        path.write_text('{"files": {}, "files": {}}', encoding="utf-8")
    elif change == "license":
        write(web, "node_modules/react/LICENSE", "")
    else:
        write(web, "node_modules/react/package.json", '{"name":"react","version":"0.0.0"}')
    files = {
        package.WEB + "/" + p: (web / p).read_bytes() for p in ("package.json", "package-lock.json")
    }
    with pytest.raises(package.PackageError):
        package.frontend(base, files, {"version": "1.2.3"})


@pytest.mark.parametrize("link", ["dist/assets", "node_modules/react"])
def test_directory_links_in_frontend_are_rejected(tmp_path: Path, link: str) -> None:
    build_ui(tmp_path)
    web = tmp_path / package.WEB
    original = web / link
    target = tmp_path / "external"
    original.rename(target)
    if os.name == "nt":
        import _winapi

        try:
            _winapi.CreateJunction(str(target), str(original))
        except OSError as exc:
            if exc.winerror not in (5, 1314):
                raise
            pytest.skip("Windows does not allow junctions on this volume")
    else:
        original.symlink_to(target, target_is_directory=True)
    files = {
        package.WEB + "/" + p: (web / p).read_bytes() for p in ("package.json", "package-lock.json")
    }
    with pytest.raises(package.PackageError, match="linked"):
        package.frontend(tmp_path, files, {"version": "1.2.3"})


def test_external_hardlink_cannot_be_shipped(tmp_path: Path) -> None:
    build_ui(tmp_path)
    web = tmp_path / package.WEB
    try:
        (tmp_path / "external.txt").hardlink_to(web / "dist/index.html")
    except OSError as exc:
        if os.name != "nt" or exc.winerror not in (5, 1314):
            raise
        pytest.skip("Windows does not allow hardlinks on this volume")
    with pytest.raises(package.PackageError, match="linked"):
        package.frontend(tmp_path, {}, {"version": "1.2.3"})


@pytest.mark.parametrize(
    "path",
    [
        ".env",
        ".env.local",
        ".git/config",
        "node_modules/lib/file.js",
        "run.log",
        "secrets.yaml",
        "state.sqlite3",
        "model.safetensors",
        "private_key.pem",
        "data/real.csv",
        ".venv/pyproject.toml",
        "experiments/user-output.json",
        "plugin.dll",
        "debug.pyc",
    ],
)
def test_rejects_non_source_and_private_paths(path: str) -> None:
    with pytest.raises(package.PackageError):
        package.include_source(path)


@pytest.mark.parametrize(
    "names",
    [
        ["../outside.py"],
        ["/absolute.py"],
        ["a:b.cmd"],
        ["A.txt", "a.txt"],
        ["cafe\u0301.txt", "caf\u00e9.txt"],
        [r"x\y.py"],
        ["con.md"],
        ["trailing. "],
        ["App", "app/file.py"],
    ],
)
def test_cross_platform_archive_paths_must_be_unambiguous(names: list[str]) -> None:
    with pytest.raises(package.PackageError):
        package.check_names(dict.fromkeys(names, b""))


@pytest.mark.parametrize(
    "payload",
    [
        b"\0binary",
        b"\xff",
        b"-----BEGIN " + b"PRIVATE KEY-----",
        b"ghp_" + b"B" * 36,
        b'{"access_token":"' + b"X" * 22 + b'"}',
        b"Authorization: Bearer " + b"X" * 33,
        b"c:" + b"/Users/" + b"example/file",
        b"version https://git-lfs.github.com/spec/v1",
    ],
)
def test_rejects_sensitive_markers_and_non_text(payload: bytes) -> None:
    with pytest.raises(package.PackageError):
        package.check_text("script.py", payload)


def test_credential_references_are_source() -> None:
    package.check_text("example.py", b"api_key = result.temporary_session.api_key")
