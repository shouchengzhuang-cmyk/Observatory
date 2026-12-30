"""Exercise independent Lab failure, data consistency and service shutdown paths."""

import asyncio
import sys
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from observatory import orbit_process
from observatory.app import protect
from observatory.orbit_api import install
from observatory.orbit_process import Lab, OrbitError
from observatory.orbit_store import Experiments, _check_accounting


def test_job_accounting_checks_times_nodes_and_tenant_counts() -> None:
    job = {
        "id": "job",
        "arrival": 1,
        "start": 2,
        "end": 4,
        "wait": 1,
        "jct": 3,
        "tenant": "blue",
        "nodes": ["w1"],
    }
    tenant = {"id": "blue", "submitted": 1, "completed": 1}
    trial = {"jobs": [job], "tenants": [tenant], "metrics": {"submitted": 1, "completed": 1}}
    _check_accounting(trial)
    for changes in ({"nodes": []}, {"start": 5}, {"end": 1}, {"wait": 3}, {"jct": 9}):
        with pytest.raises(OrbitError, match="任务时序"):
            _check_accounting(trial | {"jobs": [job | changes]})
    for tenants in ([tenant, tenant], [tenant | {"completed": 0}], []):
        with pytest.raises(OrbitError, match="租户"):
            _check_accounting(trial | {"tenants": tenants})


async def test_demo_clock_error_closes_private_process_without_replaying(
    tmp_path: Path, monkeypatch
) -> None:
    module = tmp_path / "scripts"
    module.mkdir()
    (module / "__init__.py").touch()
    (module / "orbit_demo.py").write_text(
        'import sys\n'
        'print(\'{"status":200,"data":{"ready":true}}\')\n'
        'for line in sys.stdin:\n'
        '    with open("calls", "a") as calls:\n'
        '        calls.write("x")\n'
        '    print(\'{"status":503,"error":"MINI_CLOCK"}\')\n',
        encoding="utf-8",
    )
    monkeypatch.setattr(orbit_process, "python", lambda _: Path(sys.executable))
    demo = orbit_process.Demo(tmp_path, tmp_path / "state")
    try:
        with pytest.raises(OrbitError) as error:
            await demo.request("replay", {"expected_version": 0})
        assert (error.value.status, error.value.code) == (503, "MINI_CLOCK")
        assert demo.proc is None and (tmp_path / "calls").read_text() == "x"
    finally:
        await demo.close()


async def test_lab_exits_mid_run_then_history_recovers(tmp_path: Path, monkeypatch) -> None:
    peer = tmp_path / "peer"
    module = peer / "gpu_scheduler_lab/orbit"
    module.mkdir(parents=True)
    (module / "__main__.py").write_text(
        'print(\'{"completed":1,"total":2,"policy":"binpack","seed":42}\', flush=True)\n'
        "raise SystemExit(13)\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(orbit_process, "python", lambda _: Path(sys.executable))
    store = Experiments(tmp_path / "data", Lab(peer), asyncio.Semaphore(1))
    trial = {
        "source": "synthetic",
        "policies": ["binpack", "spread"],
        "seeds": [42],
        "timeout_seconds": 15,
        "options": {},
    }
    run = store.create(trial)
    await store.active[run["id"]]
    assert run["status"] == "failed" and run["error"]["code"] == "LAB_EXIT"
    assert run["progress"]["completed"] == 1 and not run["applicable"]
    restarted = Experiments(store.root, store.lab, store.slots)
    assert restarted.entry(run["id"])["status"] == "failed"
    assert not store.slots.locked()


async def test_lab_queue_does_not_block_rollback_or_leak_on_exit(
    tmp_path: Path, monkeypatch
) -> None:
    for key in ("ORBIT_MINI", "ORBIT_LAB", "ORBIT_STATE"):
        monkeypatch.setenv(key, str(tmp_path / key))
    monkeypatch.delenv("ORBIT_MINI_URL", raising=False)
    app = FastAPI()
    app.middleware("http")(protect)
    install(app, tmp_path, "test")
    work = app.state.orbit
    close_calls = []
    rid = "exp-1"

    async def mini(op, data=None):
        if op == "snapshot":
            return {"contract_version": "invalid"}
        if op == "policy":
            return {
                "writable": True,
                "version": 1,
                "history": [
                    {
                        "version": 1,
                        "request_id": "original",
                        "experiment_id": rid,
                        "snapshot_digest": "a" * 64,
                        "operation": "apply",
                    }
                ],
            }
        assert op == "rollback"
        return data | {"version": 2, "policy": "spread"}

    async def close():
        close_calls.append("demo")

    monkeypatch.setattr(work.demo, "request", mini)
    monkeypatch.setattr(work.demo, "close", close)
    assert not work.projects
    async with app.router.lifespan_context(app):
        store = work.projects["demo"]
        base = "http://127.0.0.1:18990"
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url=base,
            headers={"X-Orbit": "1", "Origin": base},
        ) as client:
            path = "/orbit/v1/snapshots"
            assert (
                await client.post(path, json={}, headers={"origin": "https://example.org"})
            ).status_code == 403
            assert (await client.post(path, json={}, headers={"x-orbit": "0"})).status_code == 403
            async with work.slots, work.slots:
                waiting = asyncio.create_task(client.post(path, json={}))
                await asyncio.sleep(0.05)
                assert not waiting.done()
                change = {
                    "experiment_id": rid,
                    "expected_version": 1,
                    "request_id": "48e3780d-9523-4470-8cc7-872bc3500393",
                    "confirm": True,
                }
                async with asyncio.timeout(3):
                    res = await client.post("/orbit/v1/policy/rollback", json=change)
                    assert res.status_code == 200 and res.json()["version"] == 2
            assert (await waiting).status_code == 503
    assert store.stopping and close_calls == ["demo"]
