"""Durable, per-project ORBIT snapshots and bounded asynchronous experiments."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import math
import re
import tempfile
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from observatory.orbit_process import (
    MAX_INPUT,
    MAX_OUTPUT,
    Lab,
    OrbitError,
    Row,
    digest,
    encode,
    parse,
)
from observatory.orbit_rating import evaluate

V3 = "mini-ai-cloud.gpu-scheduler-lab/v3"
V2_RESULT = "gpu-scheduler-lab.result/v2"
PLACEMENTS = {"mini-binpack": "binpack", "mini-spread": "spread"}


def now() -> str:
    return datetime.now(UTC).isoformat()


def identifier(value: object) -> str:
    if not isinstance(value, str) or not re.fullmatch("[0-9a-f]{32}", value):
        raise OrbitError("NOT_FOUND", "记录不存在", 404)
    return value


def read(path: Path, limit: int = MAX_OUTPUT) -> Row:
    try:
        if path.is_symlink() or path.stat().st_size > limit:
            raise OrbitError("LIMIT", "记录超出大小或目录限制")
        return parse(path.read_bytes())
    except FileNotFoundError as exc:
        raise OrbitError("NOT_FOUND", "记录不存在", 404) from exc


def save(path: Path, row: Row) -> None:
    temp = path.with_suffix(".partial")
    temp.write_bytes(encode(row))
    temp.replace(path)


def _baseline(request: Row) -> str:
    if request.get("snapshot", {}).get("contract_version") == V3:
        return "mini-" + request["snapshot"]["policy"]["policy"]
    return request["policies"][0]


def _check_accounting(trial: Row) -> None:
    """Validate Lab's detailed timeline against its job and tenant totals."""
    counts: dict[str, list[int]] = {}
    try:
        for job in trial["jobs"]:
            pair = counts.setdefault(job["tenant"], [0, 0])
            pair[0] += 1
            arrival, start, end = job["arrival"], job["start"], job["end"]
            if start is not None and (
                not job["nodes"]
                or start < arrival
                or not math.isclose(start - arrival, job["wait"], abs_tol=1e-7)
            ):
                raise ValueError
            if end is not None:
                if (
                    start is None
                    or end < start
                    or not math.isclose(end - arrival, job["jct"], abs_tol=1e-7)
                ):
                    raise ValueError
                pair[1] += 1
        reported = {t["id"]: [t["submitted"], t["completed"]] for t in trial["tenants"]}
        if (
            len(reported) != len(trial["tenants"])
            or counts != reported
            or trial["metrics"]["submitted"] != len(trial["jobs"])
            or trial["metrics"]["completed"] != sum(pair[1] for pair in counts.values())
        ):
            raise ValueError
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        raise OrbitError("RESULT_ACCOUNTING", "任务时序、落点或租户完成数与实验汇总不符") from exc


def _validated_result(path: Path, request: Row) -> Row:
    result = read(path)
    manifest = result.get("manifest", {})
    if (
        result.get("contract_version") != V2_RESULT
        or result.get("evidence_kind") != "SIMULATED"
        or manifest.get("input_digest") != digest(request)
        or manifest.get("policies") != request["policies"]
        or manifest.get("seeds") != request["seeds"]
        or manifest.get("source") != request["source"]
    ):
        raise OrbitError("RESULT_CONTRACT", "Lab 结果与请求不匹配")
    if request.get("snapshot", {}).get("contract_version") == V3:
        if manifest.get("snapshot_digest") != request["snapshot"]["digest"]:
            raise OrbitError("RESULT_SNAPSHOT", "Lab 使用的快照摘要不匹配")
    expected = [(s, p) for s in request["seeds"] for p in request["policies"]]
    if [(r["seed"], r["policy"]) for r in result["results"]] != expected:
        raise OrbitError("INCOMPLETE", "缺少策略或种子记录")
    for seed in request["seeds"]:
        keys = {r["scenario_digest"] for r in result["results"] if r["seed"] == seed}
        if len(keys) != 1:
            raise OrbitError("UNEQUAL_INPUT", "同一轮各策略未使用相同的实验场景")
    for trial in result["results"]:
        _check_accounting(trial)
    return result


def _rate(rows: list[Row], baseline: str, options: Row) -> Row:
    try:
        return evaluate(rows, baseline, options)
    except (ValueError, TypeError, OverflowError) as exc:
        raise OrbitError("RATING_INPUT", str(exc)[:280]) from exc


def _valid_record(row: Row, *, experiment: bool) -> bool:
    """A damaged record must not keep unrelated projects or recovery offline."""
    if not isinstance(row.get("created_at"), str):
        return False
    if not experiment:
        return (
            all(isinstance(row.get(k), str) for k in ("source", "digest", "file_sha256"))
            and all(type(row.get(k)) is int for k in ("workers", "tasks"))
            and type(row.get("online")) is bool
            and "version" in row
            and (row["version"] is None or type(row["version"]) is int)
            and isinstance(row.get("quality"), dict)
        )
    return (
        row.get("status")
        in ("running", "queued", "cancelled", "failed", "interrupted", "succeeded", "timed_out")
        and isinstance(row.get("request"), dict)
        and isinstance(row.get("progress"), dict)
        and isinstance(row.get("baseline"), str)
        and all(isinstance(row.get(k), list) for k in ("logs", "actions", "applicable"))
        and all(
            isinstance(a, dict)
            and isinstance(a.get("kind"), str)
            and isinstance(a.get("data"), dict)
            for a in row["actions"]
        )
        and (
            row["status"] != "succeeded"
            or all(isinstance(row.get(k), str) for k in ("result_digest", "rating_digest"))
        )
    )


class Experiments:
    """All mutations run on the API event loop. Workers write only their own outputs."""

    def __init__(self, root: Path, lab: Lab, slots: asyncio.Semaphore):
        self.root, self.lab, self.slots = root, lab, slots
        self.snapshots = root / "snapshots"
        self.runs = root / "experiments"
        self.active: dict[str, asyncio.Task[None]] = {}
        self.changes = asyncio.Lock()
        self.stopping = False
        self.issues: list[str] = []
        self.snapshots.mkdir(parents=True, exist_ok=True)
        self.runs.mkdir(parents=True, exist_ok=True)
        self.entries: dict[str, Row] = {}
        self.index: dict[str, Row] = {}
        self._restore(self.snapshots, self.index)
        self._restore(self.runs, self.entries)
        for row in self.entries.values():
            if row["status"] in {"running", "queued"}:
                self._update(row, "interrupted", "服务退出导致实验中断，可按原输入重试")

    def _restore(self, directory: Path, target: dict[str, Row]) -> None:
        for path in directory.glob("*/record.json"):
            try:
                if path.parent.is_symlink():
                    continue
                row = read(path)
                if identifier(row["id"]) != path.parent.name or not _valid_record(
                    row, experiment=directory == self.runs
                ):
                    raise ValueError
                target[row["id"]] = row
            except (OSError, KeyError, ValueError, TypeError, OrbitError):
                self.issues.append("已跳过无法读取的历史记录 " + path.parent.name[:32])

    @staticmethod
    def listing(records: dict[str, Row]) -> list[Row]:
        return sorted(records.values(), key=lambda r: r["created_at"], reverse=True)

    def entry(self, run_id: str) -> Row:
        try:
            return self.entries[identifier(run_id)]
        except KeyError as exc:
            raise OrbitError("NOT_FOUND", "未找到该实验", 404) from exc

    async def capture(self, snapshot: Row, *, online: bool, **extra: Any) -> Row:
        raw = encode(snapshot)
        if len(raw) > MAX_INPUT:
            raise OrbitError("TOO_LARGE", "快照超出 8 MiB", 413)
        sid = uuid.uuid4().hex
        directory = self.snapshots / sid
        async with self.slots:
            with tempfile.TemporaryDirectory(dir=self.root, prefix=".validate-") as tmp:
                stage = Path(tmp) / sid
                stage.mkdir()
                path = stage / "snapshot.json"
                path.write_bytes(raw)
                check = await self.lab.run("--validate-snapshot", str(path))
                if check.get("valid") is not True or check["contract_version"] != snapshot.get(
                    "contract_version"
                ):
                    raise OrbitError("BAD_SNAPSHOT", "快照未通过 Lab 校验")
                v3 = snapshot["contract_version"] == V3
                row = {
                    "id": sid,
                    "created_at": now(),
                    "online": bool(v3 and online),
                    "source": snapshot.get("source", "HISTORICAL") if v3 else "HISTORICAL",
                    "digest": check["digest"],
                    "quality": check["quality"],
                    "workers": len(snapshot["workers"]),
                    "tasks": len(snapshot["tasks"]),
                    "version": snapshot["policy"]["version"] if v3 else None,
                    "file_sha256": hashlib.sha256(raw).hexdigest(),
                    **extra,
                }
                save(stage / "record.json", row)
                stage.replace(directory)
        self.index[sid] = row
        return {**row, "snapshot": snapshot}

    def snapshot(self, sid: str) -> Row:
        if identifier(sid) not in self.index:
            raise OrbitError("NOT_FOUND", "未找到该快照", 404)
        row = self.index[sid]
        data = read(self.snapshots / sid / "snapshot.json", MAX_INPUT)
        if digest(data) != row["file_sha256"]:
            raise OrbitError("SNAPSHOT_CHANGED", "快照内容已损坏，请重新采集", 409)
        return {**row, "snapshot": data}

    def _update(self, row: Row, status: str, message: str) -> None:
        row.update(status=status, updated_at=now())
        row["logs"].append(message)
        self.persist(row)

    def persist(self, row: Row) -> None:
        save(self.runs / row["id"] / "record.json", row)

    def create(self, trial: Row, trace: Row | None = None, *, retry_of: str | None = None) -> Row:
        if self.stopping or len(self.active) >= 8:
            raise OrbitError("BUSY", "实验队列已满或正在停止，请稍后再试", 429)
        run_id = uuid.uuid4().hex
        request = {
            k: trial[k] for k in ("source", "scenario", "policies", "seeds", "params") if k in trial
        }
        if trial["source"] == "snapshot":
            request["snapshot"] = self.snapshot(trial["snapshot_id"])["snapshot"]
        elif trial["source"] == "trace":
            if not trace:
                raise OrbitError("TRACE_UNAVAILABLE", "缺少经过校验的 PAI 投影", 503)
            request["trace"] = trace["trace"]
        baseline = _baseline(request)
        if baseline not in request["policies"]:
            raise OrbitError("BASELINE", "比较需包含当前基线策略")
        raw = encode(request)
        if len(raw) > MAX_INPUT:
            raise OrbitError("TOO_LARGE", "实验输入超出 8 MiB", 413)
        directory = self.runs / run_id
        directory.mkdir()
        (directory / "request.json").write_bytes(raw)
        if trace:
            save(directory / "trace-source.json", {k: v for k, v in trace.items() if k != "trace"})
        row: Row = {
            "id": run_id,
            "created_at": now(),
            "request": trial,
            "baseline": baseline,
            "retry_of": retry_of,
            "actions": [],
            "applicable": [],
            "progress": {"completed": 0, "total": len(trial["seeds"]) * len(trial["policies"])},
            "input_digest": digest(request),
            "logs": [],
            "error": None,
        }
        self._update(row, "queued", "已冻结本次实验的输入与种子")
        self.entries[run_id] = row
        task = asyncio.create_task(self._run(row, request))
        self.active[run_id] = task
        task.add_done_callback(lambda _: self.active.pop(run_id, None))
        return row

    async def _run(self, row: Row, request: Row) -> None:
        directory = self.runs / row["id"]
        target = directory / "result.json"
        total = row["progress"]["total"]

        def progress(event: Row) -> None:
            if event["total"] != total or event["completed"] != row["progress"]["completed"] + 1:
                raise OrbitError("LAB_PROTOCOL", "Lab 进度计数不一致")
            row["progress"] = event
            self._update(
                row,
                "running",
                f"{event['completed']}/{total} · {event['policy']} · seed {event['seed']}",
            )

        try:
            async with self.slots:
                self._update(row, "running", "已启动独立 Lab 进程")
                await self.lab.run(
                    "--input",
                    str(directory / "request.json"),
                    "--output",
                    str(target),
                    timeout=row["request"]["timeout_seconds"],
                    progress=progress,
                )
                if row["progress"]["completed"] != total:
                    raise OrbitError("INCOMPLETE", "Lab 未完成全部策略")
                result = await asyncio.to_thread(_validated_result, target, request)
                row["result_digest"] = await asyncio.to_thread(digest, result)
                await self.rate(row, result, row["request"]["options"])
                self._update(row, "succeeded", "已核验场景、策略、种子和输入摘要")
        except asyncio.CancelledError:
            state = "interrupted" if self.stopping else "cancelled"
            self._update(row, state, "已停止计算，未提交策略变更")
        except OrbitError as exc:
            row["error"] = exc.public()
            self._update(row, "timed_out" if exc.code == "LAB_TIMEOUT" else "failed", str(exc))
        except Exception as exc:
            row["error"] = {
                "code": "EXPERIMENT_FAILED",
                "message": "实验异常 · " + type(exc).__name__,
            }
            self._update(row, "failed", row["error"]["message"])

    async def rate(self, row: Row, result: Row, options: Row) -> None:
        if any(step["kind"] == "apply" for step in row["actions"]):
            raise OrbitError("RATING_FROZEN", "保留已应用时的评价依据。请用重试创建新实验", 409)
        rating = await asyncio.to_thread(_rate, result["results"], row["baseline"], options)
        eligible = {r["policy"] for r in rating["ranking"] if r["eligible"]}
        sid = row["request"].get("snapshot_id")
        choices: list[str] = []
        if (
            sid
            and sid in self.index
            and self.index[sid]["online"]
            and not row["request"].get("params", {}).get("jitter")
        ):
            snap = self.snapshot(sid)["snapshot"]
            if (
                snap["policy"]["mode"] == "global"
                and snap["digest"] == result["manifest"]["snapshot_digest"]
                and all(r["mapping_fidelity"] == "exact_mini_batch" for r in result["results"])
            ):
                choices = sorted((eligible & PLACEMENTS.keys()) - {row["baseline"]})
        save(self.runs / row["id"] / "rating.json", rating)
        row["rating_digest"] = digest(rating)
        row["request"]["options"] = options
        row["applicable"] = choices
        row["updated_at"] = now()
        self.persist(row)

    def details(self, run_id: str) -> Row:
        row = self.entry(run_id)
        if row["status"] != "succeeded":
            return dict(row)
        detail = dict(row)
        for name in ("result", "rating"):
            value = read(self.runs / run_id / f"{name}.json")
            if digest(value) != row[name + "_digest"]:
                raise OrbitError("CORRUPT_RECORD", "实验摘要校验失败，已禁止使用此结果", 409)
            detail[name] = value
        return detail

    async def cancel(self, run_id: str) -> Row:
        row = self.entry(run_id)
        if row["status"] not in {"queued", "running"}:
            return row
        task = self.active[run_id]
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
        if row["status"] in {"queued", "running"}:
            self._update(row, "cancelled", "已从队列取消")
        return row

    async def close(self) -> None:
        self.stopping = True
        tasks = list(self.active.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
