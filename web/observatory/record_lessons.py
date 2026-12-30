"""Rebuild the small, public, read-only teaching fixtures. See README.md."""

import argparse
import hashlib
import json
import os
import subprocess
import sys
from dataclasses import replace
from pathlib import Path

WEB = Path(__file__).resolve().parent
OBS = WEB.parents[1]
MINI = OBS.parent / "Mini-AI-Cloud"
TECHNICAL = "64f3967ce6e05ee463f865c60687f45c31cbd6f98efafb6da4fbe00860629909"


def mini_samples():
    # Runs under Mini's own interpreter. No database, credentials or task submission.
    sys.path.insert(0, str(MINI))
    from core.enums import TaskStatus, WorkerStatus
    from scheduler.policies import (
        GPUDeviceSnapshot,
        TaskSnapshot,
        WorkerSnapshot,
        choose_placement,
    )
    from scripts.storm_drill import verify

    def worker(name, used):
        return WorkerSnapshot(
            id=name,
            status=WorkerStatus.ONLINE,
            runtime_types=frozenset({"docker"}),
            running_tasks=int(used > 0),
            concurrency=4,
            cpu_allocatable_millicores=8000,
            reserved_cpu_millicores=1000 if used else 0,
            memory_allocatable_mb=8192,
            reserved_memory_mb=1024 if used else 0,
            gpu_devices=tuple(
                GPUDeviceSnapshot(
                    id=f"GPU-{name}-{i}",
                    uuid=f"GPU-{name}-{i}",
                    model="LUCID-16",
                    memory_total_mb=16384,
                    memory_free_mb=16384,
                    allocated=i < used,
                )
                for i in range(4)
            ),
        )

    samples = []
    for policy in ("binpack", "spread"):
        workers = [worker("A", 0), worker("B", 2), worker("C", 4)]
        for name, count, priority in (("J1", 2, 80), ("J2", 4, 70)):
            task = TaskSnapshot(
                name,
                "lesson",
                TaskStatus.QUEUED,
                "docker",
                1000,
                1024,
                count,
                priority=priority,
            )
            ranked = []
            chosen, rejected = choose_placement(
                task, workers, policy=policy, ranked=ranked
            )
            before = []
            for index, w in enumerate(workers):
                match = next((p for p in ranked if p.worker_id == w.id), None)
                before.append(
                    {
                        "id": w.id,
                        "free": sum(not d.allocated for d in w.gpu_devices),
                        "cpu": w.reserved_cpu_millicores,
                        "memory": w.reserved_memory_mb,
                        "running": w.running_tasks,
                        "score": match.score if match else None,
                        "devices": match.gpu_device_ids if match else [],
                        "reason": rejected.get(w.id),
                    }
                )
                # Model the next input after a successful reservation. The pure
                # placement function itself never mutates or persists resources.
                if chosen and w.id == chosen.worker_id:
                    workers[index] = replace(
                        w,
                        running_tasks=w.running_tasks + 1,
                        reserved_cpu_millicores=w.reserved_cpu_millicores
                        + task.cpu_millicores,
                        reserved_memory_mb=w.reserved_memory_mb + task.memory_mb,
                        gpu_devices=tuple(
                            replace(d, allocated=True)
                            if d.id in chosen.gpu_device_ids
                            else d
                            for d in w.gpu_devices
                        ),
                    )
            samples.append(
                {
                    "policy": policy,
                    "job": name,
                    "count": count,
                    "priority": priority,
                    "before": before,
                    "chosen": chosen.worker_id if chosen else None,
                }
            )

    archive = (
        MINI
        / "docs/storm-evidence/precise/native/04-spread-1ecd51c88ed34d468e15e7cb01b42f88.zip"
    )
    drill = verify(archive.read_bytes(), archive.stem.split("-")[-1])
    events = drill["events"]
    fault = next(e for e in events if e["kind"] == "fault")
    recovered = next(e for e in events if e["kind"] == "recovery")
    route = next(
        e
        for e in events
        if e["kind"] == "route" and fault["seq"] < e["seq"] < recovered["seq"]
    )
    excerpt = [
        e
        for e in events
        if e["kind"] in {"baseline", "fault", "recovery", "consistency"} or e is route
    ]
    return {"mini": samples, "storm": excerpt}


def collect(orbit: Path):
    sys.path.insert(0, str(OBS))
    from observatory.app import Compare, calculate

    if hashlib.sha256(orbit.read_bytes()).hexdigest() != TECHNICAL:
        raise ValueError("Expected the published ORBIT 0.5.0 technical-experiment.json")
    record = json.loads(orbit.read_bytes())
    # Preserve trace order and the fact that jobs contain only the winning score.
    for r in record["result"]["results"]:
        for key in ("timeline", "tenants", "metrics"):
            r.pop(key)
    orbit = {
        "id": record["id"],
        "result": record["result"],
        "actions": record["actions"],
    }
    presets = json.loads(
        subprocess.check_output(
            [
                "node",
                "--experimental-strip-types",
                "--input-type=module",
                "-e",
                "import {preset} from './src/model.ts'; console.log(JSON.stringify([preset(0),preset(1)]))",
            ],
            cwd=WEB,
        )
    )
    lab = [
        calculate(Compare.model_validate({"scenario": p})).model_dump() for p in presets
    ]
    python = (
        MINI / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    )
    peers = json.loads(
        subprocess.check_output([str(python), "-I", "-B", __file__, "--mini"])
    )
    return {"lab": lab, **peers, "orbit": orbit}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mini", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--orbit", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.mini:
        print(json.dumps(mini_samples()))
    else:
        if not args.orbit:
            parser.error("Supply --orbit with the published technical-experiment.json")
        values = collect(args.orbit)
        path = WEB / "src/learn/records.ts"
        source = "// Generated by record_lessons.py from public, isolated samples. See README.md.\n"
        for name, value in values.items():
            encoded = json.dumps(
                value, ensure_ascii=False, separators=(",", ":"), allow_nan=False
            )
            source += f"export const {name} = {encoded}\n"
        if args.check:
            if source != path.read_text("utf-8"):
                raise SystemExit("Teaching records differ from the verified sources")
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(source, "utf-8", newline="\n")
        print("Verified", ", ".join(values))
