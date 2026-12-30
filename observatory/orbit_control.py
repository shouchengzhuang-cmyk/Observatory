"""Bind review and real Mini operations to one completed, server-owned experiment."""

from __future__ import annotations

import uuid

from observatory.orbit_process import Connected, Demo, OrbitError, Row
from observatory.orbit_store import PLACEMENTS, Experiments, now

type Control = Demo | Connected


def record(store: Experiments, row: Row, kind: str, data: Row) -> Row:
    if kind in {"apply", "rollback"} and any(
        a["kind"] == kind and a["data"]["request_id"] == data["request_id"] for a in row["actions"]
    ):
        return data
    row["updated_at"] = now()
    row["actions"].append({"kind": kind, "created_at": row["updated_at"], "data": data})
    store.persist(row)
    return data


def _version(body: Row) -> int:
    value = body.get("expected_version")
    if type(value) is not int or value < 0:
        raise OrbitError("VERSION", "请提供有效的预期版本")
    return value


def _commit_fields(body: Row) -> Row:
    if body.get("confirm") is not True:
        raise OrbitError("CONFIRM", "策略变更必须经过人工确认", 403)
    try:
        request = uuid.UUID(str(body["request_id"]))
    except (ValueError, KeyError) as exc:
        raise OrbitError("REQUEST_ID", "变更请求需要唯一编号") from exc
    return {"request_id": str(request), "expected_version": _version(body), "confirm": True}


def _matched_revision(current: Row, row: Row, kind: str, payload: Row) -> Row | None:
    for change in current["history"]:
        if change["request_id"] == payload["request_id"]:
            if (
                change["operation"] == kind
                and change["experiment_id"] == row["id"]
                and change["version"] == payload["expected_version"] + 1
                and change["snapshot_digest"] == payload["snapshot_digest"]
                and change["policy"] == payload.get("policy", change["policy"])
            ):
                return change
            raise OrbitError("ID_CONFLICT", "此请求编号已用于另一项变更", 409)
    return None


def _verify_review(row: Row, policy: str, version: int, demo: bool) -> None:
    steps = {
        (a["kind"], a["data"].get("candidate"), a["data"].get("version"))
        for a in row["actions"]
        if a["kind"] in {"preview", "shadow"}
    }
    if not all((kind, policy, version) in steps for kind in ("preview", "shadow")):
        raise OrbitError("REVIEW", "请先核对同一版本的变更预演与影子结果", 409)
    if demo and not any(
        a["kind"] == "replay"
        and a["data"]["version"] == version
        and not a["data"].get("clock_retries")
        for a in row["actions"]
    ):
        raise OrbitError("BASELINE", "请先在当前版本记录相同工作负载的基线", 409)


def _placement_input(snapshot: Row) -> Row:
    # Demo replays generate fresh task IDs. Queue order binds each job to its input.
    return {
        "workers": snapshot["workers"],
        "tasks": [
            {k: v for k, v in t.items() if k != "id"}
            for t in snapshot["tasks"]
            if t["status"] == "queued"
        ],
    }


async def review(store: Experiments, mini: Control, rid: str, kind: str, body: Row) -> Row:
    async with store.changes:
        row = store.entry(rid)
        candidate = body.get("policy")
        if not isinstance(candidate, str) or candidate not in PLACEMENTS:
            raise OrbitError("RESEARCH_ONLY", "此策略不能应用于 Mini", 403)
        if candidate not in row["applicable"] or row["status"] != "succeeded":
            raise OrbitError("INELIGIBLE", "需要通过约束审核的在线实验", 403)
        saved = store.snapshot(row["request"]["snapshot_id"])
        snap = saved["snapshot"]
        version = snap["policy"]["version"]
        detail = store.details(rid)
        if (
            not saved["online"]
            or snap["policy"]["mode"] != "global"
            or row["request"].get("params", {}).get("jitter")
            or detail["result"]["manifest"]["snapshot_digest"] != snap["digest"]
            or not any(
                r["policy"] == candidate and r["eligible"] for r in detail["rating"]["ranking"]
            )
            or not all(
                r["mapping_fidelity"] == "exact_mini_batch" for r in detail["result"]["results"]
            )
        ):
            raise OrbitError("UNVERIFIED", "无法核实回写资格", 403)
        policy = PLACEMENTS[candidate]
        payload = {
            "policy": policy,
            "expected_version": version,
            "experiment_id": rid,
            "snapshot_digest": snap["digest"],
            "request_id": str(uuid.uuid4()),
            "confirm": False,
        }
        if kind == "apply":
            payload.update(_commit_fields(body))
            current = await mini.request("policy")
            if not current["writable"]:
                raise OrbitError("READ_ONLY", "当前身份或运行模式禁止变更", 403)
            if _matched_revision(current, row, kind, payload):
                # Only Mini can check the original actor, even after a lost HTTP reply.
                return record(store, row, kind, await mini.request(kind, payload))
            if payload["expected_version"] != version or current["version"] != version:
                raise OrbitError("STALE", "策略版本已变化，请重新采集并比较", 409)
            _verify_review(row, policy, version, isinstance(mini, Demo))
            fresh = await mini.request("snapshot")
            if fresh["policy"] != snap["policy"] or fresh["workers"] != snap["workers"]:
                raise OrbitError("DRIFT", "控制面资源或版本已变化，请重新采集", 409)
            if isinstance(mini, Demo):
                changed = _placement_input(fresh) != _placement_input(snap)
            else:
                changed = fresh["tasks"] != snap["tasks"]
            if changed:
                raise OrbitError("LOAD_CHANGED", "队列已变化，请重新采集", 409)
        result = await mini.request(kind, payload)
        return record(store, row, kind, result)


async def rollback(store: Experiments, mini: Control, rid: str, body: Row) -> Row:
    """Recovery is authorized by the current Mini revision, even if Lab is down."""
    async with store.changes:
        current = await mini.request("policy")
        payload = _commit_fields(body)
        entry = next(
            (
                h
                for h in current["history"]
                if h["experiment_id"] == rid and h["version"] == payload["expected_version"]
            ),
            None,
        )
        if not current["writable"]:
            raise OrbitError("READ_ONLY", "当前身份或运行模式禁止变更", 403)
        if not entry:
            raise OrbitError("NOT_CURRENT", "当前策略与待恢复实验不一致", 409)
        payload.update(experiment_id=rid, snapshot_digest=entry["snapshot_digest"])
        if not _matched_revision(current, {"id": rid}, "rollback", payload):
            if current["version"] != payload["expected_version"]:
                raise OrbitError("STALE", "策略版本已变化，请核对当前策略", 409)
        change = await mini.request("rollback", payload)
        if rid in store.entries:
            return record(store, store.entry(rid), "rollback", change)
        return change


def compare_runtime(row: Row, result: Row, run: Row) -> Row:
    # 复验会重建队列，新任务的数据库标识会变。按队列序号对齐该策略首个种子，
    # 再核对复验负载，不能按页面当前选中的种子或表格行号拼接。
    phase = next((r for r in result["results"] if r["policy"] == "mini-" + run["policy"]), None)
    target = {j["queue_order"]: j for j in phase["jobs"]} if phase else {}
    matches = sum(target.get(p["id"], {}).get("nodes") == [p["worker"]] for p in run["placements"])
    replays = [a["data"] for a in row["actions"] if a["kind"] == "replay"]
    if replays and replays[0]["workload_digest"] != run["workload_digest"]:
        raise OrbitError("LOAD_MISMATCH", "实际负载与基线不同，不做前后归因", 409)
    if run.get("clock_retries"):
        return {
            "match_rate": None,
            "mean_wait_delta": None,
            "regressed": None,
            "simulation_gap": {},
            "notes": ["本批次遇到时钟回拨，仅保留原始记录。请在时间稳定后重新测量。"],
        }
    previous = next((r for r in replays if not r.get("clock_retries")), None)
    notes = ["实测从放开队列到启动，包含控制面事务与模拟执行开销。"]
    delta = None
    regressed = False
    if previous:
        delta = run["metrics"]["mean_wait"] - previous["metrics"]["mean_wait"]
        regressed = delta > max(0.05, 0.15 * previous["metrics"]["mean_wait"])
        if regressed:
            notes.append("平均等待增加超过基线 15% 且超过 50 ms，建议检查负载干扰并考虑回滚。")
    if phase:
        notes.append(f"对应仿真取首个种子 {phase['seed']}，落点一致 {matches}/{run['submitted']}。")
    return {
        "match_rate": matches / run["submitted"] if target else None,
        "mean_wait_delta": delta,
        "regressed": regressed,
        "notes": notes,
        "simulation_gap": {
            k: value - phase["metrics"][k]
            for k, value in run["metrics"].items()
            if phase and phase["metrics"].get(k) is not None
        },
    }


async def replay(store: Experiments, mini: Control, rid: str) -> Row:
    if not isinstance(mini, Demo):
        raise OrbitError("DEMO_ONLY", "固定负载重放仅在隔离控制面开放", 403)
    async with store.changes:
        row = store.entry(rid)
        sid = row["request"].get("snapshot_id")
        if row["status"] != "succeeded" or not sid or not store.index.get(sid, {}).get("online"):
            raise OrbitError("ONLINE_REQUIRED", "只能复验当前控制面采集的实验", 403)
        snap = store.snapshot(sid)["snapshot"]
        fresh = await mini.request("snapshot")
        if _placement_input(snap) != _placement_input(fresh):
            raise OrbitError("LOAD_CHANGED", "当前负载和快照不一致，请重新采集", 409)
        result = store.details(rid)["result"]
        run = await mini.request("replay", {"expected_version": fresh["policy"]["version"]})
        run["comparison"] = compare_runtime(row, result, run)
        return record(store, row, "replay", run)
