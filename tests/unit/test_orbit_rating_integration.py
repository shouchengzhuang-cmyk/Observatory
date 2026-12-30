"""Independent R4 checks, using the rating fields of Lab's three-job v3 fixture."""

from __future__ import annotations

import asyncio
from copy import deepcopy
from pathlib import Path

import pytest

from observatory.orbit_process import Lab, Row, digest
from observatory.orbit_rating import evaluate
from observatory.orbit_store import Experiments, read, save

PACK, SPREAD = "mini-binpack", "mini-spread"


def _pair(seed: int = 42, scenario: str = "a" * 64) -> list[Row]:
    # Two workers with two GPUs each. Packing the single-card jobs leaves
    # worker 2 available immediately for the two-card job.
    rows = []
    for policy in (PACK, SPREAD):
        packed = policy == PACK
        jobs = []
        for index, (duration, count) in enumerate(((4, 1), (3, 1), (2, 2))):
            wait = 3 if index == 2 and not packed else 0
            worker = 1 if index == 0 or (index == 1 and packed) else 2
            jobs.append(
                {
                    "id": f"j{index}",
                    "tenant": "project",
                    "arrival": 0,
                    "duration": duration,
                    "gpu_count": count,
                    "start": wait,
                    "end": wait + duration,
                    "wait": wait,
                    "jct": wait + duration,
                    "nodes": [f"w{worker}"],
                }
            )
        span = 4 if packed else 5
        metrics = {
            "submitted": 3,
            "completed": 3,
            "mean_wait": 0 if packed else 1,
            "p95_wait": 0 if packed else 2.7,
            "throughput": 3 / span,
            "utilization": 11 / (4 * span),
            "jain_fairness": 1,
            "sla_violation_rate": None,
        }
        tenant = {
            "id": "project",
            "submitted": 3,
            "completed": 3,
            "mean_wait": metrics["mean_wait"],
        }
        rows.append(
            {
                "policy": policy,
                "mapping_fidelity": "exact_mini_batch",
                "seed": seed,
                "scenario_digest": scenario,
                "jobs": jobs,
                "metrics": metrics,
                "tenants": [tenant],
            }
        )
    return rows


@pytest.mark.parametrize("blocked", [False, True])
async def test_partial_placement_cannot_become_an_online_choice(
    tmp_path: Path, blocked: bool
) -> None:
    rows = _pair()
    if blocked:
        for record in rows:
            record["jobs"].append(
                {
                    "id": "blocked",
                    "tenant": "project",
                    "arrival": 0,
                    "duration": 4,
                    "gpu_count": 3,
                    "start": None,
                    "end": None,
                    "wait": None,
                    "jct": None,
                    "nodes": [],
                }
            )
            record["metrics"]["submitted"] = record["tenants"][0]["submitted"] = 4

    store = Experiments(tmp_path, Lab(tmp_path / "unused"), asyncio.Semaphore(1))
    sid, rid = "1" * 32, "2" * 32
    snapshot = {"policy": {"mode": "global", "policy": "spread", "version": 0}}
    snapshot["digest"] = digest(snapshot)
    (store.snapshots / sid).mkdir()
    save(store.snapshots / sid / "snapshot.json", snapshot)
    store.index[sid] = {"online": True, "file_sha256": digest(snapshot)}
    (store.runs / rid).mkdir()
    trial = {
        "id": rid,
        "actions": [],
        "baseline": SPREAD,
        "request": {"snapshot_id": sid},
    }
    output = {"results": rows, "manifest": {"snapshot_digest": snapshot["digest"]}}
    options = {"goal": "throughput", "constraints": {"min_completion": 0.75}}
    await store.rate(trial, output, options)
    rating = read(store.runs / rid / "rating.json")
    assert rating["recommended"] == (None if blocked else PACK)
    assert rating["pareto"] == trial["applicable"] == ([] if blocked else [PACK])
    if blocked:
        assert all(
            not entry["eligible"] and entry["reasons"] for entry in rating["ranking"]
        )
    else:
        assert rating["boundaries"]["fairness_discriminative"] is False
        assert (
            rating["recommendation_summary"]["task_impact"]["wait_improved_jobs"] == 1
        )


@pytest.mark.parametrize(
    "changed",
    [
        {"id": "other"},
        {"id": "j1"},
        {"tenant": "other"},
        {"arrival": 1},
        {"duration": 5},
        {"gpu_count": 2},
    ],
)
def test_same_digest_cannot_hide_changed_job_submissions(changed: Row) -> None:
    rows = _pair()
    rows[0]["jobs"][0].update(changed)
    with pytest.raises(ValueError):
        evaluate(rows, SPREAD)


def test_distinct_seed_pairs_must_agree_even_when_digest_sets_are_equal() -> None:
    rows = _pair() + _pair(43, "b" * 64)
    rows[0]["seed"], rows[2]["seed"] = rows[2]["seed"], rows[0]["seed"]
    rating = evaluate(rows, SPREAD)
    candidate = next(r for r in rating["ranking"] if r["policy"] == PACK)
    assert not candidate["eligible"] and candidate["reasons"]
    assert PACK not in rating["pareto"] and rating["recommended"] != PACK


def test_duplicate_policy_seed_is_ambiguous_but_repeated_input_is_one_sample() -> None:
    rows = _pair() + _pair(43)
    valid = evaluate(rows, SPREAD)
    assert valid["recommended"] == PACK
    assert valid["recommendation_summary"]["stability"]["paired_scenarios"] == 1
    with pytest.raises(ValueError):
        evaluate([*rows, deepcopy(rows[0])], SPREAD)


def test_identical_inputs_with_different_outcomes_are_not_averaged_into_a_win() -> None:
    rows = _pair() + _pair(43)
    # Trial 2 now has spread's observed placement, while declaring the same
    # deterministic packing policy and scenario digest as trial 1.
    rows[2] = {**deepcopy(rows[3]), "policy": PACK}
    outcome = evaluate(rows, SPREAD)
    candidate = next(r for r in outcome["ranking"] if r["policy"] == PACK)
    assert not candidate["eligible"] and candidate["reasons"]
    assert outcome["recommended"] != PACK


def test_opposite_paired_effects_do_not_imply_low_uncertainty() -> None:
    rows = _pair() + _pair(43, "b" * 64)
    rows[2]["policy"], rows[3]["policy"] = SPREAD, PACK
    outcome = evaluate(rows, SPREAD)
    candidate = next(r for r in outcome["ranking"] if r["policy"] == PACK)
    series = candidate["uncertainty"]["score"]
    assert series["mean"] == pytest.approx(0)
    assert series["std"] > 0 and series["level"] != "low"
    assert candidate["stability"]["win_rate"] == 0.5


def test_missing_baseline_metric_cannot_produce_a_winner_without_a_score() -> None:
    rows = _pair()
    rows[1]["metrics"]["throughput"] = None
    rating = evaluate(rows, SPREAD)
    assert rating["recommended"] is None
    assert not any(entry["eligible"] for entry in rating["ranking"])


def test_one_tenant_cannot_distinguish_policies_using_only_jain_fairness() -> None:
    options = {"goal": "custom", "weights": {"jain_fairness": 1}}
    outcome = evaluate(_pair(), SPREAD, options)
    assert outcome["boundaries"]["fairness_discriminative"] is False
    assert outcome["recommended"] is None
    assert all(not r["eligible"] and r["reasons"] for r in outcome["ranking"])


def test_finite_proportional_custom_weights_preserve_the_ranking() -> None:
    def score(scale: float) -> Row:
        weights = {"throughput": scale, "p95_wait": scale}
        return evaluate(_pair(), SPREAD, {"goal": "custom", "weights": weights})

    normal, large = score(1), score(1e308)
    assert large["weights"] == normal["weights"]
    assert large["recommended"] == normal["recommended"] == PACK
