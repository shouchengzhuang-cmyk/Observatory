"""Account for blocked head-of-queue intervals, independently of simulator scoring."""

from collections import Counter
from itertools import groupby

from observatory.engine.simulator import SimulatedJob, SimulationConfig, TraceEvent


def diagnose(
    config: SimulationConfig, jobs: tuple[SimulatedJob, ...], events: list[TraceEvent]
) -> dict[str, float]:
    by_id = {j.id: j for j in jobs}
    capacity = (
        config.gpus_per_worker,
        config.worker_cpu_millicores,
        config.worker_memory_mb,
        config.worker_concurrency,
    )
    free = [list(capacity) for _ in range(config.worker_count)]
    pending: set[int] = set()
    totals: Counter[str] = Counter(
        dict.fromkeys(
            (
                "strict_gpu_seconds",
                "shortage_seconds",
                "fragmented_seconds",
                "side_seconds",
                "cpu_seconds",
                "memory_seconds",
                "concurrency_seconds",
                "mixed_seconds",
            ),
            0,
        )
    )
    last = events[0]["time"]
    for now, batch in groupby(events, key=lambda e: e["time"]):
        if pending:
            head = min(
                (by_id[i] for i in pending),
                key=lambda j: (-j.priority, j.arrival_time, j.id),
            )
            dt = now - last
            gpu = [row[0] for row in free]
            if sum(gpu) < head.gpu_count:
                totals["shortage_seconds"] += dt
            elif max(gpu) < head.gpu_count:
                totals["fragmented_seconds"] += dt
                totals["strict_gpu_seconds"] += sum(gpu) * dt
            else:
                # Consider every constraint on each GPU-feasible node, not just
                # the first rejection. Multiple distinct reasons form one mixed interval.
                causes = {
                    cause
                    for g, c, m, k in free
                    if g >= head.gpu_count
                    for cause, blocked in (
                        ("cpu", c < head.cpu_millicores),
                        ("memory", m < head.memory_mb),
                        ("concurrency", k < 1),
                    )
                    if blocked
                }
                if not causes:
                    raise ValueError("Trace contains a feasible but blocked head")
                totals["side_seconds"] += dt
                totals[
                    (next(iter(causes)) if len(causes) == 1 else "mixed") + "_seconds"
                ] += dt
        for event in batch:
            job = by_id[event["job"]]
            kind = event["kind"]
            if kind in ("arrive", "preempt"):
                pending.add(job.id)
            if kind not in ("place", "finish", "preempt"):
                continue
            if kind == "place":
                pending.remove(job.id)
            node = event["node"]
            if node is None:
                raise ValueError("Allocation is missing its worker")
            sign = -1 if kind == "place" else 1
            for i, value in enumerate(
                (job.gpu_count, job.cpu_millicores, job.memory_mb, 1)
            ):
                free[node][i] += sign * value
                if not 0 <= free[node][i] <= capacity[i]:
                    raise ValueError("Trace violates capacity")
        last = now
    return dict(totals)
