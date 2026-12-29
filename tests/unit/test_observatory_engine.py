from __future__ import annotations

import math
from dataclasses import replace

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from observatory.engine.simulator import (
    SchedulingPolicy,
    SimulatedJob,
    SimulationConfig,
    TraceEvent,
    generate_workload,
    simulate,
)


def _scenario(*later: int) -> tuple[SimulatedJob, ...]:
    return tuple(
        SimulatedJob(i, 0 if i < 2 else 1, 10 if i < 2 else 1, g, g * 2000, g * 8192)
        for i, g in enumerate((1, 1, *later))
    )


@pytest.mark.parametrize(
    ("later", "policy", "wait", "fragment", "makespan"),
    [
        ((4,), "binpack", 0, 0, 10),
        ((4,), "spread", 9, 54, 11),
        ((3, 3), "binpack", 1, 3, 10),
        ((3, 3), "spread", 0, 0, 10),
        ((3,), "binpack", 0, 0, 10),
        ((3,), "spread", 0, 0, 10),
    ],
)
def test_scenario(
    later: tuple[int, ...], policy: SchedulingPolicy, wait: int, fragment: int, makespan: int
) -> None:
    jobs = _scenario(*later)
    config = SimulationConfig(worker_count=2, job_count=len(jobs))
    events: list[TraceEvent] = []
    result = simulate(config, policy, workload=jobs, trace_sink=events.append)
    starts = {e["job"]: e["time"] for e in events if e["kind"] == "place"}
    assert starts[jobs[-1].id] - jobs[-1].arrival_time == wait
    assert result.average_queue_latency_seconds == wait / len(jobs)
    assert result.fragmentation_events == int(wait > 0)
    assert result.fragmented_gpu_seconds == fragment
    assert result.makespan_seconds == makespan


@pytest.mark.parametrize(
    ("prior", "second_node", "free_loss"),
    [
        (None, 0, [0.5, 0.75]),
        ((0, 0, 10, 0), 1, [1.0, 0.0]),
        ((0, 0, 0, 3), 0, [0.0, 1.0]),
    ],
)
def test_fit_is_prior_sensitive_and_does_not_look_ahead(
    prior: tuple[float, ...] | None, second_node: int, free_loss: list[float]
) -> None:
    for jobs in (_scenario(4), _scenario(3, 3)):
        events: list[TraceEvent] = []
        config = SimulationConfig(worker_count=2, job_count=len(jobs))
        simulate(config, "fit", workload=jobs, fit_weights=prior, trace_sink=events.append)
        decision = next(e for e in events if e["job"] == 1 and e["kind"] == "place")
        assert decision["node"] == second_node
        assert [c["free"] for c in decision["candidates"]] == [3, 4]
        assert [c["score"][0] for c in decision["candidates"] if c["score"]] == free_loss


@pytest.mark.parametrize(
    "prior", [(), (1,), (0, 0), (1, -1), (math.inf, 1), (math.nan, 1), (1e308, 1e308)]
)
def test_invalid_prior(prior: tuple[float, ...]) -> None:
    with pytest.raises(ValueError, match="fit_weights"):
        simulate(SimulationConfig(gpus_per_worker=2, job_count=1), "fit", fit_weights=prior)


@pytest.mark.parametrize(
    "job",
    [
        replace(_scenario(4)[0], arrival_time=math.nan),
        replace(_scenario(4)[0], duration_seconds=math.inf),
        replace(_scenario(4)[0], memory_mb=-1),
        replace(_scenario(4)[0], cpu_millicores=-1),
    ],
)
def test_invalid_workload_never_enters_event_loop(job: SimulatedJob) -> None:
    with pytest.raises(ValueError):
        simulate(SimulationConfig(job_count=1), "spread", workload=(job,))


@pytest.mark.parametrize(
    ("gpus", "cpu", "memory", "slots", "reason"),
    [
        (1, 1, 1, 1, "gpu"),
        (2, 1, 1, 1, "cpu"),
        (2, 2, 1, 1, "memory"),
        (2, 2, 2, 1, "concurrency"),
    ],
)
def test_first_failed_filter(gpus: int, cpu: int, memory: int, slots: int, reason: str) -> None:
    config = SimulationConfig(
        worker_count=1,
        gpus_per_worker=gpus,
        worker_cpu_millicores=cpu,
        worker_memory_mb=memory,
        worker_concurrency=slots,
        job_count=2,
    )
    jobs = tuple(SimulatedJob(i, 0, 1, 1, 1, 1) for i in range(2))
    events: list[TraceEvent] = []
    simulate(config, "binpack", workload=jobs, trace_sink=events.append)
    assert [e["kind"] for e in events] == [
        "arrive",
        "arrive",
        "place",
        "wait",
        "finish",
        "place",
        "finish",
    ]
    assert events[3]["candidates"] == [
        {"node": 0, "free": gpus - 1, "reason": reason, "score": None}
    ]


def test_eviction_emits_victim_and_actual_plan_without_stale_completion() -> None:
    config = SimulationConfig(
        worker_count=1, gpus_per_worker=1, job_count=2, preemption_enabled=True
    )
    jobs = (
        SimulatedJob(0, 0, 10, 1, 1, 1, priority=2, preemptible=True),
        SimulatedJob(1, 1, 1, 1, 1, 1, priority=50),
    )
    events: list[TraceEvent] = []
    simulate(config, "spread", workload=jobs, trace_sink=events.append)
    assert [(e["time"], e["kind"], e["job"]) for e in events] == [
        (0, "arrive", 0),
        (0, "place", 0),
        (1, "arrive", 1),
        (1, "preempt", 0),
        (1, "place", 1),
        (1, "wait", 0),
        (2, "finish", 1),
        (2, "place", 0),
        (12, "finish", 0),
    ]
    assert events[4]["candidates"][0]["score"] == [1, 2, 1, 0]


def test_under_capacity_and_fragmentation_have_different_denominators() -> None:
    config = SimulationConfig(worker_count=2, job_count=3)
    jobs = (
        SimulatedJob(0, 0, 10, 3, 1, 1),
        SimulatedJob(1, 0, 10, 3, 1, 1),
        SimulatedJob(2, 0, 1, 4, 1, 1),
    )
    result = simulate(config, "spread", workload=jobs)
    assert result.fragmentation_events == 0
    assert result.fragmented_gpu_seconds == 20


@settings(max_examples=60, deadline=None, derandomize=True)
@given(
    seed=st.integers(0, 100_000),
    workers=st.integers(1, 5),
    cards=st.integers(1, 8),
    policy=st.sampled_from(["fit", "spread", "binpack"]),
    preemption=st.booleans(),
)
def test_replay_conserves_capacity_and_recovers_summary(
    seed: int, workers: int, cards: int, policy: SchedulingPolicy, preemption: bool
) -> None:
    config = SimulationConfig(
        worker_count=workers,
        gpus_per_worker=cards,
        seed=seed,
        job_count=24,
        preemption_enabled=preemption,
    )
    jobs = generate_workload(config)
    events: list[TraceEvent] = []
    result = simulate(config, policy, trace_sink=events.append)
    assert result == simulate(config, policy, workload=jobs)
    repeated: list[TraceEvent] = []
    simulate(config, policy, workload=jobs, trace_sink=repeated.append)
    assert events == repeated
    active: dict[int, int] = {}
    pending: set[int] = set()
    finished: set[int] = set()
    free = [cards] * workers
    prev = jobs[0].arrival_time
    fragmented = busy = 0.0
    for event in events:
        job, node, kind = event["job"], event["node"], event["kind"]
        dt = event["time"] - prev
        assert dt >= 0
        if pending and dt:
            head = min(pending, key=lambda j: (-jobs[j].priority, jobs[j].arrival_time, j))
            fragmented += dt * sum(n for n in free if n < jobs[head].gpu_count)
        busy += dt * (cards * workers - sum(free))
        prev = event["time"]
        if kind == "arrive":
            assert job not in pending and job not in active and job not in finished
            pending.add(job)
        elif kind in ("finish", "preempt"):
            assert node is not None and active.pop(job) == node
            free[node] += jobs[job].gpu_count
            if kind == "finish":
                finished.add(job)
            else:
                pending.add(job)
        else:
            assert job in pending
            candidates = event["candidates"]
            assert [c["node"] for c in candidates] == list(range(workers))
            scores = [c["score"] for c in candidates if c["score"] is not None]
            if kind == "wait":
                assert not scores and node is None
                continue
            assert node is not None and candidates[node]["score"] == min(scores)
            pending.remove(job)
            active[job] = node
            free[node] -= jobs[job].gpu_count
        if node is not None:
            assert 0 <= free[node] <= cards
            running = [jobs[j] for j, n in active.items() if n == node]
            assert len(running) <= config.worker_concurrency
            assert sum(j.cpu_millicores for j in running) <= config.worker_cpu_millicores
            assert sum(j.memory_mb for j in running) <= config.worker_memory_mb
    assert not active and not pending and free == [cards] * workers
    assert len(finished) == result.completed_jobs == len(jobs)
    assert round(fragmented, 6) == result.fragmented_gpu_seconds
    duration = prev - jobs[0].arrival_time
    assert round(100 * busy / max(1, duration * cards * workers), 6) == result.utilization_percent
