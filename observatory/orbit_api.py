"""Optional same-origin API. Standalone Observatory does not start either peer."""

from __future__ import annotations

import asyncio
import contextlib
import os
import re
import subprocess
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from observatory.orbit_control import Control, record, replay, review, rollback
from observatory.orbit_history import from_history
from observatory.orbit_process import (
    Connected,
    Demo,
    Lab,
    OrbitError,
    Row,
    bound_process,
    child_env,
    digest,
    encode,
    parse,
    python,
    stop_process,
)
from observatory.orbit_report import report
from observatory.orbit_store import Experiments


class Trial(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    source: Literal["snapshot", "synthetic", "scenario", "trace"]
    snapshot_id: str | None = None
    scenario: str | None = None
    policies: list[str] = Field(min_length=1, max_length=8)
    seeds: list[int] = Field(default_factory=lambda: [42], min_length=1, max_length=8)
    params: Row = Field(default_factory=dict)
    timeout_seconds: int = Field(default=120, ge=1, le=600)
    options: Row = Field(default_factory=lambda: {"goal": "latency"})

    @model_validator(mode="after")
    def consistent(self) -> Trial:
        if (self.source == "snapshot") != (self.snapshot_id is not None):
            raise ValueError("请选择匹配的快照")
        if (self.source == "scenario") != (self.scenario is not None):
            raise ValueError("请选择有效的场景")
        if len(set(self.policies)) != len(self.policies) or any(len(p) > 64 for p in self.policies):
            raise ValueError("策略名称重复或无效")
        if len(set(self.seeds)) != len(self.seeds) or not all(0 <= s < 2**31 for s in self.seeds):
            raise ValueError("种子需要是不同的 0 到 2147483647 之间的整数")
        return self


async def _body(request: Request, *allowed: str) -> Row:
    body = parse(await request.body())
    if body.keys() - set(allowed):
        raise OrbitError("UNKNOWN_FIELD", "请求包含未授权字段")
    return body


class Workbench:
    def __init__(self, root: Path, mini: Path, lab: Path, endpoint: str | None):
        self.root, self.mini, self.endpoint = root, mini, endpoint
        self.lab = Lab(lab)
        self.demo = None if endpoint else Demo(mini, root / "control")
        self.slots = asyncio.Semaphore(2)
        self.projects: dict[str, Experiments] = {}
        self.catalog: Row = {}

    def workspace(self, scope: str) -> Experiments:
        if scope not in self.projects:
            self.projects[scope] = Experiments(self.root / scope, self.lab, self.slots)
        return self.projects[scope]

    async def access(self, request: Request) -> tuple[Experiments, Control]:
        if self.demo:
            return self.workspace("demo"), self.demo
        key = request.headers.get("x-api-key", "")
        if not key or not key.isascii() or not key.isprintable() or len(key) > 512:
            raise OrbitError("AUTH_REQUIRED", "请登录本机 Mini 项目", 401)
        client = Connected(self.endpoint or "", key)
        user = await client.request("whoami")
        if (
            user.get("kind") != "api_key"
            or not user.get("project_id")
            or user.get("role") not in {"owner", "admin"}
        ):
            raise OrbitError("PERMISSION", "研究工作台需要项目管理员或所有者身份", 403)
        # Recheck the actual Mini read permissions on every request, including history.
        await client.request("policy")
        scope = digest([client.port, user["project_id"]])
        return self.workspace(scope), client

    async def trace(self) -> Row:
        if self.demo:
            return await self.demo.request("trace")
        # In connected mode the trace stays local. No calls to the connected control plane.
        if not python(self.mini).is_file():
            raise OrbitError("TRACE_SOURCE", "缺少用于投影样本的 Mini 环境", 503)
        proc = await asyncio.create_subprocess_exec(
            python(self.mini),
            "-E",
            "-s",
            "-B",
            "-X",
            "utf8",
            "-m",
            "scripts.orbit_demo",
            "--trace",
            cwd=self.mini,
            env=child_env(),
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        job = None
        try:
            job = bound_process(proc.pid)
            data, _ = await asyncio.wait_for(proc.communicate(), 90)
            if proc.returncode:
                raise OrbitError("TRACE_SOURCE", "无法核对 PAI 历史投影")
            return parse(data)
        except (ImportError, OSError) as exc:
            raise OrbitError("TRACE_SOURCE", "本地样本投影未完成", 503) from exc
        finally:
            await stop_process(proc)
            if job is not None:
                job.Close()

    @contextlib.asynccontextmanager
    async def lifespan(self, app: FastAPI):
        if self.demo:
            self.workspace("demo")
        try:
            yield
        finally:
            for store in self.projects.values():
                await store.close()
            if self.demo:
                await self.demo.close()


def install(app: FastAPI, static: Path, version: str) -> None:
    work = Workbench(
        Path(os.environ["ORBIT_STATE"]).resolve(),
        Path(os.environ["ORBIT_MINI"]).resolve(),
        Path(os.environ["ORBIT_LAB"]).resolve(),
        os.getenv("ORBIT_MINI_URL"),
    )
    app.state.orbit = work
    router = APIRouter(prefix="/orbit/v1", lifespan=work.lifespan)
    access = Depends(work.access)

    @app.exception_handler(OrbitError)
    async def problem(request: Request, exc: OrbitError) -> JSONResponse:
        return JSONResponse({"error": exc.public()}, status_code=exc.status)

    @app.get("/orbit", include_in_schema=False)
    def index() -> FileResponse:
        return FileResponse(static / "index.html")

    @router.get("/instance", include_in_schema=False)
    async def instance() -> Row:
        # The launcher checks this public identifier before reusing a loopback port.
        return {"id": getattr(app.state, "orbit_instance", None)}

    @router.get("/status")
    async def status(request: Request) -> Row:
        info: Row = {
            "mode": "demo" if work.demo else "connected",
            "version": version,
            "policy": None,
            "mini": False,
            "lab": False,
            "scenarios": [],
        }
        problems: list[str] = []
        if work.lab.available:
            try:
                if not work.catalog:
                    async with work.slots:
                        work.catalog = await work.lab.run("--catalog")
                info.update(
                    lab=True,
                    scenarios=work.catalog["scenarios"],
                    engine=work.catalog["engine_version"],
                )
            except OrbitError as exc:
                problems.append(str(exc))
        else:
            problems.append("Lab 未安装，仍可查看历史和回滚策略")
        if not work.demo and not request.headers.get("x-api-key"):
            return info | {"requires_key": True}
        store, mini = await work.access(request)
        try:
            info.update(policy=await mini.request("policy"), mini=True)
        except OrbitError as exc:
            problems.append(str(exc))
        if problems or store.issues:
            info["problem"] = " · ".join(problems + store.issues[:2])
        return info

    @router.get("/snapshots")
    async def snapshots(ctx=access) -> Row:
        store, _ = ctx
        return {
            "items": [
                {
                    k: s[k]
                    for k in (
                        "id",
                        "created_at",
                        "source",
                        "workers",
                        "tasks",
                        "digest",
                        "version",
                        "online",
                    )
                }
                for s in store.listing(store.index)
            ]
        }

    @router.get("/snapshots/{sid}")
    async def snapshot(sid: str, ctx=access) -> Row:
        return ctx[0].snapshot(sid)

    @router.get("/snapshots/{sid}/export")
    async def export_snapshot(sid: str, ctx=access) -> Response:
        return Response(
            encode(ctx[0].snapshot(sid)["snapshot"]),
            media_type="application/json",
            headers={"Content-Disposition": f'attachment; filename="orbit-{sid}.json"'},
        )

    @router.post("/snapshots")
    async def capture(request: Request, ctx=access) -> Row:
        await _body(request)
        store, mini = ctx
        async with store.changes:
            snapshot = await mini.request("snapshot")
        return await store.capture(snapshot, online=True)

    @router.post("/snapshots/import")
    async def import_snapshot(request: Request, ctx=access) -> Row:
        body = await _body(request, "snapshot")
        if not isinstance(body.get("snapshot"), dict):
            raise OrbitError("INPUT", "请选择快照 JSON 文件")
        return await ctx[0].capture(body["snapshot"], online=False)

    @router.post("/snapshots/o6")
    @router.post("/snapshots/storm")
    async def history(request: Request, ctx=access) -> Row:
        kind = request.url.path.rsplit("/", 1)[1]
        body = await _body(request, "snapshot_id", "history" if kind == "o6" else "archive")
        return await from_history(ctx[0], kind, body)

    @router.post("/snapshots/fault")
    async def fault(request: Request, ctx=access) -> Row:
        body = await _body(request, "experiment_id")
        store, mini = ctx
        if not work.demo:
            raise OrbitError("DEMO_ONLY", "只能对隔离演示注入故障", 403)
        async with store.changes:
            row = store.entry(body["experiment_id"]) if body.get("experiment_id") else None
            if row and (
                row["status"] != "succeeded"
                or not store.index.get(row["request"].get("snapshot_id"), {}).get("online")
            ):
                raise OrbitError("NO_BASE", "故障对照需要当前控制面的实验")
            result = await mini.request("fault")
        captured = await store.capture(result.pop("snapshot"), online=False, **result)
        if row:
            record(store, row, "fault", {"id": captured["id"], **result})
        return captured

    @router.get("/experiments")
    async def experiments(ctx=access) -> Row:
        store, _ = ctx
        return {"items": store.listing(store.entries)}

    async def create(store: Experiments, body: Row, retry: str | None = None) -> Row:
        try:
            trial = Trial.model_validate(body).model_dump(exclude_none=True)
        except ValidationError as exc:
            raise OrbitError("INVALID_TRIAL", exc.errors()[0]["msg"][:220]) from exc
        trace = await work.trace() if trial["source"] == "trace" else None
        return store.create(trial, trace, retry_of=retry)

    @router.post("/experiments")
    async def start(request: Request, ctx=access) -> Row:
        return await create(ctx[0], parse(await request.body()))

    @router.get("/experiments/{rid}")
    async def experiment(rid: str, ctx=access) -> Response:
        data = await asyncio.to_thread(lambda: encode(ctx[0].details(rid)))
        return Response(data, media_type="application/json")

    @router.get("/experiments/{rid}/report")
    async def download(rid: str, ctx=access) -> Response:
        store, _ = ctx
        row = await asyncio.to_thread(store.details, rid)
        if row["status"] != "succeeded":
            raise OrbitError("NO_REPORT", "本次实验尚未产生完整结果", 409)
        sid = row["request"].get("snapshot_id")
        text = report(row, store.snapshot(sid) if sid else None)
        return Response(
            text,
            media_type="text/markdown",
            headers={"Content-Disposition": f'attachment; filename="orbit-{rid}.md"'},
        )

    @router.post("/experiments/{rid}/cancel")
    async def cancel(rid: str, request: Request, ctx=access) -> Row:
        await _body(request)
        return await ctx[0].cancel(rid)

    @router.post("/experiments/{rid}/retry")
    async def retry(rid: str, request: Request, ctx=access) -> Row:
        await _body(request)
        row = ctx[0].entry(rid)
        if row["status"] in {"queued", "running"}:
            raise OrbitError("BUSY", "当前实验尚未结束", 409)
        return await create(ctx[0], row["request"], rid)

    @router.post("/experiments/{rid}/evaluate")
    async def evaluate_again(rid: str, request: Request, ctx=access) -> Row:
        body = await _body(request, "options")
        if not isinstance(body.get("options"), dict):
            raise OrbitError("OPTIONS", "请提供评价目标")
        store, _ = ctx
        async with store.changes:
            row = store.entry(rid)
            if row["status"] != "succeeded":
                raise OrbitError("NO_RESULT", "实验尚未成功完成", 409)
            detail = await asyncio.to_thread(store.details, rid)
            await store.rate(row, detail["result"], body["options"])
            return store.details(rid)

    @router.post("/experiments/{rid}/preview")
    @router.post("/experiments/{rid}/shadow")
    @router.post("/experiments/{rid}/apply")
    async def change(rid: str, request: Request, ctx=access) -> Row:
        kind = request.url.path.rsplit("/", 1)[1]
        fields = ["policy"]
        if kind == "apply":
            fields.extend(("expected_version", "request_id", "confirm"))
        return await review(ctx[0], ctx[1], rid, kind, await _body(request, *fields))

    @router.post("/experiments/{rid}/replay")
    async def run_batch(rid: str, request: Request, ctx=access) -> Row:
        await _body(request)
        return await replay(ctx[0], ctx[1], rid)

    @router.post("/policy/rollback")
    async def restore(request: Request, ctx=access) -> Row:
        body = await _body(request, "experiment_id", "expected_version", "request_id", "confirm")
        rid = body.get("experiment_id")
        if not isinstance(rid, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", rid):
            raise OrbitError("EXPERIMENT_ID", "请提供当前版本关联的实验编号")
        return await rollback(ctx[0], ctx[1], rid, body)

    app.include_router(router)
