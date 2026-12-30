"""Narrow process and network boundaries for the optional ORBIT workbench."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import http.client
import json
import os
import subprocess
import sys
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

type Row = dict[str, Any]
MAX_INPUT = 8 * 1024**2
MAX_OUTPUT = 64 * 1024**2


class OrbitError(Exception):
    def __init__(self, code: str, message: str, status: int = 422):
        super().__init__(message)
        self.code, self.status = code, status

    def public(self) -> Row:
        return {"code": self.code, "message": str(self)}


def encode(value: object) -> bytes:
    return json.dumps(
        value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":")
    ).encode("utf-8")


def digest(value: object) -> str:
    return hashlib.sha256(encode(value)).hexdigest()


def parse(data: bytes) -> Row:
    def distinct(pairs: list[tuple[str, Any]]) -> Row:
        obj = dict(pairs)
        if len(obj) != len(pairs):
            raise ValueError("duplicate key")
        return obj

    try:
        obj = json.loads(data.decode("utf-8"), object_pairs_hook=distinct)
        if not isinstance(obj, dict):
            raise ValueError("an object is required")
        encode(obj)  # Also reject numeric overflow, NaN and unpaired surrogates.
        return obj
    except (ValueError, UnicodeError, OverflowError, RecursionError) as exc:
        raise OrbitError("INVALID_JSON", "需要合法、无重复键的 UTF-8 JSON 对象") from exc


def python(root: Path) -> Path:
    return root / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def child_env() -> dict[str, str]:
    # No API tokens, proxy settings, Python overrides or host database endpoints.
    keys = (
        "SYSTEMROOT",
        "WINDIR",
        "COMSPEC",
        "TEMP",
        "TMP",
        "TMPDIR",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "HOME",
        "LANG",
        "LC_ALL",
    )
    return {k: os.environ[k] for k in keys if k in os.environ} | {
        "OPENBLAS_NUM_THREADS": "1",
        "OMP_NUM_THREADS": "1",
        "MKL_NUM_THREADS": "1",
    }


async def stop_process(proc: asyncio.subprocess.Process) -> None:
    if proc.returncode is None:
        with contextlib.suppress(ProcessLookupError):
            proc.kill()
    await proc.wait()


@dataclass(frozen=True)
class Lab:
    root: Path

    @property
    def available(self) -> bool:
        return (
            python(self.root).is_file()
            and (self.root / "gpu_scheduler_lab/orbit/__main__.py").is_file()
        )

    async def run(
        self, *args: str, timeout: float = 45, progress: Callable[[Row], None] | None = None
    ) -> Row:
        if not self.available:
            raise OrbitError("LAB_UNAVAILABLE", "找不到 Lab 解释器或研究入口，请检查安装", 503)
        try:
            process = await asyncio.create_subprocess_exec(
                python(self.root),
                "-E",
                "-s",
                "-B",
                "-u",
                "-X",
                "utf8",
                "-m",
                "gpu_scheduler_lab.orbit",
                *args,
                cwd=self.root,
                env=child_env(),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                limit=262144,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError as exc:
            raise OrbitError("LAB_UNAVAILABLE", "无法启动 Lab 进程", 503) from exc
        job = None
        try:
            try:
                job = bound_process(process.pid)
            except (ImportError, OSError) as exc:
                raise OrbitError("LAB_LIMIT", "无法约束 Lab 子进程，请检查本地安装", 503) from exc
            assert process.stdout
            latest: Row = {}
            async with asyncio.timeout(timeout):
                while line := await process.stdout.readline():
                    latest = parse(line)
                    if "error" in latest:
                        error = latest["error"]
                        raise OrbitError(str(error["code"]), str(error["message"])[:300])
                    if progress:
                        progress(latest)
                if await process.wait() or not latest:
                    raise OrbitError("LAB_EXIT", "Lab 异常退出，未生成完整结果", 502)
                return latest
        except TimeoutError as exc:
            raise OrbitError("LAB_TIMEOUT", "实验超过时限，已停止 Lab", 408) from exc
        except (ValueError, KeyError, TypeError) as exc:
            raise OrbitError("LAB_PROTOCOL", "无法解析 Lab 进度", 502) from exc
        finally:
            await stop_process(process)
            if job is not None:
                job.Close()


def bound_process(pid: int) -> Any:
    """Cap Lab memory independently from the control plane and API."""
    cap = 2 * 1024**3
    if sys.platform.startswith("linux"):
        import resource

        with contextlib.suppress(ProcessLookupError):
            _, hard = resource.prlimit(pid, resource.RLIMIT_AS)
            if hard != resource.RLIM_INFINITY:
                cap = min(cap, hard)
            resource.prlimit(pid, resource.RLIMIT_AS, (cap, cap))
    elif os.name == "nt":
        import pywintypes
        import win32api
        import win32con
        import win32job

        job = None
        try:
            job = win32job.CreateJobObject(None, f"ORBIT-{uuid.uuid4().hex}")
            category = win32job.JobObjectExtendedLimitInformation
            limits = win32job.QueryInformationJobObject(job, category)
            limits["BasicLimitInformation"]["LimitFlags"] = (
                win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                | win32job.JOB_OBJECT_LIMIT_PROCESS_MEMORY
            )
            limits["ProcessMemoryLimit"] = cap
            win32job.SetInformationJobObject(job, category, limits)
            target = win32api.OpenProcess(
                win32con.PROCESS_SET_QUOTA | win32con.PROCESS_TERMINATE, False, pid
            )
            try:
                win32job.AssignProcessToJobObject(job, target)
            finally:
                target.Close()
        except pywintypes.error as exc:
            if job is not None:
                job.Close()
            raise OrbitError("LAB_LIMIT", "无法为 Lab 设置进程限制，已中止本次运行", 503) from exc
        return job
    return None


def mini_error(status: int) -> OrbitError:
    message = {
        401: "请提供有效的 Mini 项目密钥",
        403: "项目权限不足或当前环境禁止写入",
        404: "Mini 未提供所需的 ORBIT 接口",
        409: "版本或库存发生变化，请重新采集并核对当前策略",
        422: "Mini 拒绝了此项参数",
    }.get(status, "控制面未确认操作，请重新核对版本及审计记录")
    return OrbitError("MINI_REJECTED", message, status if 400 <= status < 500 else 502)


class Demo:
    """One serialized private control plane. A failed write is never replayed automatically."""

    def __init__(self, root: Path, state: Path):
        self.root, self.state = root, state
        self.lock = asyncio.Lock()
        self.proc: asyncio.subprocess.Process | None = None

    async def _read(self) -> Row:
        assert self.proc and self.proc.stdout
        line = await self.proc.stdout.readline()
        if not line:
            raise EOFError
        return parse(line)

    async def request(self, operation: str, data: Row | None = None) -> Row:
        async with self.lock:
            try:
                async with asyncio.timeout(150):
                    if not self.proc or self.proc.returncode is not None:
                        self.proc = await asyncio.create_subprocess_exec(
                            python(self.root),
                            "-E",
                            "-s",
                            "-B",
                            "-u",
                            "-X",
                            "utf8",
                            "-m",
                            "scripts.orbit_demo",
                            "--state",
                            self.state,
                            cwd=self.root,
                            env=child_env(),
                            stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL,
                            limit=MAX_INPUT,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                        )
                        if not (await self._read())["data"]["ready"]:
                            raise EOFError
                    assert self.proc.stdin
                    self.proc.stdin.write(encode({"op": operation, "data": data or {}}) + b"\n")
                    await self.proc.stdin.drain()
                    response = await self._read()
            except (
                asyncio.CancelledError,
                OSError,
                EOFError,
                ValueError,
                KeyError,
                OrbitError,
            ) as exc:
                await self.close()
                if isinstance(exc, asyncio.CancelledError):
                    raise
                raise OrbitError(
                    "MINI_UNAVAILABLE", "演示控制面未连接，请检查安装并核对状态", 503
                ) from exc
            if response.get("status") != 200:
                if response.get("status") == 503 and response.get("error") == "MINI_CLOCK":
                    await self.close()
                    raise OrbitError(
                        "MINI_CLOCK", "演示库时钟回拨，待系统时间稳定后重新连接并核对任务", 503
                    )
                if response.get("status") == 401:
                    # A fresh process issues a new short-lived key on the next request.
                    await self.close()
                raise mini_error(response.get("status", 500))
            return response["data"]

    async def close(self) -> None:
        proc, self.proc = self.proc, None
        if proc is None:
            return
        if proc.stdin:
            proc.stdin.close()
        try:
            await asyncio.wait_for(proc.wait(), 5)
        except TimeoutError:
            await stop_process(proc)


class Connected:
    """An explicitly configured loopback Mini endpoint, never a URL from browser input."""

    def __init__(self, url: str, key: str):
        parts = urlsplit(url)
        if (
            parts.scheme != "http"
            or parts.hostname not in {"localhost", "127.0.0.1"}
            or parts.username is not None
            or parts.password is not None
            or not parts.port
            or parts.path not in {"", "/"}
            or parts.query
            or parts.fragment
        ):
            raise ValueError("Mini URL must be http://127.0.0.1:PORT")
        self.port = parts.port
        self.key = key

    def _request(self, operation: str, data: Row | None) -> Row:
        paths = {
            "policy": "orbit/policy",
            "snapshot": "orbit/snapshot",
            "whoami": "auth/whoami",
            "preview": "orbit/policy/preview",
            "shadow": "orbit/policy/shadow",
            "apply": "orbit/policy/apply",
            "rollback": "orbit/policy/rollback",
        }
        if operation not in paths:
            raise OrbitError("DEMO_ONLY", "该操作只对隔离演示开放", 403)
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=12)
        try:
            conn.request(
                "GET" if data is None else "POST",
                "/api/v1/" + paths[operation],
                body=encode(data) if data is not None else None,
                headers={"X-API-Key": self.key, "Content-Type": "application/json"},
            )
            response = conn.getresponse()
            if response.status != 200:
                raise mini_error(response.status)
            raw = response.read(MAX_INPUT + 1)
            if len(raw) > MAX_INPUT:
                raise OrbitError("MINI_LIMIT", "控制面响应过大，需缩小项目范围")
            return parse(raw)
        except (OSError, http.client.HTTPException) as exc:
            raise OrbitError("MINI_UNAVAILABLE", "Mini 未响应，请核对控制面状态", 503) from exc
        finally:
            conn.close()

    async def request(self, operation: str, data: Row | None = None) -> Row:
        return await asyncio.to_thread(self._request, operation, data)
