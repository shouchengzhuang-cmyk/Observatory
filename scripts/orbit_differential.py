#!/usr/bin/env python3
"""Cross-repo differential test for Project ORBIT R8 placement parity.

Compares real Mini ``scheduler.policies.choose_placement`` against Lab's
standalone ``gpu_scheduler_lab/orbit/placement.py`` without requiring cross-env
package installation. Intended to run under Mini's Python 3.12 environment.
"""

from __future__ import annotations

import argparse
import copy
import importlib
import importlib.util
import json
import random
import sys
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any

POLICIES: tuple[str, ...] = ("binpack", "spread")
DEFAULT_SEED = 20260408
MIN_RANDOM_CASES = 512

Row = dict[str, Any]


@dataclass(frozen=True, slots=True)
class Outcome:
    worker_id: str | None
    gpu_device_ids: tuple[str, ...]
    rejected: dict[str, str]


@dataclass(frozen=True, slots=True)
class CaseSpec:
    case_id: str
    category: str
    task: Row
    workers: list[Row]
    expected: dict[str, Outcome] | None = None


@dataclass(frozen=True, slots=True)
class Backends:
    choose_placement: Any
    gpu_device_cls: Any
    worker_cls: Any
    task_cls: Any
    task_queued_status: Any
    worker_status_by_value: dict[str, Any]
    non_online_statuses: tuple[str, ...]
    lab_choose: Any


def is_nvidia_gpu(device: Row) -> bool:
    """Match Lab's nvidia_devices filter so Mini receives NVIDIA GPUs only."""
    return device.get("vendor", "nvidia") == "nvidia" and device.get("kind", "gpu") == "gpu"


def load_backends(mini_root_raw: Path, lab_root_raw: Path) -> Backends:
    """Use the exact checkouts named on the command line, in a fresh interpreter."""
    mini_root = mini_root_raw.resolve(strict=True)
    lab_root = lab_root_raw.resolve(strict=True)
    lab_placement_path = (lab_root / "gpu_scheduler_lab/orbit/placement.py").resolve(strict=True)
    if not lab_placement_path.is_relative_to(lab_root):
        raise ImportError("Lab placement must belong to the selected checkout")
    sys.path.insert(0, str(mini_root))
    core_enums = importlib.import_module("core.enums")
    policies = importlib.import_module("scheduler.policies")

    for name, mod in (("core.enums", core_enums), ("scheduler.policies", policies)):
        mod_file = getattr(mod, "__file__", None)
        if not mod_file or not Path(mod_file).resolve().is_relative_to(mini_root):
            raise ImportError(f"Controlled import check failed for {name}: loaded {mod_file}")

    # Load Lab placement.py as an isolated module by file path only.
    spec = importlib.util.spec_from_file_location("_orbit_lab_placement", lab_placement_path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Failed to create module spec for {lab_placement_path}")
    lab_mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = lab_mod
    spec.loader.exec_module(lab_mod)

    worker_status_enum = core_enums.WorkerStatus
    task_status_enum = core_enums.TaskStatus
    online_status = worker_status_enum.ONLINE
    status_by_value = {str(m.value): m for m in worker_status_enum}
    non_online = tuple(str(m.value) for m in worker_status_enum if m != online_status)
    queued_status = task_status_enum.QUEUED

    return Backends(
        choose_placement=policies.choose_placement,
        gpu_device_cls=policies.GPUDeviceSnapshot,
        worker_cls=policies.WorkerSnapshot,
        task_cls=policies.TaskSnapshot,
        task_queued_status=queued_status,
        worker_status_by_value=status_by_value,
        non_online_statuses=non_online,
        lab_choose=lab_mod.choose,
    )


def run_mini(backends: Backends, task: Row, workers: list[Row], policy: str) -> Outcome:
    """Run real Mini choose_placement with NVIDIA GPUs only."""
    mini_task = backends.task_cls(
        id=task["id"],
        project_id=task["project_id"],
        status=backends.task_queued_status,
        runtime_type=task["runtime_type"],
        cpu_millicores=task["cpu_millicores"],
        memory_mb=task["memory_mb"],
        gpu_count=task["gpu_count"],
        gpu_memory_mb=task["gpu_memory_mb"],
        gpu_model=task.get("gpu_model"),
        labels=dict(task["labels"]),
        tolerations=tuple(dict(tol) for tol in task["tolerations"]),
        priority=task.get("priority", 50),
        queued_at=None,
        queue_order=0,
    )
    mini_workers = []
    for worker in workers:
        nv_gpus = tuple(
            backends.gpu_device_cls(
                id=dev["id"],
                uuid=dev["uuid"],
                model=dev["model"],
                memory_total_mb=dev["memory_total_mb"],
                memory_free_mb=dev.get("memory_free_mb"),
                healthy=dev["healthy"],
                allocated=dev["allocated"],
            )
            for dev in worker["gpu_devices"]
            if is_nvidia_gpu(dev)
        )
        mini_workers.append(
            backends.worker_cls(
                id=worker["id"],
                status=backends.worker_status_by_value[worker["status"]],
                runtime_types=frozenset(worker["runtime_types"]),
                running_tasks=worker["running_tasks"],
                concurrency=worker["concurrency"],
                cpu_allocatable_millicores=worker["cpu_allocatable_millicores"],
                reserved_cpu_millicores=worker["reserved_cpu_millicores"],
                memory_allocatable_mb=worker["memory_allocatable_mb"],
                reserved_memory_mb=worker["reserved_memory_mb"],
                labels=dict(worker["labels"]),
                taints=tuple(dict(taint) for taint in worker["taints"]),
                gpu_devices=nv_gpus,
                overcommitted=worker["overcommitted"],
            )
        )

    placement, rejected = backends.choose_placement(mini_task, mini_workers, policy=policy)
    return Outcome(
        worker_id=None if placement is None else placement.worker_id,
        gpu_device_ids=() if placement is None else tuple(placement.gpu_device_ids),
        rejected={wid: str(reason.value) for wid, reason in rejected.items()},
    )


def run_lab(backends: Backends, task: Row, workers: list[Row], policy: str) -> tuple[Outcome, bool]:
    """Run Lab choose on full heterogeneous snapshot; also detect input mutation."""
    task_copy = copy.deepcopy(task)
    workers_copy = copy.deepcopy(workers)
    result = backends.lab_choose(task_copy, workers_copy, policy)
    mutated = (task_copy != task) or (workers_copy != workers)
    outcome = Outcome(
        worker_id=result["worker_id"],
        gpu_device_ids=tuple(result["gpu_device_ids"]),
        rejected={str(wid): str(reason) for wid, reason in result["rejected"].items()},
    )
    return outcome, mutated


def _dev(
    dev_id: str,
    uuid: str,
    model: str = "A100-80GB",
    total_mb: int = 81920,
    free_mb: int | None = None,
    *,
    healthy: bool = True,
    allocated: bool = False,
    vendor: str | None = "nvidia",
    kind: str | None = "gpu",
) -> Row:
    row: Row = {
        "id": dev_id,
        "uuid": uuid,
        "model": model,
        "memory_total_mb": total_mb,
        "memory_free_mb": free_mb,
        "healthy": healthy,
        "allocated": allocated,
    }
    if vendor is not None:
        row["vendor"] = vendor
    if kind is not None:
        row["kind"] = kind
    return row


def _worker(
    wid: str,
    *,
    status: str = "online",
    runtime_types: list[str] | None = None,
    running_tasks: int = 0,
    concurrency: int = 8,
    cpu_alloc: int = 16000,
    cpu_res: int = 0,
    mem_alloc: int = 32768,
    mem_res: int = 0,
    labels: dict[str, str] | None = None,
    taints: list[dict[str, str]] | None = None,
    gpu_devices: list[Row] | None = None,
    overcommitted: bool = False,
) -> Row:
    return {
        "id": wid,
        "status": status,
        "runtime_types": list(runtime_types if runtime_types is not None else ["pytorch", "vllm"]),
        "running_tasks": running_tasks,
        "concurrency": concurrency,
        "cpu_allocatable_millicores": cpu_alloc,
        "reserved_cpu_millicores": cpu_res,
        "memory_allocatable_mb": mem_alloc,
        "reserved_memory_mb": mem_res,
        "labels": dict(labels or {}),
        "taints": list(taints or []),
        "gpu_devices": list(gpu_devices or []),
        "overcommitted": overcommitted,
    }


def _task(
    tid: str,
    *,
    runtime_type: str = "pytorch",
    cpu: int = 2000,
    mem: int = 4096,
    gpu_count: int = 0,
    gpu_mem: int = 0,
    gpu_model: str | None = None,
    labels: dict[str, str] | None = None,
    tolerations: list[dict[str, str]] | None = None,
    priority: int = 50,
) -> Row:
    return {
        "id": tid,
        "project_id": "proj-orbit",
        "runtime_type": runtime_type,
        "cpu_millicores": cpu,
        "memory_mb": mem,
        "gpu_count": gpu_count,
        "gpu_memory_mb": gpu_mem,
        "gpu_model": gpu_model,
        "labels": dict(labels or {}),
        "tolerations": list(tolerations or []),
        "priority": priority,
    }


def build_directed_cases(non_online_statuses: tuple[str, ...]) -> list[CaseSpec]:
    """Curated directed cases with selective expectations and edge-case checks."""
    cases: list[CaseSpec] = []
    offline = non_online_statuses[0] if non_online_statuses else None

    # 1. Rejection precedence chain (each rejected worker violates multiple rules).
    prec_workers: list[Row] = []
    prec_rejected: dict[str, str] = {}
    if offline is not None:
        prec_workers.append(
            _worker(
                "w-01-offline", status=offline, overcommitted=True, running_tasks=4, concurrency=4
            )
        )
        prec_rejected["w-01-offline"] = "worker_not_online"
    prec_workers.extend(
        [
            _worker("w-02-overcommit", overcommitted=True, running_tasks=4, concurrency=4),
            _worker("w-03-capacity", running_tasks=4, concurrency=4, runtime_types=["vllm"]),
            _worker("w-04-runtime", runtime_types=["vllm"], cpu_alloc=1000),
            _worker("w-05-cpu", cpu_alloc=8000, cpu_res=5000, mem_alloc=1024),
            _worker("w-06-mem", cpu_alloc=8000, cpu_res=4000, mem_alloc=8192, mem_res=1),
            _worker(
                "w-07-label",
                labels={"zone": "az2"},
                taints=[{"key": "ded", "value": "x", "effect": "NoSchedule"}],
            ),
            _worker(
                "w-08-taint",
                labels={"zone": "az1"},
                taints=[{"key": "ded", "value": "x", "effect": "NoSchedule"}],
            ),
            _worker(
                "w-09-model",
                labels={"zone": "az1"},
                gpu_devices=[
                    _dev("g-m1", "u-m1", "A100-80GB", 81920, 81920),
                    _dev("g-m2", "u-m2", "L40S", 49152, 49152),
                ],
            ),
            _worker(
                "w-10-gpumem",
                labels={"zone": "az1"},
                gpu_devices=[
                    _dev("g-v1", "u-v1", "A100-80GB", 81920, 24000),
                    _dev("g-v2", "u-v2", "A100-80GB", 81920, 12000),
                ],
            ),
            _worker(
                "w-11-ok",
                labels={"zone": "az1", "rack": "r1"},
                taints=[{"key": "gpu", "value": "true", "effect": "NoSchedule"}],
                gpu_devices=[
                    _dev("g-ok-1", "u-ok-1", "A100-80GB", 81920, 20000),
                    _dev("g-ok-2", "u-ok-2", "A100-80GB", 81920, 16384),
                ],
            ),
        ]
    )
    prec_rejected.update(
        {
            "w-02-overcommit": "worker_overcommitted",
            "w-03-capacity": "worker_at_capacity",
            "w-04-runtime": "runtime_mismatch",
            "w-05-cpu": "insufficient_cpu",
            "w-06-mem": "insufficient_memory",
            "w-07-label": "label_mismatch",
            "w-08-taint": "taint_not_tolerated",
            "w-09-model": "gpu_model_mismatch",
            "w-10-gpumem": "insufficient_gpu_memory",
        }
    )
    prec_outcome = Outcome("w-11-ok", ("g-ok-2", "g-ok-1"), prec_rejected)
    cases.append(
        CaseSpec(
            case_id="directed_rejection_precedence",
            category="directed",
            task=_task(
                "t-prec",
                cpu=4000,
                mem=8192,
                gpu_count=2,
                gpu_mem=16384,
                gpu_model="A100-80GB",
                labels={"zone": "az1"},
                tolerations=[{"key": "gpu", "value": "true"}],
            ),
            workers=prec_workers,
            expected={"binpack": prec_outcome, "spread": prec_outcome},
        )
    )

    # 2. Two-node GPU fragmentation + non-NVIDIA/non-GPU device filtering.
    frag_outcome = Outcome(
        None,
        (),
        {
            "w-frag-a": "insufficient_gpu",
            "w-frag-b": "insufficient_gpu",
            "w-non-nv": "insufficient_gpu",
        },
    )
    cases.append(
        CaseSpec(
            case_id="directed_two_node_fragmentation_and_non_nvidia",
            category="directed",
            task=_task("t-frag", gpu_count=2),
            workers=[
                _worker(
                    "w-frag-a",
                    gpu_devices=[
                        _dev("fa-1", "u-fa-1", allocated=True),
                        _dev("fa-2", "u-fa-2", allocated=False),
                    ],
                ),
                _worker(
                    "w-frag-b",
                    gpu_devices=[
                        _dev("fb-1", "u-fb-1", healthy=False),
                        _dev("fb-2", "u-fb-2", healthy=True),
                    ],
                ),
                _worker(
                    "w-non-nv",
                    gpu_devices=[
                        _dev("amd-1", "u-amd-1", "MI300X", 196608, vendor="amd", kind="gpu"),
                        _dev("amd-2", "u-amd-2", "MI300X", 196608, vendor="amd", kind="gpu"),
                        _dev("npu-1", "u-npu-1", "NPU-1", 65536, vendor="nvidia", kind="npu"),
                    ],
                ),
            ],
            expected={"binpack": frag_outcome, "spread": frag_outcome},
        )
    )

    # 3. Two-node model & GPU memory fragmentation.
    mm_frag = Outcome(
        None,
        (),
        {"w-node-1": "gpu_model_mismatch", "w-node-2": "insufficient_gpu_memory"},
    )
    cases.append(
        CaseSpec(
            case_id="directed_two_node_model_memory_fragmentation",
            category="directed",
            task=_task("t-mm-frag", gpu_count=2, gpu_model="A100-80GB", gpu_mem=40960),
            workers=[
                _worker(
                    "w-node-1",
                    gpu_devices=[
                        _dev("n1-1", "u-n1-1", "A100-80GB", 81920, 81920),
                        _dev("n1-2", "u-n1-2", "L40S", 49152, 49152),
                    ],
                ),
                _worker(
                    "w-node-2",
                    gpu_devices=[
                        _dev("n2-1", "u-n2-1", "A100-80GB", 81920, 81920),
                        _dev("n2-2", "u-n2-2", "A100-80GB", 81920, 20480),
                    ],
                ),
            ],
            expected={"binpack": mm_frag, "spread": mm_frag},
        )
    )

    # 4. Best-fit GPU ordering: (free_mem, total_mem, uuid) + None fallback + default vendor/kind.
    bf_outcome = Outcome("w-gpu", ("g-tight-s", "g-tight-b", "g-none-a"), {})
    cases.append(
        CaseSpec(
            case_id="directed_gpu_best_fit_order",
            category="directed",
            task=_task("t-bf", gpu_count=3, gpu_mem=10000),
            workers=[
                _worker(
                    "w-gpu",
                    gpu_devices=[
                        _dev("g-amd", "uuid-00", "MI250", 12000, 12000, vendor="amd", kind="gpu"),
                        _dev("g-alloc", "uuid-01", "L40S", 12000, 12000, allocated=True),
                        _dev("g-bad", "uuid-02", "L40S", 12000, 12000, healthy=False),
                        _dev("g-small", "uuid-03", "L40S", 16000, 8000),
                        _dev("g-none-b", "uuid-b", "RTX 4090", 24000, None, vendor=None, kind=None),
                        _dev("g-none-a", "uuid-a", "RTX 4090", 24000, None, vendor=None, kind=None),
                        _dev("g-tight-b", "uuid-0", "A100-40GB", 40000, 16000),
                        _dev("g-tight-s", "uuid-z", "RTX 4090", 24000, 16000),
                    ],
                )
            ],
            expected={"binpack": bf_outcome, "spread": bf_outcome},
        )
    )

    # 5. Binpack vs Spread divergence on high-load vs low-load workers.
    cases.append(
        CaseSpec(
            case_id="directed_binpack_vs_spread",
            category="directed",
            task=_task("t-pol", cpu=2000, mem=4096, gpu_count=1),
            workers=[
                _worker(
                    "w-packed",
                    running_tasks=3,
                    cpu_alloc=16000,
                    cpu_res=6000,
                    mem_alloc=32768,
                    mem_res=12288,
                    gpu_devices=[
                        _dev("p-1", "u-p1", allocated=True),
                        _dev("p-2", "u-p2", allocated=True),
                        _dev("p-3", "u-p3"),
                        _dev("p-4", "u-p4"),
                    ],
                ),
                _worker(
                    "w-sparse",
                    running_tasks=1,
                    cpu_alloc=16000,
                    cpu_res=2000,
                    mem_alloc=32768,
                    mem_res=4096,
                    gpu_devices=[
                        _dev("s-1", "u-s1"),
                        _dev("s-2", "u-s2"),
                        _dev("s-3", "u-s3"),
                        _dev("s-4", "u-s4"),
                    ],
                ),
            ],
            expected={
                "binpack": Outcome("w-packed", ("p-3",), {}),
                "spread": Outcome("w-sparse", ("s-1",), {}),
            },
        )
    )

    # 6. Scarce GPU penalty for CPU-only tasks + non-NVIDIA worker treated as CPU-only.
    cases.append(
        CaseSpec(
            case_id="directed_scarce_gpu_penalty_non_nvidia",
            category="directed",
            task=_task("t-cpu", cpu=2000, mem=4096, gpu_count=0),
            workers=[
                _worker(
                    "w-gpu-idle",
                    running_tasks=0,
                    cpu_alloc=8000,
                    cpu_res=0,
                    mem_alloc=16384,
                    mem_res=0,
                    gpu_devices=[_dev("nv-1", "u-nv1"), _dev("nv-2", "u-nv2")],
                ),
                _worker(
                    "w-amd-busy",
                    running_tasks=2,
                    cpu_alloc=8000,
                    cpu_res=2000,
                    mem_alloc=16384,
                    mem_res=4096,
                    gpu_devices=[_dev("amd-1", "u-amd1", "MI300X", 196608, vendor="amd")],
                ),
            ],
            expected={
                "binpack": Outcome("w-amd-busy", (), {}),
                "spread": Outcome("w-gpu-idle", (), {}),
            },
        )
    )

    # 7. Equal dominant fraction: scarce_gpu_penalty breaks tie on spread too.
    cases.append(
        CaseSpec(
            case_id="directed_spread_scarce_tiebreak",
            category="directed",
            task=_task("t-sc-tie", cpu=2000, mem=4096, gpu_count=0),
            workers=[
                _worker(
                    "w-a-gpu",
                    running_tasks=0,
                    cpu_alloc=8000,
                    cpu_res=2000,
                    mem_alloc=16384,
                    mem_res=4096,
                    gpu_devices=[_dev("nv-a", "u-nva")],
                ),
                _worker(
                    "w-b-cpu",
                    running_tasks=5,
                    cpu_alloc=8000,
                    cpu_res=2000,
                    mem_alloc=16384,
                    mem_res=4096,
                ),
            ],
            expected={
                "binpack": Outcome("w-b-cpu", (), {}),
                "spread": Outcome("w-b-cpu", (), {}),
            },
        )
    )

    # 8. Equal utilization tie-break: running_tasks for spread, worker_id for binpack.
    cases.append(
        CaseSpec(
            case_id="directed_equal_score_tiebreak",
            category="directed",
            task=_task("t-tie", cpu=2000, mem=4096, gpu_count=1),
            workers=[
                _worker(
                    "w-c",
                    running_tasks=1,
                    cpu_alloc=8000,
                    cpu_res=2000,
                    mem_alloc=16384,
                    mem_res=4096,
                    gpu_devices=[_dev("gc-1", "u-gc1"), _dev("gc-2", "u-gc2")],
                ),
                _worker(
                    "w-a",
                    running_tasks=3,
                    cpu_alloc=8000,
                    cpu_res=2000,
                    mem_alloc=16384,
                    mem_res=4096,
                    gpu_devices=[_dev("ga-1", "u-ga1"), _dev("ga-2", "u-ga2")],
                ),
                _worker(
                    "w-b",
                    running_tasks=1,
                    cpu_alloc=8000,
                    cpu_res=2000,
                    mem_alloc=16384,
                    mem_res=4096,
                    gpu_devices=[_dev("gb-1", "u-gb1"), _dev("gb-2", "u-gb2")],
                ),
            ],
            expected={
                "binpack": Outcome("w-a", ("ga-1",), {}),
                "spread": Outcome("w-b", ("gb-1",), {}),
            },
        )
    )

    # 9. Binpack secondary tie-breakers (-cpu_fraction, -memory_fraction).
    cases.append(
        CaseSpec(
            case_id="directed_binpack_secondary_fractions",
            category="directed",
            task=_task("t-sec", cpu=2000, mem=4096, gpu_count=1),
            workers=[
                _worker(
                    "w-1",
                    running_tasks=1,
                    cpu_alloc=16000,
                    cpu_res=2000,
                    mem_alloc=16384,
                    mem_res=4096,
                    gpu_devices=[
                        _dev("w1-1", "u-11", allocated=True),
                        _dev("w1-2", "u-12", allocated=True),
                        _dev("w1-3", "u-13"),
                        _dev("w1-4", "u-14"),
                    ],
                ),
                _worker(
                    "w-2",
                    running_tasks=1,
                    cpu_alloc=8000,
                    cpu_res=2000,
                    mem_alloc=32768,
                    mem_res=4096,
                    gpu_devices=[
                        _dev("w2-1", "u-21", allocated=True),
                        _dev("w2-2", "u-22", allocated=True),
                        _dev("w2-3", "u-23"),
                        _dev("w2-4", "u-24"),
                    ],
                ),
                _worker(
                    "w-3",
                    running_tasks=1,
                    cpu_alloc=8000,
                    cpu_res=2000,
                    mem_alloc=16384,
                    mem_res=4096,
                    gpu_devices=[
                        _dev("w3-1", "u-31", allocated=True),
                        _dev("w3-2", "u-32", allocated=True),
                        _dev("w3-3", "u-33"),
                        _dev("w3-4", "u-34"),
                    ],
                ),
            ],
            expected={
                "binpack": Outcome("w-3", ("w3-3",), {}),
                "spread": Outcome("w-1", ("w1-3",), {}),
            },
        )
    )

    # 10. Unhealthy NVIDIA GPUs remain in gpu_fraction denominator; AMD GPUs excluded.
    cases.append(
        CaseSpec(
            case_id="directed_unhealthy_nvidia_denominator",
            category="directed",
            task=_task("t-denom", cpu=2000, mem=4096, gpu_count=1),
            workers=[
                _worker(
                    "w-unhealthy-denom",
                    running_tasks=1,
                    cpu_alloc=16000,
                    cpu_res=2000,
                    mem_alloc=32768,
                    mem_res=4096,
                    gpu_devices=[
                        _dev("ud-1", "u-ud1", healthy=False),
                        _dev("ud-2", "u-ud2", healthy=False),
                        _dev("ud-3", "u-ud3"),
                        _dev("ud-4", "u-ud4"),
                        _dev("ud-amd", "u-amd", "MI300X", 196608, vendor="amd"),
                    ],
                ),
                _worker(
                    "w-ref",
                    running_tasks=1,
                    cpu_alloc=16000,
                    cpu_res=4000,
                    mem_alloc=32768,
                    mem_res=8192,
                    gpu_devices=[
                        _dev("rf-1", "u-rf1"),
                        _dev("rf-2", "u-rf2"),
                        _dev("rf-3", "u-rf3"),
                        _dev("rf-4", "u-rf4"),
                    ],
                ),
            ],
            expected={
                "binpack": Outcome("w-ref", ("rf-1",), {}),
                "spread": Outcome("w-unhealthy-denom", ("ud-3",), {}),
            },
        )
    )

    # 11. Exact resource boundary fit (reserved + requested == allocatable, free == req).
    exact_outcome = Outcome("w-exact", ("g-exact",), {})
    cases.append(
        CaseSpec(
            case_id="directed_exact_boundary_fit",
            category="directed",
            task=_task(
                "t-exact",
                cpu=4000,
                mem=8192,
                gpu_count=1,
                gpu_mem=16384,
                gpu_model="L40S",
                labels={"tier": "prod", "region": "cn"},
                tolerations=[{"key": "pool", "value": "gpu"}],
            ),
            workers=[
                _worker(
                    "w-exact",
                    running_tasks=3,
                    concurrency=4,
                    cpu_alloc=8000,
                    cpu_res=4000,
                    mem_alloc=16384,
                    mem_res=8192,
                    labels={"tier": "prod", "region": "cn", "extra": "ok"},
                    taints=[{"key": "pool", "value": "gpu", "effect": "NoSchedule"}],
                    gpu_devices=[_dev("g-exact", "u-exact", "L40S", 24576, 16384)],
                )
            ],
            expected={"binpack": exact_outcome, "spread": exact_outcome},
        )
    )

    # 12. Taint/toleration edge variants (differential parity check without assumptions).
    cases.append(
        CaseSpec(
            case_id="directed_taint_edge_variants",
            category="directed",
            task=_task(
                "t-taint-edge",
                gpu_count=0,
                tolerations=[
                    {"key": "any-val"},
                    {"key": "strict", "value": "v1"},
                ],
            ),
            workers=[
                _worker(
                    "w-prefer", taints=[{"key": "soft", "value": "1", "effect": "PreferNoSchedule"}]
                ),
                _worker("w-default-eff", taints=[{"key": "missing", "value": "1"}]),
                _worker(
                    "w-wildcard-tol",
                    taints=[{"key": "any-val", "value": "abc", "effect": "NoSchedule"}],
                ),
                _worker(
                    "w-val-mismatch",
                    taints=[{"key": "strict", "value": "v2", "effect": "NoSchedule"}],
                ),
            ],
            expected=None,
        )
    )

    # 13. Empty worker list and zero-allocatable guard against division by zero.
    empty_outcome = Outcome(None, (), {})
    cases.append(
        CaseSpec(
            case_id="directed_empty_workers",
            category="directed",
            task=_task("t-empty"),
            workers=[],
            expected={"binpack": empty_outcome, "spread": empty_outcome},
        )
    )
    zero_outcome = Outcome("w-zero", (), {})
    cases.append(
        CaseSpec(
            case_id="directed_zero_allocatable_guard",
            category="directed",
            task=_task("t-zero", cpu=0, mem=0, gpu_count=0),
            workers=[_worker("w-zero", cpu_alloc=0, cpu_res=0, mem_alloc=0, mem_res=0)],
            expected={"binpack": zero_outcome, "spread": zero_outcome},
        )
    )

    return cases


class RandomCaseGenerator:
    """Deterministic stratified generator covering heterogeneous clusters and edge cases."""

    RUNTIMES = ("pytorch", "vllm", "docker", "tensorrt", "triton")
    NV_MODELS = (
        ("RTX 4090", 24576),
        ("L40S", 49152),
        ("A100-40GB", 40960),
        ("A100-80GB", 81920),
        ("H100-80GB", 81920),
    )
    ALT_DEVICES = (
        ("amd", "gpu", "MI300X", 196608),
        ("huawei", "npu", "Ascend-910B", 65536),
        ("nvidia", "mig", "A100-MIG-2g", 20480),
        ("intel", "gpu", "Max-1550", 131072),
    )
    LABEL_POOL = (
        ("zone", ("az1", "az2", "az3")),
        ("tier", ("prod", "staging", "batch")),
        ("arch", ("x86", "arm64")),
        ("nvlink", ("true", "false")),
    )
    TAINT_POOL = (
        ("dedicated", ("ml", "llm", "cv")),
        ("gpu-pool", ("a100", "h100")),
        ("maintenance", ("soon", "now")),
    )

    def __init__(self, seed: int, non_online_statuses: tuple[str, ...]) -> None:
        self.rng = random.Random(seed)
        self.non_online_statuses = non_online_statuses

    def generate(self, count: int) -> list[CaseSpec]:
        categories = (
            "heterogeneous",
            "heterogeneous",
            "heterogeneous",
            "heterogeneous",
            "tie_break",
            "tie_break",
            "fragmentation",
            "fragmentation",
            "availability_quota",
            "availability_quota",
            "labels_taints_scarce",
            "labels_taints_scarce",
        )
        cases: list[CaseSpec] = []
        for idx in range(count):
            category = categories[idx % len(categories)]
            builder = getattr(self, f"_make_{category}")
            task, workers = builder(idx)
            cases.append(
                CaseSpec(
                    case_id=f"random_{idx:04d}",
                    category=category,
                    task=task,
                    workers=workers,
                )
            )
        return cases

    def _rand_labels(self, max_keys: int) -> dict[str, str]:
        k = self.rng.randint(0, max_keys)
        return {
            key: self.rng.choice(values) for key, values in self.rng.sample(self.LABEL_POOL, k=k)
        }

    def _rand_taints(self, max_taints: int) -> list[dict[str, str]]:
        k = self.rng.randint(0, max_taints)
        taints: list[dict[str, str]] = []
        for key, values in self.rng.sample(self.TAINT_POOL, k=k):
            taint: dict[str, str] = {"key": key, "value": self.rng.choice(values)}
            eff_roll = self.rng.random()
            if eff_roll < 0.7:
                taint["effect"] = "NoSchedule"
            elif eff_roll < 0.85:
                taint["effect"] = "PreferNoSchedule"
            # else omit effect to exercise default "NoSchedule"
            taints.append(taint)
        return taints

    def _rand_tolerations(self, max_tols: int) -> list[dict[str, str]]:
        k = self.rng.randint(0, max_tols)
        tols: list[dict[str, str]] = []
        for key, values in self.rng.sample(self.TAINT_POOL, k=k):
            if self.rng.random() < 0.3:
                tols.append({"key": key})
            else:
                tols.append({"key": key, "value": self.rng.choice(values)})
        return tols

    def _rand_devices(self, wid: str, count: int, *, allow_non_nvidia: bool = True) -> list[Row]:
        devices: list[Row] = []
        uuids = [f"uuid-{wid}-{i:02d}-{self.rng.randint(100, 999)}" for i in range(count)]
        self.rng.shuffle(uuids)
        for i, uuid in enumerate(uuids):
            if allow_non_nvidia and self.rng.random() < 0.22:
                vendor, kind, model, total = self.rng.choice(self.ALT_DEVICES)
                free = None if self.rng.random() < 0.3 else self.rng.choice([total, total // 2])
                devices.append(
                    _dev(
                        f"{wid}-d{i}",
                        uuid,
                        model,
                        total,
                        free,
                        healthy=self.rng.random() > 0.15,
                        allocated=self.rng.random() < 0.3,
                        vendor=vendor,
                        kind=kind,
                    )
                )
            else:
                model, total = self.rng.choice(self.NV_MODELS)
                free_roll = self.rng.random()
                if free_roll < 0.35:
                    free = None
                elif free_roll < 0.65:
                    free = total
                else:
                    free = self.rng.choice([8192, 16384, 24576, 40960, total // 2, total - 4096])
                    free = max(0, min(total, free))
                vendor_val = "nvidia" if self.rng.random() < 0.75 else None
                kind_val = "gpu" if self.rng.random() < 0.75 else None
                devices.append(
                    _dev(
                        f"{wid}-g{i}",
                        uuid,
                        model,
                        total,
                        free,
                        healthy=self.rng.random() > 0.15,
                        allocated=self.rng.random() < 0.35,
                        vendor=vendor_val,
                        kind=kind_val,
                    )
                )
        return devices

    def _rand_status(self, offline_prob: float) -> str:
        if self.non_online_statuses and self.rng.random() < offline_prob:
            return self.rng.choice(self.non_online_statuses)
        return "online"

    def _make_heterogeneous(self, idx: int) -> tuple[Row, list[Row]]:
        n_workers = self.rng.randint(3, 8)
        workers: list[Row] = []
        for i in range(n_workers):
            wid = f"w-{idx:04d}-{i:02d}"
            cpu_alloc = self.rng.choice([4000, 8000, 16000, 32000, 64000])
            mem_alloc = self.rng.choice([8192, 16384, 32768, 65536, 131072])
            conc = self.rng.randint(1, 8)
            workers.append(
                _worker(
                    wid,
                    status=self._rand_status(0.15),
                    runtime_types=sorted(
                        self.rng.sample(self.RUNTIMES, k=self.rng.randint(1, len(self.RUNTIMES)))
                    ),
                    running_tasks=self.rng.randint(0, conc + 1),
                    concurrency=conc,
                    cpu_alloc=cpu_alloc,
                    cpu_res=self.rng.choice(
                        [0, cpu_alloc // 4, cpu_alloc // 2, (cpu_alloc * 3) // 4, cpu_alloc]
                    ),
                    mem_alloc=mem_alloc,
                    mem_res=self.rng.choice(
                        [0, mem_alloc // 4, mem_alloc // 2, (mem_alloc * 3) // 4, mem_alloc]
                    ),
                    labels=self._rand_labels(3),
                    taints=self._rand_taints(2),
                    gpu_devices=self._rand_devices(wid, self.rng.randint(0, 6)),
                    overcommitted=self.rng.random() < 0.1,
                )
            )
        self.rng.shuffle(workers)
        gpu_count = self.rng.choice([0, 0, 1, 1, 2, 2, 4])
        task = _task(
            f"t-{idx:04d}",
            runtime_type=self.rng.choice(self.RUNTIMES),
            cpu=self.rng.choice([500, 1000, 2000, 4000, 8000, 16000]),
            mem=self.rng.choice([1024, 2048, 4096, 8192, 16384, 32768]),
            gpu_count=gpu_count,
            gpu_mem=0
            if gpu_count == 0 or self.rng.random() < 0.45
            else self.rng.choice([8192, 16384, 24576, 40960, 81920]),
            gpu_model=None
            if gpu_count == 0 or self.rng.random() < 0.5
            else self.rng.choice(self.NV_MODELS)[0],
            labels=self._rand_labels(2),
            tolerations=self._rand_tolerations(2),
        )
        return task, workers

    def _make_tie_break(self, idx: int) -> tuple[Row, list[Row]]:
        """Force equal dominant/CPU/memory/GPU fractions and tied GPU free memories."""
        n_workers = self.rng.randint(3, 5)
        cpu_alloc = self.rng.choice([8000, 16000, 32000])
        mem_alloc = self.rng.choice([16384, 32768, 65536])
        base_cpu_res = self.rng.choice([0, cpu_alloc // 4, cpu_alloc // 2])
        base_mem_res = self.rng.choice([0, mem_alloc // 4, mem_alloc // 2])
        gpu_count = self.rng.choice([0, 1, 2])
        nv_total = self.rng.choice([2, 4])
        shared_free = self.rng.choice([16384, 24576, 40960])

        workers: list[Row] = []
        ids = [f"w-tie-{chr(97 + i)}" for i in range(n_workers)]
        self.rng.shuffle(ids)
        for wid in ids:
            # Deliberately create tied free_mem & total_mem cards with shuffled uuids.
            devs: list[Row] = []
            if gpu_count > 0 or self.rng.random() < 0.5:
                uuids = [f"u-{self.rng.randint(10, 99)}-{j}" for j in range(nv_total)]
                for j, uuid in enumerate(uuids):
                    total = self.rng.choice([24576, 40960, 81920])
                    free = None if self.rng.random() < 0.25 else min(total, shared_free)
                    devs.append(_dev(f"{wid}-g{j}", uuid, "A100-80GB", total, free))
            if self.rng.random() < 0.35:
                devs.append(_dev(f"{wid}-amd", f"u-amd-{wid}", "MI300X", 196608, vendor="amd"))
            workers.append(
                _worker(
                    wid,
                    running_tasks=self.rng.choice([1, 1, 2, 3]),
                    concurrency=8,
                    cpu_alloc=cpu_alloc,
                    cpu_res=base_cpu_res
                    if self.rng.random() < 0.7
                    else min(cpu_alloc, base_cpu_res + 2000),
                    mem_alloc=mem_alloc,
                    mem_res=base_mem_res
                    if self.rng.random() < 0.7
                    else min(mem_alloc, base_mem_res + 4096),
                    gpu_devices=devs,
                )
            )
        task = _task(
            f"t-tie-{idx:04d}",
            cpu=cpu_alloc // 4,
            mem=mem_alloc // 4,
            gpu_count=gpu_count,
            gpu_mem=0 if gpu_count == 0 else self.rng.choice([0, shared_free]),
        )
        return task, workers

    def _make_fragmentation(self, idx: int) -> tuple[Row, list[Row]]:
        """Two-to-three node fragmentation: cluster sum fits, single nodes fragmented."""
        n_workers = self.rng.choice([2, 2, 3])
        req_gpus = self.rng.choice([2, 3, 4])
        req_model = self.rng.choice([None, "A100-80GB", "L40S", "RTX 4090"])
        req_gpu_mem = self.rng.choice([0, 16384, 32768, 49152])
        workers: list[Row] = []

        for i in range(n_workers):
            wid = f"w-frag-{idx:04d}-{i}"
            devs: list[Row] = []
            # Each node gets 1..req_gpus cards with heavy allocation/health/model/mem splits.
            total_slots = self.rng.randint(req_gpus, req_gpus + 2)
            for j in range(total_slots):
                model, total = self.rng.choice(self.NV_MODELS)
                if req_model and self.rng.random() < 0.55:
                    model = req_model
                    total = dict(self.NV_MODELS)[req_model]
                free = self.rng.choice(
                    [None, total, total // 2, max(4096, req_gpu_mem - 1024), req_gpu_mem]
                )
                if free is not None:
                    free = min(total, free)
                devs.append(
                    _dev(
                        f"{wid}-g{j}",
                        f"u-{wid}-{j}",
                        model,
                        total,
                        free,
                        healthy=self.rng.random() > 0.25,
                        allocated=self.rng.random() < 0.45,
                    )
                )
            if self.rng.random() < 0.4:
                vendor, kind, model, total = self.rng.choice(self.ALT_DEVICES)
                devs.append(
                    _dev(
                        f"{wid}-alt", f"u-alt-{wid}", model, total, total, vendor=vendor, kind=kind
                    )
                )
            workers.append(
                _worker(
                    wid,
                    cpu_alloc=16000,
                    cpu_res=self.rng.choice([4000, 8000, 12000]),
                    mem_alloc=32768,
                    mem_res=self.rng.choice([8192, 16384, 24576]),
                    gpu_devices=devs,
                )
            )
        task = _task(
            f"t-frag-{idx:04d}",
            cpu=self.rng.choice([2000, 4000, 8000]),
            mem=self.rng.choice([4096, 8192, 16384]),
            gpu_count=req_gpus,
            gpu_mem=req_gpu_mem,
            gpu_model=req_model,
        )
        return task, workers

    def _make_availability_quota(self, idx: int) -> tuple[Row, list[Row]]:
        """Stress online/offline, overcommitted, capacity, and +/-1 CPU/mem boundaries."""
        req_cpu = self.rng.choice([1000, 2000, 4000, 8000])
        req_mem = self.rng.choice([2048, 4096, 8192, 16384])
        n_workers = self.rng.randint(3, 6)
        workers: list[Row] = []

        for i in range(n_workers):
            wid = f"w-avail-{idx:04d}-{i}"
            conc = self.rng.randint(1, 4)
            cpu_alloc = req_cpu * self.rng.choice([1, 2])
            mem_alloc = req_mem * self.rng.choice([1, 2])
            cpu_res = self.rng.choice([0, cpu_alloc - req_cpu, cpu_alloc - req_cpu + 1])
            mem_res = self.rng.choice([0, mem_alloc - req_mem, mem_alloc - req_mem + 1])
            workers.append(
                _worker(
                    wid,
                    status=self._rand_status(0.35),
                    runtime_types=sorted(self.rng.sample(self.RUNTIMES, k=self.rng.randint(1, 3))),
                    running_tasks=self.rng.choice([conc - 1, conc, conc + 1]),
                    concurrency=conc,
                    cpu_alloc=cpu_alloc,
                    cpu_res=max(0, cpu_res),
                    mem_alloc=mem_alloc,
                    mem_res=max(0, mem_res),
                    gpu_devices=self._rand_devices(wid, self.rng.randint(0, 3)),
                    overcommitted=self.rng.random() < 0.25,
                )
            )
        task = _task(
            f"t-avail-{idx:04d}",
            runtime_type=self.rng.choice(self.RUNTIMES),
            cpu=req_cpu,
            mem=req_mem,
            gpu_count=self.rng.choice([0, 1]),
        )
        return task, workers

    def _make_labels_taints_scarce(self, idx: int) -> tuple[Row, list[Row]]:
        """Stress label/taint matching and scarce GPU penalty with mixed CPU/GPU/non-NVIDIA nodes."""
        n_workers = self.rng.randint(3, 6)
        workers: list[Row] = []
        for i in range(n_workers):
            wid = f"w-lts-{idx:04d}-{i}"
            node_kind = self.rng.choice(["cpu_only", "non_nvidia_only", "nvidia_gpu", "mixed_gpu"])
            devs: list[Row] = []
            if node_kind == "non_nvidia_only":
                vendor, kind, model, total = self.rng.choice(self.ALT_DEVICES)
                devs = [
                    _dev(f"{wid}-alt0", f"u-{wid}-0", model, total, total, vendor=vendor, kind=kind)
                ]
            elif node_kind == "nvidia_gpu":
                devs = self._rand_devices(wid, self.rng.randint(1, 4), allow_non_nvidia=False)
            elif node_kind == "mixed_gpu":
                devs = self._rand_devices(wid, self.rng.randint(2, 4), allow_non_nvidia=True)
            workers.append(
                _worker(
                    wid,
                    running_tasks=self.rng.randint(0, 5),
                    cpu_alloc=self.rng.choice([8000, 16000]),
                    cpu_res=self.rng.choice([0, 2000, 4000, 6000]),
                    mem_alloc=self.rng.choice([16384, 32768]),
                    mem_res=self.rng.choice([0, 4096, 8192]),
                    labels=self._rand_labels(3),
                    taints=self._rand_taints(3),
                    gpu_devices=devs,
                )
            )
        gpu_count = self.rng.choice([0, 0, 0, 1, 2])
        task = _task(
            f"t-lts-{idx:04d}",
            cpu=self.rng.choice([1000, 2000, 4000]),
            mem=self.rng.choice([2048, 4096, 8192]),
            gpu_count=gpu_count,
            labels=self._rand_labels(2),
            tolerations=self._rand_tolerations(3),
        )
        return task, workers


def diff_outcomes(
    left: Outcome,
    right: Outcome,
    *,
    left_label: str = "mini",
    right_label: str = "lab",
) -> dict[str, Any]:
    """Return only the fields that differ between two outcomes."""
    diff: dict[str, Any] = {}
    if left.worker_id != right.worker_id:
        diff["worker_id"] = {left_label: left.worker_id, right_label: right.worker_id}
    if left.gpu_device_ids != right.gpu_device_ids:
        diff["gpu_device_ids"] = {
            left_label: list(left.gpu_device_ids),
            right_label: list(right.gpu_device_ids),
        }
    if left.rejected != right.rejected:
        rej_diff: dict[str, dict[str, str | None]] = {}
        for wid in sorted(set(left.rejected) | set(right.rejected)):
            lv = left.rejected.get(wid)
            rv = right.rejected.get(wid)
            if lv != rv:
                rej_diff[wid] = {left_label: lv, right_label: rv}
        diff["rejected"] = rej_diff
    return diff


def minimize_workers(
    backends: Backends, task: Row, workers: list[Row], policy: str
) -> tuple[list[Row], dict[str, Any]]:
    """Shrink worker list greedily while preserving a differential mismatch."""
    current = list(workers)
    changed = True
    while changed and len(current) > 1:
        changed = False
        for i in range(len(current)):
            trial = current[:i] + current[i + 1 :]
            mini_out = run_mini(backends, task, trial, policy)
            lab_out, _ = run_lab(backends, task, trial, policy)
            if diff_outcomes(mini_out, lab_out):
                current = trial
                changed = True
                break
    mini_final = run_mini(backends, task, current, policy)
    lab_final, _ = run_lab(backends, task, current, policy)
    return current, diff_outcomes(mini_final, lab_final)


def run_suite(
    backends: Backends,
    *,
    seed: int,
    random_cases: int,
    max_mismatches: int,
) -> dict[str, Any]:
    directed = build_directed_cases(backends.non_online_statuses)
    generated = RandomCaseGenerator(seed, backends.non_online_statuses).generate(random_cases)
    all_cases = directed + generated

    category_counts: Counter[str] = Counter()
    rejection_reasons_seen: set[str] = set()
    statuses_seen: set[str] = set()
    non_nvidia_cases = 0
    none_placements = 0
    multi_gpu_placements = 0
    policy_divergences = 0

    total_checks = 0
    passed_checks = 0
    differential_mismatches = 0
    expectation_mismatches = 0
    mutation_errors = 0
    mismatches: list[dict[str, Any]] = []

    for case in all_cases:
        category_counts[case.category] += 1
        if any(not is_nvidia_gpu(d) for w in case.workers for d in w["gpu_devices"]):
            non_nvidia_cases += 1
        for w in case.workers:
            statuses_seen.add(w["status"])

        per_policy_mini: dict[str, Outcome] = {}
        for policy in POLICIES:
            total_checks += 1
            mini_out = run_mini(backends, case.task, case.workers, policy)
            lab_out, lab_mutated = run_lab(backends, case.task, case.workers, policy)
            per_policy_mini[policy] = mini_out

            rejection_reasons_seen.update(mini_out.rejected.values())
            if mini_out.worker_id is None:
                none_placements += 1
            elif len(mini_out.gpu_device_ids) >= 2:
                multi_gpu_placements += 1

            diff = diff_outcomes(mini_out, lab_out)
            exp_diff: dict[str, Any] = {}
            if case.expected and policy in case.expected:
                exp_diff = diff_outcomes(
                    case.expected[policy],
                    mini_out,
                    left_label="expected",
                    right_label="mini",
                )

            if not diff and not exp_diff and not lab_mutated:
                passed_checks += 1
                continue

            if diff:
                differential_mismatches += 1
                if len(mismatches) < max_mismatches:
                    min_workers, min_diff = minimize_workers(
                        backends, case.task, case.workers, policy
                    )
                    mismatches.append(
                        {
                            "case_id": case.case_id,
                            "category": case.category,
                            "policy": policy,
                            "kind": "differential_mismatch",
                            "diff": diff,
                            "minimal_diff": min_diff,
                            "minimal_repro": {"task": case.task, "workers": min_workers},
                        }
                    )
            if exp_diff:
                expectation_mismatches += 1
                if len(mismatches) < max_mismatches:
                    mismatches.append(
                        {
                            "case_id": case.case_id,
                            "category": case.category,
                            "policy": policy,
                            "kind": "directed_expectation_mismatch",
                            "diff": exp_diff,
                            "repro": {"task": case.task, "workers": case.workers},
                        }
                    )
            if lab_mutated:
                mutation_errors += 1
                if len(mismatches) < max_mismatches:
                    mismatches.append(
                        {
                            "case_id": case.case_id,
                            "category": case.category,
                            "policy": policy,
                            "kind": "lab_input_mutation",
                        }
                    )

        if per_policy_mini["binpack"].worker_id != per_policy_mini["spread"].worker_id:
            policy_divergences += 1

    failed_checks = total_checks - passed_checks
    return {
        "ok": failed_checks == 0,
        "seed": seed,
        "policies": list(POLICIES),
        "summary": {
            "directed_cases": len(directed),
            "random_cases": len(generated),
            "total_cases": len(all_cases),
            "total_checks": total_checks,
            "passed_checks": passed_checks,
            "failed_checks": failed_checks,
            "differential_mismatches": differential_mismatches,
            "expectation_mismatches": expectation_mismatches,
            "lab_mutation_errors": mutation_errors,
            "category_counts": dict(sorted(category_counts.items())),
            "coverage": {
                "rejection_reasons_seen": sorted(rejection_reasons_seen),
                "statuses_seen": sorted(statuses_seen),
                "non_nvidia_device_cases": non_nvidia_cases,
                "none_placement_checks": none_placements,
                "multi_gpu_placement_checks": multi_gpu_placements,
                "policy_divergence_cases": policy_divergences,
            },
        },
        "mismatches": mismatches,
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Project ORBIT R8 cross-repo placement differential tester (Mini vs Lab)."
    )
    parser.add_argument("--mini", required=True, type=Path, help="Path to Mini repository root.")
    parser.add_argument("--lab", required=True, type=Path, help="Path to Lab repository root.")
    parser.add_argument(
        "--seed", type=int, default=DEFAULT_SEED, help=f"Fixed RNG seed (default: {DEFAULT_SEED})."
    )
    parser.add_argument(
        "--random-cases",
        type=int,
        default=MIN_RANDOM_CASES,
        help=f"Number of random cases, at least {MIN_RANDOM_CASES} (default: {MIN_RANDOM_CASES}).",
    )
    parser.add_argument(
        "--max-mismatches",
        type=int,
        default=20,
        help="Maximum mismatch entries included in JSON output (default: 20).",
    )
    args = parser.parse_args(argv)
    if args.random_cases < MIN_RANDOM_CASES:
        parser.error(f"--random-cases must be at least {MIN_RANDOM_CASES}")
    if args.max_mismatches < 1:
        parser.error("--max-mismatches must be at least 1")
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        backends = load_backends(args.mini, args.lab)
        report = run_suite(
            backends,
            seed=args.seed,
            random_cases=args.random_cases,
            max_mismatches=args.max_mismatches,
        )
    except Exception as exc:  # noqa: BLE001
        error_payload = {
            "ok": False,
            "error_type": type(exc).__name__,
            "error": str(exc),
        }
        print(json.dumps(error_payload, indent=2, ensure_ascii=False))
        return 2

    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
