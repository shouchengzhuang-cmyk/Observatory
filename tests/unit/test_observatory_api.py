from __future__ import annotations

import asyncio
import threading
import time
from collections.abc import AsyncIterator
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient

from observatory import app as lab
from observatory.engine.simulator import (
    SchedulingPolicy,
    SimulatedJob,
    SimulationConfig,
    TraceEvent,
    simulate,
)

COMPARE = "/lab/v1/compare"
ORIGIN = "http://127.0.0.1:8801"


@pytest.fixture
async def client() -> AsyncIterator[AsyncClient]:
    async with AsyncClient(transport=ASGITransport(app=lab.app), base_url=ORIGIN) as http:
        yield http


def _scenario(*later: int) -> dict[str, Any]:
    return {
        "cluster": {
            "worker_count": 2,
            "gpus_per_worker": 4,
            "worker_cpu_millicores": 32000,
            "worker_memory_mb": 131072,
            "worker_concurrency": 64,
        },
        "jobs": [
            {
                "id": i + 1,
                "arrival_time": 0 if i < 2 else 1,
                "duration_seconds": 10 if i < 2 else 1,
                "gpu_count": g,
                "cpu_millicores": g * 2000,
                "memory_mb": g * 8192,
                "priority": 0,
            }
            for i, g in enumerate((1, 1, *later))
        ],
        "fit_target": 0,
    }


@pytest.mark.parametrize("later", [(4,), (3, 3), (3,)])
async def test_contract_matches_engine(client: AsyncClient, later: tuple[int, ...]) -> None:
    scenario = _scenario(*later)
    response = await client.post(COMPARE, json={"scenario": scenario}, headers={"origin": ORIGIN})
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert "frame-ancestors 'none'" in response.headers["content-security-policy"]
    body = response.json()
    assert body["execution_mode"] == "simulation"
    assert body["schema_version"] == "lab.v1" and body["engine"]
    assert body["input"] == scenario
    assert len(body["input_digest"]) == 64
    assert set(body["results"]) == {"binpack", "spread", "fit"}
    jobs = tuple(SimulatedJob(**job) for job in scenario["jobs"])
    config = SimulationConfig(**scenario["cluster"], job_count=len(jobs))
    policies: tuple[SchedulingPolicy, ...] = ("binpack", "spread", "fit")
    for policy in policies:
        events: list[TraceEvent] = []
        summary = simulate(config, policy, workload=jobs, trace_sink=events.append).to_dict()
        result = body["results"][policy]
        assert result["trace_available"] is True
        assert result["events"] == events
        assert result["summary"] == {
            k: v for k, v in summary.items() if not k.startswith("simulator_")
        }


async def test_repeated_requests_and_canonical_replay(client: AsyncClient) -> None:
    scenario = _scenario(3, 3)
    inputs = [
        scenario,
        {**scenario, "jobs": list(reversed(scenario["jobs"]))},
        {**scenario, "fit_target": 3},
    ]
    regular, shuffled, focused = await asyncio.gather(
        *(client.post(COMPARE, json={"scenario": s}) for s in inputs)
    )
    assert regular.status_code == shuffled.status_code == focused.status_code == 200
    assert regular.content == shuffled.content
    body = regular.json()
    assert focused.json()["input_digest"] != body["input_digest"]
    for p in ("binpack", "spread"):
        assert focused.json()["results"][p] == body["results"][p]
    assert focused.json()["results"]["fit"]["summary"]["fragmented_gpu_seconds"] == 0
    assert body["results"]["fit"]["summary"]["fragmented_gpu_seconds"] == 3
    summary_response = await client.post(
        COMPARE, json={"scenario": body["input"], "include_trace": False}
    )
    summary = summary_response.json()
    assert body["input_digest"] == summary["input_digest"]
    for policy, value in summary["results"].items():
        assert value["events"] == []
        assert value["trace_available"] is False
        assert value["summary"] == body["results"][policy]["summary"]


@pytest.mark.parametrize(
    ("section", "key", "value"),
    [
        ("cluster", "worker_count", 0),
        ("cluster", "worker_count", 17),
        ("cluster", "gpus_per_worker", 17),
        ("cluster", "worker_cpu_millicores", 1),
        ("cluster", "worker_memory_mb", 8191),
        ("cluster", "worker_concurrency", 65),
        ("job", "gpu_count", 5),
        ("job", "gpu_count", 0),
        ("job", "cpu_millicores", -1),
        ("job", "memory_mb", 0),
        ("job", "id", 2),
        ("job", "arrival_time", -1),
        ("job", "arrival_time", 86401),
        ("job", "duration_seconds", 0),
        ("job", "duration_seconds", 86401),
        ("job", "duration_seconds", 1.5),
        ("job", "priority", 101),
        ("job", "priority", True),
        ("scenario", "fit_target", 5),
        ("scenario", "fit_target", "3"),
        ("scenario", "jobs", []),
        ("scenario", "jobs", [{}] * 65),
        ("scenario", "events", "discard-this-value"),
    ],
)
async def test_invalid_input(client: AsyncClient, section: str, key: str, value: object) -> None:
    scenario = _scenario(4)
    target = {"scenario": scenario, "cluster": scenario["cluster"], "job": scenario["jobs"][0]}
    target[section][key] = value
    response = await client.post(COMPARE, json={"scenario": scenario})
    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "INVALID_WORKLOAD" and error["request_id"]
    assert "discard-this-value" not in response.text


@pytest.mark.parametrize(
    ("headers", "content", "status"),
    [
        ({"origin": "http://127.0.0.1:8802"}, b"{}", 403),
        ({"origin": "null"}, b"{}", 403),
        ({"host": "example.invalid"}, b"{}", 400),
        ({"content-type": "text/plain"}, b"{}", 415),
        ({"transfer-encoding": "chunked"}, b"{}", 413),
        pytest.param({}, b" " * 65537, 413, id="body-too-large"),
        ({}, b"{", 422),
        ({}, b"\xff", 400),
        ({}, b'{"scenario":NaN}', 422),
    ],
)
async def test_request_guards(
    client: AsyncClient, headers: dict[str, str], content: bytes, status: int
) -> None:
    response = await client.post(
        COMPARE, headers={"content-type": "application/json", **headers}, content=content
    )
    assert response.status_code == status
    assert "traceback" not in response.text.lower()


async def test_busy_recovers(client: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    gate = threading.BoundedSemaphore(1)
    monkeypatch.setattr(lab, "slots", gate)
    with gate:
        response = await client.post(COMPARE, json={"scenario": _scenario(4)})
        assert response.status_code == 429
        assert response.json()["error"]["code"] == "BUSY"
        health = await client.get("/lab/v1/health")
        assert health.status_code == 200 and health.json()["product"] == "Observatory"
    assert (await client.post(COMPARE, json={"scenario": _scenario(4)})).status_code == 200


async def test_maximum_cluster_dense_queue(client: AsyncClient) -> None:
    scenario = _scenario(4)
    scenario["cluster"].update(worker_count=16, gpus_per_worker=16, worker_concurrency=1)
    scenario["jobs"] = [
        {
            **scenario["jobs"][0],
            "id": i + 1,
            "arrival_time": i,
            "duration_seconds": 1000,
            "gpu_count": 1 + i % 16,
        }
        for i in range(64)
    ]
    start = time.perf_counter()
    response = await client.post(COMPARE, json={"scenario": scenario})
    elapsed = time.perf_counter() - start
    assert response.status_code == 200
    assert elapsed < 3.0, f"16 x 16/64 jobs with tracing took {elapsed:.2f}s"
    for result in response.json()["results"].values():
        assert result["summary"]["completed_jobs"] == 64
        assert sum(e["kind"] == "finish" for e in result["events"]) == 64
        assert any(e["kind"] == "wait" for e in result["events"])
        assert all(len(e["candidates"]) == 16 for e in result["events"] if e["kind"] == "place")
