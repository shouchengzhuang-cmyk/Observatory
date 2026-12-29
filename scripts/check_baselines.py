"""Check two trusted local simulator sources without importing Mini's runtime stack."""

import argparse
import hashlib
import importlib.util
import json
import math
import sys
from dataclasses import asdict
from itertools import product
from pathlib import Path
from types import ModuleType

ROOT = Path(__file__).resolve().parents[1]
TIMING = {"simulator_elapsed_seconds", "simulator_placements_per_second"}
POLICIES = ("binpack", "spread")
PRIORS = {
    "uniform": None,
    "one": (1, 0, 0, 0),
    "two": (0, 1, 0, 0),
    "three": (0, 0, 1, 0),
    "four": (0, 0, 0, 1),
    "mixed": (1, 1, 4, 1),
}


def load(name: str, path: Path) -> ModuleType:
    if not path.is_file():
        raise SystemExit(f"Missing simulator source: {path}")
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise SystemExit(f"Cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module  # Dataclass annotations resolve relative to this module.
    spec.loader.exec_module(module)
    return module


def compare(mini: ModuleType, lab: ModuleType) -> dict[str, int]:
    comparisons = preempting = 0
    for seed, preempt in product(range(32), (False, True)):
        settings = dict(
            seed=seed,
            preemption_enabled=preempt,
            job_count=48,
            worker_count=1 + seed % 5,
            gpus_per_worker=1 + seed % 8,
            worker_concurrency=1 + seed % 6,
        )
        a, b = mini.SimulationConfig(**settings), lab.SimulationConfig(**settings)
        left, right = mini.generate_workload(a), lab.generate_workload(b)
        if [asdict(job) for job in left] != [asdict(job) for job in right]:
            raise AssertionError(f"Workload mismatch: {settings}")
        for policy in POLICIES:
            expected = mini.simulate(a, policy, workload=left).to_dict()
            events: list[dict[str, object]] = []
            observed = lab.simulate(b, policy, workload=right, trace_sink=events.append).to_dict()
            unobserved = lab.simulate(b, policy, workload=right).to_dict()
            for row in (expected, observed, unobserved):
                for key in TIMING:
                    del row[key]
            if expected != observed or observed != unobserved:
                raise AssertionError((settings, policy, expected, observed, unobserved))
            if sum(e["kind"] == "preempt" for e in events) != expected["preemptions"]:
                raise AssertionError(f"Eviction count mismatch: {settings}, {policy}")
            comparisons += 1
            preempting += int(expected["preemptions"] > 0)
    if not preempting:
        raise AssertionError("No actual preemptions exercised")
    return {"comparisons": comparisons, "with_evictions": preempting}


def copies(free: int, size: int) -> int:
    """Count placements by repeated consumption independently of Fit's floor formula."""
    count = 0
    while free >= size:
        free -= size
        count += 1
    return count


def check_fit(lab: ModuleType) -> int:
    checked = 0
    for g in range(1, 5):
        for weights in product(range(3), repeat=g):
            if not any(weights):
                continue
            prior = lab._fit_prior(g, weights)
            for left, right, q in product(range(g + 1), range(g + 1), range(1, g + 1)):
                # CPU and memory are identical and nonbinding; ties favor the fuller node.
                workers = [
                    lab._WorkerState(i, g, 100, 100, 8, allocated_gpus=g - f)
                    for i, f in enumerate((left, right))
                ]
                job = lab.SimulatedJob(0, 0, 1, q, 1, 1)
                candidates: list[dict] = []
                selected = lab._select_worker(workers, job, "fit", prior, candidates)
                options = []
                for i, free in enumerate((left, right)):
                    c = candidates[i]
                    if free < q:
                        if c["reason"] != "gpu" or c["score"] is not None:
                            raise AssertionError((g, weights, free, q, c))
                        continue
                    loss = sum(
                        weight * (copies(free, r) - copies(free - q, r))
                        for r, weight in enumerate(weights, start=1)
                    )
                    options.append((loss, free, i))
                    expected = loss / sum(weights)
                    if not math.isclose(c["score"][0], expected, rel_tol=1e-14):
                        raise AssertionError((g, weights, free, q, c, expected))
                if selected != (min(options)[2] if options else None):
                    raise AssertionError((g, weights, left, right, q, selected, options))
                checked += 1
    return checked


def run(lab: ModuleType, demands: tuple[int, ...], name: str) -> tuple[int, int, float, float]:
    jobs = tuple(lab.SimulatedJob(i, i, 10, g, g * 2000, g * 8192) for i, g in enumerate(demands))
    events: list[dict] = []
    result = lab.simulate(
        lab.SimulationConfig(worker_count=2, gpus_per_worker=4, job_count=len(jobs)),
        name if name in POLICIES else "fit",
        workload=jobs,
        trace_sink=events.append,
        fit_weights=PRIORS.get(name),
    )
    waits = {
        e["job"]: e["time"] - jobs[e["job"]].arrival_time for e in events if e["kind"] == "place"
    }
    if len(waits) != len(jobs):
        raise AssertionError(f"Missing placement: {demands}, {name}")
    return (
        sum(waits.values()),
        waits[len(jobs) - 1],
        result.fragmented_gpu_seconds,
        result.makespan_seconds,
    )


def sensitivity(lab: ModuleType) -> dict[str, object]:
    policies = (*POLICIES, *PRIORS)
    examples = {}
    for label, demands, expected in [
        ("D", (1, 1, 1, 2, 3), [(7, 22, 21), (6, 18, 20), (0, 0, 14)]),
        ("E", (1, 1, 1, 1, 2, 2), [(0, 0, 15), (0, 0, 15), (5, 10, 20)]),
    ]:
        outcomes = {p: run(lab, demands, p)[1:] for p in policies}
        if [outcomes[p] for p in (*POLICIES, "three")] != expected:
            raise AssertionError((label, expected, outcomes))
        examples[label] = outcomes

    counts = {p: {"lower": 0, "higher": 0} for p in PRIORS}
    totals = dict.fromkeys(policies, 0)
    sequences = 0
    for demands in product(range(1, 5), repeat=6):
        waits = {p: run(lab, demands, p)[0] for p in policies}
        low, high = sorted(waits[p] for p in POLICIES)
        for p in policies:
            totals[p] += waits[p]
        for p, stats in counts.items():
            stats["lower"] += int(waits[p] < low)
            stats["higher"] += int(waits[p] > high)
        sequences += 1
    return {
        "examples": examples,
        "sequences": sequences,
        "total_wait_seconds": totals,
        "fit_vs_both": counts,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mini", required=True, type=Path, help="Trusted local Mini checkout")
    args = parser.parse_args()
    mini_path = args.mini.resolve() / "scheduler/simulator.py"
    lab_path = ROOT / "observatory/engine/simulator.py"
    if mini_path.exists() and mini_path.samefile(lab_path):
        raise SystemExit("Expected two independent checkouts")
    mini = load("_mini_baseline", mini_path)
    lab = load("_observatory_candidate", lab_path)
    result = {
        "source_sha256_lf": {
            tag: hashlib.sha256(path.read_text(encoding="utf-8").encode()).hexdigest()
            for tag, path in (("mini", mini_path), ("observatory", lab_path))
        },
        "parity": compare(mini, lab),
        "fit_states": check_fit(lab),
        "sensitivity": sensitivity(lab),
    }
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
