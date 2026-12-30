"""Independent ORBIT checks. No real server, project or sibling checkout is required."""

from __future__ import annotations

import asyncio
import sys
import uuid
from pathlib import Path

import pytest

from observatory import orbit_process
from observatory.orbit_api import Trial
from observatory.orbit_control import _verify_review, compare_runtime, review, rollback
from observatory.orbit_process import Connected, Lab, OrbitError, Row, digest, parse
from observatory.orbit_store import V2_RESULT, V3, Experiments, _validated_result, now, save


def workspace(root: Path, slots: int = 1) -> Experiments:
    return Experiments(root, Lab(root / "absent"), asyncio.Semaphore(slots))


def trial() -> Row:
    return Trial(source="synthetic", policies=["binpack", "spread"]).model_dump(exclude_none=True)


@pytest.mark.parametrize("data", [b'{"x": 1, "x": 2}', b'{"x": 1e500}', b'{"x": "\\ud800"}', b"[]"])
def test_reject_ambiguous_or_unencodable_data(data: bytes) -> None:
    with pytest.raises(OrbitError) as error:
        parse(data)
    assert error.value.code == "INVALID_JSON"


async def test_rejected_or_cancelled_import_leaves_no_private_input(tmp_path: Path) -> None:
    store = workspace(tmp_path)
    unverified = {"unexpected": "untrusted input"}
    with pytest.raises(OrbitError) as error:
        await store.capture(unverified, online=False)
    assert error.value.code == "LAB_UNAVAILABLE"
    async with store.slots:
        task = asyncio.create_task(store.capture(unverified, online=False))
        await asyncio.sleep(0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert not store.index
    assert not [f for f in tmp_path.rglob("*") if f.is_file()]


async def test_queue_capacity_cancel_and_durable_retry(tmp_path: Path) -> None:
    store = workspace(tmp_path, slots=0)
    try:
        rows = [store.create(trial()) for _ in range(8)]
        with pytest.raises(OrbitError) as error:
            store.create(trial())
        assert error.value.status == 429
        rid = rows[0]["id"]
        # No event loop turn yet. The cancelled coroutine may never enter _run.
        assert (await store.cancel(rid))["status"] == "cancelled"
        assert (await store.cancel(rid))["status"] == "cancelled"
        retry = store.create(trial(), retry_of=rid)
        assert retry["input_digest"] == rows[0]["input_digest"]
        assert retry["id"] != rid
        await asyncio.sleep(0)
    finally:
        await store.close()
    restarted = workspace(tmp_path)
    assert restarted.entry(rid)["status"] == "cancelled"
    assert restarted.entry(retry["id"])["retry_of"] == rid
    assert all(r["status"] == "interrupted" for r in restarted.entries.values() if r["id"] != rid)
    assert not restarted.active


async def test_bad_rows_do_not_block_restart_or_hide_valid_history(tmp_path: Path) -> None:
    store = workspace(tmp_path, slots=0)
    active = store.create(trial())
    await store.close()
    for status, logs in [(["running"], []), ("queued", {})]:
        path = store.runs / uuid.uuid4().hex
        path.mkdir()
        save(path / "record.json", active | {"id": path.name, "logs": logs, "status": status})
    path = store.snapshots / uuid.uuid4().hex
    path.mkdir()
    save(path / "record.json", {"id": path.name, "created_at": now()})
    restored = workspace(tmp_path)
    assert list(restored.entries) == [active["id"]]
    assert restored.entry(active["id"])["status"] == "interrupted"
    assert not restored.index
    assert restored.issues


@pytest.fixture
def stalled_lab(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Lab:
    """An actual subprocess that cannot finish. Signal when its pipe is ready."""
    root = tmp_path / "peer"
    module = root / "gpu_scheduler_lab" / "orbit"
    module.mkdir(parents=True)
    (module / "__main__.py").write_text(
        "import time\n"
        'print(\'{"completed":1,"total":2,"policy":"binpack","seed":42}\', flush=True)\n'
        "time.sleep(30)\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(orbit_process, "python", lambda _: Path(sys.executable))
    return Lab(root)


async def test_live_child_timeout_and_cancellation_release_slot(
    tmp_path: Path, stalled_lab: Lab
) -> None:
    store = Experiments(tmp_path / "state", stalled_lab, asyncio.Semaphore(1))
    try:
        timed = store.create(trial() | {"timeout_seconds": 1})
        waiting = store.create(trial())
        async with asyncio.timeout(12):
            await store.active[timed["id"]]
            assert timed["status"] == "timed_out"
            assert timed["error"]["code"] == "LAB_TIMEOUT"
            while waiting["progress"]["completed"] == 0 and waiting["status"] in {
                "queued",
                "running",
            }:
                await asyncio.sleep(0.02)
            assert waiting["progress"]["completed"] == 1
            await store.cancel(waiting["id"])
        assert waiting["status"] == "cancelled"
        assert not store.slots.locked()
        assert not store.active
    finally:
        await store.close()


def test_result_must_match_the_frozen_scenario_in_every_policy(tmp_path: Path) -> None:
    req = {"source": "synthetic", "policies": ["binpack", "spread"], "seeds": [42]}
    rows = [
        {
            "seed": 42,
            "policy": p,
            "scenario_digest": digest(1),
            "jobs": [],
            "tenants": [],
            "metrics": {"submitted": 0, "completed": 0},
        }
        for p in req["policies"]
    ]
    data = {
        "contract_version": V2_RESULT,
        "evidence_kind": "SIMULATED",
        "manifest": req | {"input_digest": digest(req)},
        "results": rows,
    }
    path = tmp_path / "result.json"
    save(path, data)
    assert _validated_result(path, req) == data
    rows[-1]["scenario_digest"] = digest(2)
    save(path, data)
    with pytest.raises(OrbitError) as error:
        _validated_result(path, req)
    assert error.value.code == "UNEQUAL_INPUT"
    rows.pop()
    save(path, data)
    with pytest.raises(OrbitError) as error:
        _validated_result(path, req)
    assert error.value.code == "INCOMPLETE"


class ChangingControl(Connected):
    """Reproduce a remote queue change or key revocation between review and commit."""

    def __init__(self, snapshot: Row, revision: Row):
        self.snapshot = snapshot
        self.revision = revision
        self.current = snapshot["policy"] | {"writable": True, "history": []}
        self.commits: list[Row] = []
        self.revoked = False

    async def request(self, operation: str, data: Row | None = None) -> Row:
        if operation == "policy":
            return self.current
        if operation == "snapshot":
            return self.snapshot
        assert operation == "apply" and data is not None
        self.commits.append(data)
        if self.revoked:
            raise OrbitError("MINI_REJECTED", "actor changed", 409)
        self.current.update(version=1, policy="binpack", history=[self.revision])
        return self.revision


type Reviewed = tuple[Experiments, ChangingControl, str, Row]


@pytest.fixture
def reviewed(tmp_path: Path) -> Reviewed:
    store = workspace(tmp_path)
    sid, rid = uuid.uuid4().hex, uuid.uuid4().hex
    policy = "mini-binpack"
    snapshot = {
        "contract_version": V3,
        "source": "MINI",
        "policy": {"version": 0, "policy": "spread", "mode": "global"},
        "workers": [{"id": "worker-0001"}],
        "tasks": [{"id": "task-000001", "status": "queued", "queue_order": 1}],
    }
    snapshot["digest"] = digest(snapshot)
    (store.snapshots / sid).mkdir()
    save(store.snapshots / sid / "snapshot.json", snapshot)
    store.index[sid] = {"online": True, "file_sha256": digest(snapshot)}
    request = trial() | {
        "source": "snapshot",
        "snapshot_id": sid,
        "policies": ["mini-spread", policy],
    }
    result = {
        "manifest": {"snapshot_digest": snapshot["digest"]},
        "results": [
            {"policy": p, "mapping_fidelity": "exact_mini_batch"} for p in request["policies"]
        ],
    }
    rating = {"ranking": [{"policy": policy, "eligible": True}]}
    (store.runs / rid).mkdir()
    save(store.runs / rid / "result.json", result)
    save(store.runs / rid / "rating.json", rating)
    store.entries[rid] = {
        "id": rid,
        "status": "succeeded",
        "request": request,
        "baseline": "mini-spread",
        "result_digest": digest(result),
        "rating_digest": digest(rating),
        "applicable": [policy],
        "actions": [
            {"kind": k, "data": {"candidate": "binpack", "version": 0}}
            for k in ("preview", "shadow")
        ],
        "created_at": now(),
        "logs": [],
    }
    body = {
        "policy": policy,
        "expected_version": 0,
        "request_id": str(uuid.uuid4()),
        "confirm": True,
    }
    revision = {
        "operation": "apply",
        "version": 1,
        "request_id": body["request_id"],
        "previous_policy": "spread",
        "policy": "binpack",
        "experiment_id": rid,
        "snapshot_digest": snapshot["digest"],
        "created_at": now(),
    }
    return store, ChangingControl(snapshot, revision), rid, body


async def test_same_intent_is_deduplicated_but_actor_is_always_rechecked(
    reviewed: Reviewed,
) -> None:
    store, mini, rid, body = reviewed
    first, again = await asyncio.gather(
        *(review(store, mini, rid, "apply", body) for _ in range(2))
    )
    assert first == again == mini.revision
    assert len(mini.commits) == 2
    assert mini.commits[0] == mini.commits[1]
    assert mini.commits[0]["experiment_id"] == rid
    assert mini.commits[0]["snapshot_digest"] == mini.snapshot["digest"]
    mini.revoked = True
    with pytest.raises(OrbitError) as error:
        await review(store, mini, rid, "apply", body)
    assert error.value.code == "MINI_REJECTED"
    mini.current["writable"] = False
    with pytest.raises(OrbitError) as error:
        await review(store, mini, rid, "apply", body)
    assert error.value.status == 403
    assert len([a for a in store.entry(rid)["actions"] if a["kind"] == "apply"]) == 1


async def test_applied_experiment_keeps_the_original_approval_evidence(reviewed: Reviewed) -> None:
    store, mini, rid, body = reviewed
    await review(store, mini, rid, "apply", body)
    saved = store.details(rid)
    with pytest.raises(OrbitError) as error:
        await store.rate(store.entry(rid), saved["result"], {"goal": "fairness"})
    assert error.value.code == "RATING_FROZEN"
    assert store.details(rid) == saved


@pytest.mark.parametrize(
    "change", ["task_identity", "priority", "version", "preview", "online", "confirm", "jitter"]
)
async def test_apply_rejects_drift_and_unverified_evidence(reviewed: Reviewed, change: str) -> None:
    store, mini, rid, body = reviewed
    row = store.entry(rid)
    if change == "task_identity":
        mini.snapshot["tasks"][0]["id"] = "task-000002"
    elif change == "priority":
        mini.snapshot["tasks"][0]["priority"] = 99
    elif change == "version":
        mini.current["version"] = 3
    elif change == "preview":
        row["actions"][0]["data"]["version"] = 1
    elif change == "online":
        store.index[row["request"]["snapshot_id"]]["online"] = False
    elif change == "confirm":
        body["confirm"] = 1
    elif change == "jitter":
        row["request"]["params"] = {"jitter": 0.05}
    with pytest.raises(OrbitError) as error:
        await review(store, mini, rid, "apply", body)
    assert error.value.status in (403, 409)
    assert not mini.commits


@pytest.mark.parametrize("filename", ["result", "rating", "snapshot"])
async def test_changed_file_blocks_apply(reviewed: Reviewed, filename: str) -> None:
    store, mini, rid, body = reviewed
    directory = store.runs / rid
    if filename == "snapshot":
        directory = store.snapshots / store.entry(rid)["request"]["snapshot_id"]
    save(directory / f"{filename}.json", {"edited": True})
    with pytest.raises(OrbitError) as error:
        await review(store, mini, rid, "apply", body)
    assert error.value.status == 409
    assert not mini.commits


async def test_rollback_cannot_relabel_another_experiment(reviewed: Reviewed) -> None:
    store, mini, rid, body = reviewed
    await review(store, mini, rid, "apply", body)
    with pytest.raises(OrbitError) as error:
        await rollback(
            store,
            mini,
            uuid.uuid4().hex,
            {
                "expected_version": 1,
                "request_id": str(uuid.uuid4()),
                "confirm": True,
            },
        )
    assert error.value.status == 409


def test_runtime_delta_requires_identical_workload_and_maps_jobs_by_queue_order() -> None:
    baseline = {"metrics": {"mean_wait": 1.0}, "workload_digest": digest(1)}
    row = {"actions": [{"kind": "replay", "data": baseline}]}
    simulation = {
        "results": [
            {
                "policy": "mini-binpack",
                "seed": 42,
                "metrics": {"mean_wait": 0.7},
                "jobs": [{"queue_order": 4, "nodes": ["a"]}, {"queue_order": 1, "nodes": ["b"]}],
            }
        ]
    }
    current = {
        "policy": "binpack",
        "workload_digest": baseline["workload_digest"],
        "submitted": 2,
        "metrics": {"mean_wait": 1.2},
        "placements": [{"id": 1, "worker": "b"}, {"id": 4, "worker": "a"}],
    }
    result = compare_runtime(row, simulation, current)
    assert result["match_rate"] == 1 and result["regressed"]
    assert result["mean_wait_delta"] == pytest.approx(0.2)
    assert not any("时钟回拨" in note for note in result["notes"])
    retry = compare_runtime(row, simulation, current | {"clock_retries": 1})
    assert any("时钟回拨" in note for note in retry["notes"])
    assert retry["mean_wait_delta"] is None and retry["regressed"] is None
    assert retry["match_rate"] is None and not retry["simulation_gap"]
    baseline["clock_retries"] = 1
    assert compare_runtime(row, simulation, current)["mean_wait_delta"] is None
    row["actions"].append({"kind": "replay", "data": current})
    assert compare_runtime(row, simulation, current)["mean_wait_delta"] == 0
    with pytest.raises(OrbitError) as error:
        compare_runtime(row, simulation, current | {"workload_digest": digest(2)})
    assert error.value.code == "LOAD_MISMATCH"


def test_clock_affected_replay_is_not_an_approval_baseline() -> None:
    row = {
        "actions": [
            {"kind": "preview", "data": {"candidate": "binpack", "version": 0}},
            {"kind": "shadow", "data": {"candidate": "binpack", "version": 0}},
            {"kind": "replay", "data": {"version": 0, "clock_retries": 1}},
        ]
    }
    with pytest.raises(OrbitError) as error:
        _verify_review(row, "binpack", 0, True)
    assert error.value.code == "BASELINE"
    row["actions"].append({"kind": "replay", "data": {"version": 0, "clock_retries": 0}})
    _verify_review(row, "binpack", 0, True)
