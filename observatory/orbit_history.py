"""Attach sanitized O6 readings and STORM events as explicitly hypothetical capacity changes."""

from __future__ import annotations

import re
import uuid
from copy import deepcopy
from datetime import datetime

from observatory.orbit_process import OrbitError, Row, digest
from observatory.orbit_store import V3, Experiments


def _check(condition: object) -> None:
    if not condition:
        raise OrbitError("HISTORY_MISMATCH", "导出记录的来源、时间、完整性或设备信息不一致")


def _o6(snapshot: Row, page: Row) -> tuple[list[Row], str]:
    points = page["items"]
    _check(page["storage"] == "local" and isinstance(points, list) and 1 <= len(points) <= 256)
    _check(str(uuid.UUID(page["device_key"])) == page["device_key"])
    initial = points[0]["device"]
    vendor, model = initial["vendor"], initial["model"]
    total = initial["memory_total_mb"]
    _check(vendor in {"nvidia", "huawei-ascend"} and type(total) is int and total > 0)
    previous_time, previous_seq = None, -1
    readings: list[Row] = []
    for point in points:
        device = point["device"]
        stamp = datetime.fromisoformat(point["observed_at"])
        _check(stamp.tzinfo and (previous_time is None or previous_time <= stamp))
        _check(type(point["seq"]) is int and point["seq"] > previous_seq)
        previous_time, previous_seq = stamp, point["seq"]
        _check(device["fake"] is False and device["vendor"] == vendor and device["model"] == model)
        _check(device["device_key"] == page["device_key"] and device["memory_total_mb"] == total)
        free = device["memory_free_mb"]
        _check(type(free) is int and 0 <= free <= total and device["health"] != "inventory-only")
        tele = device.get("telemetry")
        utilization = None
        if tele is not None:
            sample = datetime.fromisoformat(tele["sampled_at"])
            _check(tele["source"] == ("nvml" if vendor == "nvidia" else "dcmi"))
            _check(0 <= (sample - stamp).total_seconds() <= 20)
            utilization = tele.get("utilization_pct")
            _check(
                utilization is None
                or (type(utilization) in (int, float) and 0 <= utilization <= 100)
            )
        readings.append(
            {
                "time": stamp.isoformat(),
                "event": "o6",
                "memory_free_mb": free,
                "utilization_pct": utilization,
                "health": device["health"],
            }
        )
    devices = [d for w in snapshot["workers"] for d in w["gpu_devices"] if d["vendor"] == vendor]
    if not devices:
        raise OrbitError("NO_DEVICE", "基线中没有该厂商的设备，不能跨厂商投影")
    card = next((d for d in devices if d["model"] == model), devices[0])
    # Project a ratio, never replace the target's device identity or physical provenance.
    floor = int(card["memory_total_mb"] * min(r["memory_free_mb"] for r in readings) / total)
    card["memory_free_mb"] = min(
        floor,
        card["memory_free_mb"] if card["memory_free_mb"] is not None else card["memory_total_mb"],
    )
    if readings[-1]["health"] != "healthy":
        card.update(health="unavailable", healthy=False)
    note = (
        f"O6 · {len(points)} 个历史点，按最低可用显存比例限制 {card['id']} 至 "
        f"{card['memory_free_mb']} MiB，并纳入末次健康状态。设备利用率不转作预留。"
    )
    return readings, note


def _storm(snapshot: Row, archive: Row) -> tuple[list[Row], str]:
    run = archive["run"]
    _check(run["format"] == "storm.1" and run["status"] == "completed")
    _check(re.fullmatch("[0-9a-f]{32}", run["run_id"]))
    _check(isinstance(archive["load"], list) and digest(archive["load"]) == run["load_hash"])
    events = archive["events"]
    _check(isinstance(events, list) and 1 <= len(events) == run["watermark"] <= 100_000)
    retained: list[Row] = []
    workers = snapshot["workers"]
    _check(workers)
    offline: set[str] = set()
    for expected, event in enumerate(events, 1):
        _check(event["seq"] == expected)
        if event["kind"] not in {"fault", "recovery"}:
            continue
        detail = event["detail"]
        worker = str(detail.get("worker_id", ""))
        _check(type(event["at_ms"]) in (int, float) and event["at_ms"] >= 0)
        row = {
            "event": event["kind"],
            "time": event["observed_at"],
            "at_ms": event["at_ms"],
            "kind": detail["kind"],
            "fault_id": detail["fault_id"],
            "run_id": run["run_id"],
        }
        if detail["kind"] in {"node", "lease"} and re.fullmatch(r"w[1-9][0-9]{0,3}", worker):
            index = int(worker[1:]) - 1
            if index < len(workers):
                row["worker"] = workers[index]["id"]
                if event["kind"] == "fault":
                    offline.add(row["worker"])
        if event["kind"] == "recovery":
            row["verified"] = detail.get("verified") is True
            row["recovery_ms"] = detail.get("recovery_ms")
        retained.append(row)
    if not retained:
        raise OrbitError("NO_FAULT", "该 STORM 实验没有可关联的故障与恢复事件")
    for worker in workers:
        if worker["id"] in offline:
            worker["status"] = "offline"
    note = (
        f"STORM {run['run_id']} · 节点或租约故障按序号映射，冻结故障期不可用节点 "
        f"{', '.join(sorted(offline)) or '无'}。其余事件仅作时间标注，未将推理延迟转换为作业时长。"
    )
    return retained, note


async def from_history(store: Experiments, kind: str, body: Row) -> Row:
    base_id = body.get("snapshot_id")
    if not base_id:
        base_id = next(
            (
                s["id"]
                for s in store.listing(store.index)
                if s["version"] is not None and s["source"] in {"FAKE_RUNTIME", "MINI"}
            ),
            None,
        )
    if not base_id:
        raise OrbitError("NO_BASE", "请先采集当前集群，或导入一份 v3 快照作为资源基线")
    snapshot = deepcopy(store.snapshot(base_id)["snapshot"])
    if snapshot.get("contract_version") != V3:
        raise OrbitError("NO_BASE", "历史对照需要 v3 资源基线")
    try:
        events, note = (
            _o6(snapshot, body["history"]) if kind == "o6" else _storm(snapshot, body["archive"])
        )
    except (KeyError, IndexError, TypeError, ValueError, AttributeError, OverflowError) as exc:
        raise OrbitError("INVALID_HISTORY", "需要 O6 历史分页或 STORM 原始 evidence.json") from exc
    snapshot.pop("digest")
    # Preserve the baseline clock. Advancing it would change the aged priorities.
    snapshot.update(
        source="HISTORICAL", producer="observatory/orbit-" + kind, snapshot_id=uuid.uuid4().hex
    )
    snapshot["quality"]["approximations"].append(note)
    snapshot["digest"] = digest(snapshot)
    return await store.capture(
        snapshot, online=False, events=events, base_id=base_id, history_digest=digest(body)
    )
