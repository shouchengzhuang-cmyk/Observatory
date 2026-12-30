"""Loopback scheduling experiments, optionally launched with the ORBIT workbench."""

import hashlib
import json
import os
import threading
from pathlib import Path
from typing import Literal, Self
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, model_validator
from starlette.exceptions import HTTPException
from starlette.middleware.base import RequestResponseEndpoint
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import Response

from observatory.diagnosis import diagnose
from observatory.engine.simulator import (
    SchedulingPolicy,
    SimulatedJob,
    SimulationConfig,
    TraceEvent,
    simulate,
)

VERSION = "0.5.0"
ENGINE = "mini-ai-cloud.simulator/obs-1"
STATIC = Path(__file__).resolve().parents[1] / "web" / "observatory" / "dist"
app = FastAPI(title="Observatory Lab", version=VERSION, docs_url=None, redoc_url=None)
slots = threading.BoundedSemaphore(4)


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class Cluster(StrictModel):
    worker_count: int = Field(ge=1, le=16)
    gpus_per_worker: int = Field(ge=1, le=16)
    worker_cpu_millicores: int = Field(ge=1, le=512000)
    worker_memory_mb: int = Field(ge=1, le=1048576)
    worker_concurrency: int = Field(ge=1, le=64)


class Job(StrictModel):
    id: int = Field(ge=1, le=99999)
    arrival_time: int = Field(ge=0, le=86400)
    duration_seconds: int = Field(ge=1, le=86400)
    gpu_count: int = Field(ge=1, le=16)
    cpu_millicores: int = Field(ge=1, le=512000)
    memory_mb: int = Field(ge=1, le=1048576)
    priority: int = Field(ge=0, le=100)


class Scenario(StrictModel):
    cluster: Cluster
    jobs: list[Job] = Field(min_length=1, max_length=64)
    fit_target: int = Field(ge=0, le=16)
    fit_weights: list[float] | None = Field(
        default=None, min_length=1, max_length=16, exclude_if=lambda v: v is None
    )

    @model_validator(mode="after")
    def validate_capacity(self) -> Self:
        if len({j.id for j in self.jobs}) != len(self.jobs):
            raise ValueError("任务编号重复")
        c = self.cluster
        if self.fit_weights is not None and (
            self.fit_target != 0
            or len(self.fit_weights) != c.gpus_per_worker
            or not any(self.fit_weights)
            or any(not 0 <= w <= 1000000 for w in self.fit_weights)
        ):
            raise ValueError("权重须逐卡数指定且非负、非全零；单点目标须设为 0")
        if self.fit_target > c.gpus_per_worker:
            raise ValueError("预期卡数超过单机容量")
        for j in self.jobs:
            if (
                j.gpu_count > c.gpus_per_worker
                or j.cpu_millicores > c.worker_cpu_millicores
                or j.memory_mb > c.worker_memory_mb
            ):
                raise ValueError(f"J{j.id} 超过单机资源上限")
        self.jobs.sort(key=lambda j: (j.arrival_time, j.id))
        return self


class Compare(StrictModel):
    scenario: Scenario
    include_trace: bool = True


class Result(BaseModel):
    summary: dict[str, float | int | str]
    events: list[TraceEvent]
    trace_available: bool
    blocking: dict[str, float] | None = None


class Experiment(BaseModel):
    schema_version: Literal["lab.v1"] = "lab.v1"
    execution_mode: Literal["simulation"] = "simulation"
    engine: str = ENGINE
    input: Scenario
    input_digest: str
    results: dict[SchedulingPolicy, Result]


def error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(
        {"error": {"code": code, "message": message, "request_id": uuid4().hex}},
        status_code=status,
    )


@app.exception_handler(HTTPException)
async def http_error(request: Request, exc: HTTPException) -> Response:
    if exc.status_code == 400:
        return error(400, "INVALID_JSON", "无法解析实验请求")
    return await http_exception_handler(request, exc)


@app.exception_handler(RequestValidationError)
async def validation_error(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    problem = exc.errors()[0]
    location = ".".join(str(v) for v in problem["loc"][:5])[:80]
    return error(422, "INVALID_WORKLOAD", f"{location} · {problem['msg'][:120]}")


@app.middleware("http")
async def protect(request: Request, call_next: RequestResponseEndpoint) -> Response:
    orbit = request.url.path.startswith("/orbit/v1/")
    upload = request.url.path in {
        "/orbit/v1/snapshots/import", "/orbit/v1/snapshots/storm", "/orbit/v1/snapshots/o6",
    }
    if request.method == "POST":
        origin = request.headers.get("origin")
        if (orbit or origin) and origin != f"{request.url.scheme}://{request.url.netloc}":
            return error(403, "ORIGIN", "仅接受本机同源请求")
        if orbit and request.headers.get("x-orbit") != "1":
            return error(403, "ORBIT_HEADER", "请从 ORBIT 工作台执行操作")
        if (
            request.headers.get("content-type", "").split(";")[0].strip().lower()
            != "application/json"
        ):
            return error(415, "FORMAT", "请使用 JSON")
        length = request.headers.get("content-length", "")
        if (
            not length.isdecimal()
            or len(length) > 8
            or int(length) > (8388608 if upload else 65536)
            or "transfer-encoding" in request.headers
        ):
            return error(413, "SIZE", "导入上限 8 MiB" if upload else "实验请求需小于 64 KiB")
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
        "frame-ancestors 'none'; base-uri 'none'; object-src 'none'"
    )
    return response


app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1"])


@app.get("/lab/v1/health")
def health() -> dict[str, str]:
    return {"product": "Observatory", "version": VERSION}


def calculate(data: Compare) -> Experiment:
    s = data.scenario
    config = SimulationConfig(**s.cluster.model_dump(), job_count=len(s.jobs))
    jobs = tuple(SimulatedJob(**job.model_dump()) for job in s.jobs)
    weights = (
        tuple(s.fit_weights)
        if s.fit_weights
        else (
            tuple(
                float(r == s.fit_target) for r in range(1, config.gpus_per_worker + 1)
            )
            if s.fit_target
            else None
        )
    )
    results: dict[SchedulingPolicy, Result] = {}
    policies: tuple[SchedulingPolicy, ...] = ("binpack", "spread", "fit")
    for policy in policies:
        events: list[TraceEvent] = []
        result = simulate(
            config,
            policy,
            workload=jobs,
            trace_sink=events.append if data.include_trace else None,
            fit_weights=weights if policy == "fit" else None,
        )
        summary = {
            k: v for k, v in result.to_dict().items() if not k.startswith("simulator_")
        }
        results[policy] = Result(
            summary=summary,
            events=events,
            trace_available=data.include_trace,
            blocking=diagnose(config, jobs, events) if data.include_trace else None,
        )
    canonical = json.dumps(
        s.model_dump(), sort_keys=True, separators=(",", ":")
    ).encode()
    return Experiment(
        input=s, input_digest=hashlib.sha256(canonical).hexdigest(), results=results
    )


@app.post("/lab/v1/compare", response_model=Experiment)
def compare(data: Compare) -> Experiment | Response:
    if not slots.acquire(blocking=False):
        return error(429, "BUSY", "实验资源繁忙 · 请稍后重试")
    try:
        return calculate(data)
    finally:
        slots.release()


if os.environ.get("OBSERVATORY_ORBIT") == "1":
    from observatory.orbit_api import install

    install(app, STATIC, VERSION)

app.mount(
    "/", StaticFiles(directory=STATIC, html=True, check_dir=False), name="observatory"
)
