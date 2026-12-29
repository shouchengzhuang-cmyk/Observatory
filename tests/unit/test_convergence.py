import pytest

from observatory.app import Compare, calculate


def scenario(demand, arrival, duration, **overrides):
    cluster = {
        "worker_count": 2,
        "gpus_per_worker": 4,
        "worker_cpu_millicores": 32000,
        "worker_memory_mb": 131072,
        "worker_concurrency": 64,
    }
    jobs = [
        {
            "id": i + 1,
            "arrival_time": a,
            "duration_seconds": d,
            "gpu_count": g,
            "cpu_millicores": g * 2000,
            "memory_mb": g * 8192,
            "priority": 0,
        }
        for i, (g, a, d) in enumerate(zip(demand, arrival, duration, strict=True))
    ]
    return {"cluster": cluster, "jobs": jobs, "fit_target": 0} | overrides


def test_d():
    s = scenario([1, 1, 1, 2, 3], range(5), [10] * 5, fit_target=3)
    result = calculate(Compare(scenario=s))
    for p, (wait, frag, span) in zip(
        ("binpack", "spread", "fit"),
        [(7, 22, 21), (6, 18, 20), (0, 0, 14)],
        strict=True,
    ):
        r = result.results[p]
        assert (
            next(e["time"] for e in r.events if e["kind"] == "place" and e["job"] == 5)
            - 4
            == wait
        )
        assert (
            r.summary["fragmented_gpu_seconds"]
            == frag
            == r.blocking["strict_gpu_seconds"]
        )
        assert r.summary["makespan_seconds"] == span
    s.update(fit_weights=[0.0, 0.0, 5.0, 0.0], fit_target=0)
    assert calculate(Compare(scenario=s)).results == result.results
    for w in ([0.0] * 4, [1.0, -1.0, 2.0, 3.0], [1.0], [float("nan")] * 4):
        with pytest.raises(ValueError):
            Compare(scenario={**s, "fit_weights": w})


def test_overload_is_not_strict():
    r = calculate(Compare(scenario=scenario([3, 3, 4], [0] * 3, [10, 10, 1])))
    for v in r.results.values():
        assert v.summary["fragmented_gpu_seconds"] == 20
        assert v.blocking["strict_gpu_seconds"] == 0
        assert v.blocking["shortage_seconds"] == 10


@pytest.mark.parametrize("resource", ["cpu", "memory", "concurrency", "mixed"])
def test_companion(resource):
    s = scenario([1, 1], [0, 1], [10, 1])
    c = s["cluster"]
    c.update(worker_count=1)
    if resource in ("cpu", "mixed"):
        c["worker_cpu_millicores"] = 2000
    if resource in ("memory", "mixed"):
        c["worker_memory_mb"] = 8192
    if resource == "concurrency":
        c["worker_concurrency"] = 1
    r = calculate(Compare(scenario=s))
    assert all(
        v.blocking["side_seconds"] == v.blocking[resource + "_seconds"] == 9
        for v in r.results.values()
    )
