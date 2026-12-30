"""Unit tests for Observatory pure-Python ORBIT rating core."""

from __future__ import annotations

import copy
import math
from types import MappingProxyType
from typing import Any

import pytest

from observatory.orbit_rating import (
    DEFAULT_MAX_FAIRNESS_DROP,
    DEFAULT_MAX_SLA_REGRESSION,
    DEFAULT_MIN_COMPLETION,
    DEFAULT_MIN_FAIRNESS,
    DEFAULT_SEVERE_SLA_VIOLATION,
    EVIDENCE_KIND,
    evaluate,
)


def _make_result(
    policy: str,
    *,
    seed: int | str = 42,
    scenario_digest: str = "a" * 64,
    mapping_fidelity: str | None = "exact_mini_batch",
    submitted: int | float = 20,
    completed: int | float = 20,
    throughput: float | None = 2.0,
    p95_wait: float | None = 10.0,
    jain_fairness: float | None = 0.90,
    utilization: float | None = 0.70,
    sla_violation_rate: float | None = None,
    mean_wait: float | None = 4.0,
    mean_jct: float | None = 25.0,
    jobs: list[dict[str, Any]] | None = None,
    tenants: list[dict[str, Any]] | None = None,
    extra_metrics: dict[str, Any] | None = None,
    extra_fields: dict[str, Any] | None = None,
) -> dict[str, Any]:
    metrics: dict[str, Any] = {
        "submitted": submitted,
        "completed": completed,
        "utilization": utilization,
        "mean_wait": mean_wait,
        "p50_wait": 3.0,
        "p95_wait": p95_wait,
        "p99_wait": 12.0,
        "mean_jct": mean_jct,
        "makespan": 100.0,
        "throughput": throughput,
        "sla_violation_rate": sla_violation_rate,
        "jain_fairness": jain_fairness,
        "fragmentation": 0.1,
        "memory_waste": 0.05,
        "preemptions": 0,
        "recovery_cost": 0.0,
    }
    if extra_metrics:
        metrics.update(extra_metrics)

    record: dict[str, Any] = {
        "policy": policy,
        "seed": seed,
        "scenario_digest": scenario_digest,
        "metrics": metrics,
    }
    if mapping_fidelity is not None:
        record["mapping_fidelity"] = mapping_fidelity
    if jobs is not None:
        record["jobs"] = jobs
    if tenants is not None:
        record["tenants"] = tenants
    if extra_fields:
        record.update(extra_fields)
    return record


def _multi_tenant_list(wait_a: float, wait_b: float) -> list[dict[str, Any]]:
    return [
        {"id": "tenant-a", "submitted": 10, "completed": 10, "mean_wait": wait_a},
        {"id": "tenant-b", "submitted": 10, "completed": 10, "mean_wait": wait_b},
    ]


class TestRankingAndGoals:
    def test_goal_changes_winner_and_preserves_baseline_zero_score(self) -> None:
        results = [
            _make_result(
                "mini-binpack",
                throughput=2.0,
                p95_wait=10.0,
                jain_fairness=0.88,
                utilization=0.72,
                tenants=_multi_tenant_list(4.0, 4.0),
            ),
            _make_result(
                "mini-spread",
                throughput=3.6,
                p95_wait=10.5,
                jain_fairness=0.86,
                utilization=0.70,
                tenants=_multi_tenant_list(5.0, 5.0),
            ),
            _make_result(
                "mini-low-lat",
                throughput=1.5,
                p95_wait=5.0,
                jain_fairness=0.90,
                utilization=0.68,
                tenants=_multi_tenant_list(2.0, 2.0),
            ),
        ]

        out_tp = evaluate(results, "mini-binpack", {"goal": "throughput"})
        assert out_tp["evidence_kind"] == EVIDENCE_KIND
        assert out_tp["runtime_verified"] is False
        assert out_tp["baseline"] == "mini-binpack"
        assert out_tp["recommended"] == "mini-spread"

        base_entry = next(e for e in out_tp["ranking"] if e["policy"] == "mini-binpack")
        assert base_entry["score"] == pytest.approx(0.0)
        assert base_entry["eligible"] is True

        out_lat = evaluate(results, "mini-binpack", {"goal": "latency"})
        assert out_lat["recommended"] == "mini-low-lat"

        out_custom = evaluate(
            results,
            "mini-binpack",
            {
                "goal": "custom",
                "weights": {
                    "throughput": 0.0,
                    "p95_wait": 0.0,
                    "jain_fairness": 0.0,
                    "utilization": 1.0,
                },
            },
        )
        assert out_custom["recommended"] == "mini-binpack"
        assert out_custom["recommendation_summary"]["status"] == "keep_baseline"

    def test_exact_tie_conservatively_keeps_baseline(self) -> None:
        results = [
            _make_result(
                "mini-spread",
                throughput=2.0,
                p95_wait=10.0,
                jain_fairness=0.90,
                utilization=0.75,
            ),
            _make_result(
                "mini-binpack",
                throughput=2.0,
                p95_wait=10.0,
                jain_fairness=0.90,
                utilization=0.75,
            ),
        ]
        out = evaluate(results, "mini-binpack", {"goal": "throughput"})
        assert out["recommended"] == "mini-binpack"
        assert out["ranking"][0]["policy"] == "mini-binpack"

    def test_pareto_excludes_dominated_and_ineligible_policies(self) -> None:
        results = [
            _make_result(
                "mini-binpack",
                throughput=2.0,
                p95_wait=10.0,
                jain_fairness=0.85,
                utilization=0.70,
            ),
            _make_result(
                "mini-spread",
                throughput=2.4,
                p95_wait=12.0,
                jain_fairness=0.85,
                utilization=0.75,
            ),
            _make_result(
                "mini-dominated",
                throughput=1.8,
                p95_wait=15.0,
                jain_fairness=0.80,
                utilization=0.65,
            ),
            _make_result(
                "mini-incomplete",
                submitted=20,
                completed=10,
                throughput=5.0,
                p95_wait=1.0,
                jain_fairness=0.99,
                utilization=0.99,
            ),
        ]
        out = evaluate(results, "mini-binpack", {"goal": "throughput"})
        assert set(out["pareto"]) == {"mini-binpack", "mini-spread"}
        assert "mini-dominated" not in out["pareto"]
        assert "mini-incomplete" not in out["pareto"]


class TestConstraintsAndGuardrails:
    def test_default_disallows_incomplete_tasks_and_unplaced_jobs(self) -> None:
        results = [
            _make_result("mini-binpack", submitted=20, completed=20),
            _make_result(
                "mini-spread",
                submitted=20,
                completed=19,
                throughput=4.0,
                p95_wait=2.0,
                utilization=0.95,
            ),
        ]
        out = evaluate(results, "mini-binpack", {"goal": "throughput"})
        assert out["constraints"]["effective"]["min_completion"] == (DEFAULT_MIN_COMPLETION)
        assert out["recommended"] == "mini-binpack"
        spread = next(e for e in out["ranking"] if e["policy"] == "mini-spread")
        assert spread["eligible"] is False
        assert any("incomplete_placement" in r for r in spread["reasons"])

        # A lower requested threshold cannot conceal unfinished jobs.
        out_relaxed = evaluate(
            results,
            "mini-binpack",
            {"goal": "throughput", "constraints": {"min_completion": 0.95}},
        )
        assert out_relaxed["recommended"] == "mini-binpack"
        assert out_relaxed["constraints"]["effective"]["min_completion"] == 1.0

        # Job-level unplaced job is caught under default min_completion=1.0.
        job_results = [
            _make_result(
                "mini-binpack",
                submitted=1,
                completed=1,
                jobs=[
                    {
                        "id": "j1",
                        "tenant": "t1",
                        "arrival": 0,
                        "start": 0,
                        "end": 5,
                        "wait": 0,
                        "jct": 5,
                        "nodes": ["n1"],
                        "gpu_count": 1,
                    }
                ],
            ),
            _make_result(
                "mini-spread",
                submitted=1,
                completed=1,
                throughput=3.0,
                jobs=[
                    {
                        "id": "j1",
                        "tenant": "t1",
                        "arrival": 0,
                        "start": None,
                        "end": None,
                        "wait": None,
                        "jct": None,
                        "nodes": [],
                        "gpu_count": 1,
                    }
                ],
            ),
        ]
        out_jobs = evaluate(job_results, "mini-binpack", None)
        spread_job = next(e for e in out_jobs["ranking"] if e["policy"] == "mini-spread")
        assert spread_job["eligible"] is False
        assert any("unplaced_jobs" in r for r in spread_job["reasons"])

    def test_sla_absent_rejected_only_when_explicit_max_sla_set(self) -> None:
        results = [
            _make_result("mini-binpack", sla_violation_rate=None, throughput=2.0),
            _make_result("mini-spread", sla_violation_rate=None, throughput=2.5),
        ]

        out_no_sla = evaluate(results, "mini-binpack", {"goal": "throughput"})
        assert out_no_sla["recommended"] == "mini-spread"
        assert out_no_sla["boundaries"]["sla_available"] is False

        out_explicit = evaluate(
            results,
            "mini-binpack",
            {"constraints": {"max_sla": 0.10}},
        )
        assert out_explicit["recommended"] is None
        for entry in out_explicit["ranking"]:
            assert entry["eligible"] is False
            assert any("missing_sla_for_explicit_max_sla" in r for r in entry["reasons"])

    def test_sla_present_protects_against_severe_violation_and_regression(
        self,
    ) -> None:
        # Severe absolute violation (> 0.20)
        res_abs = [
            _make_result("mini-binpack", sla_violation_rate=0.05, throughput=2.0),
            _make_result(
                "mini-spread",
                sla_violation_rate=DEFAULT_SEVERE_SLA_VIOLATION + 0.05,
                throughput=3.5,
            ),
        ]
        out_abs = evaluate(res_abs, "mini-binpack", {"goal": "throughput"})
        assert out_abs["recommended"] == "mini-binpack"
        spread_abs = next(e for e in out_abs["ranking"] if e["policy"] == "mini-spread")
        assert spread_abs["eligible"] is False
        assert any("default_severe_sla_violation" in r for r in spread_abs["reasons"])

        # Severe relative regression (> +0.10 over baseline) even below 0.20
        res_reg = [
            _make_result("mini-binpack", sla_violation_rate=0.01, throughput=2.0),
            _make_result(
                "mini-spread",
                sla_violation_rate=0.01 + DEFAULT_MAX_SLA_REGRESSION + 0.04,
                throughput=3.5,
            ),
        ]
        out_reg = evaluate(res_reg, "mini-binpack", {"goal": "throughput"})
        assert out_reg["recommended"] == "mini-binpack"
        spread_reg = next(e for e in out_reg["ranking"] if e["policy"] == "mini-spread")
        assert spread_reg["eligible"] is False
        assert any("default_severe_sla_regression" in r for r in spread_reg["reasons"])

    def test_severe_fairness_degradation_cannot_be_overridden_by_weights(
        self,
    ) -> None:
        results = [
            _make_result(
                "mini-binpack",
                throughput=2.0,
                p95_wait=10.0,
                jain_fairness=0.90,
                utilization=0.70,
                tenants=_multi_tenant_list(4.0, 4.0),
            ),
            _make_result(
                "mini-starve-drop",
                throughput=5.0,
                p95_wait=5.0,
                jain_fairness=0.90 - DEFAULT_MAX_FAIRNESS_DROP - 0.05,
                utilization=0.95,
                tenants=_multi_tenant_list(1.0, 15.0),
            ),
            _make_result(
                "mini-starve-floor",
                throughput=5.0,
                p95_wait=5.0,
                jain_fairness=DEFAULT_MIN_FAIRNESS - 0.05,
                utilization=0.95,
                tenants=_multi_tenant_list(1.0, 30.0),
            ),
        ]
        out = evaluate(
            results,
            "mini-binpack",
            {
                "goal": "custom",
                "weights": {
                    "throughput": 1.0,
                    "p95_wait": 0.0,
                    "jain_fairness": 0.0,
                    "utilization": 0.0,
                },
            },
        )
        assert out["recommended"] == "mini-binpack"
        by_p = {e["policy"]: e for e in out["ranking"]}
        assert by_p["mini-starve-drop"]["eligible"] is False
        assert any("default_severe_fairness_drop" in r for r in by_p["mini-starve-drop"]["reasons"])
        assert by_p["mini-starve-floor"]["eligible"] is False
        assert any(
            "default_severe_fairness_floor" in r for r in by_p["mini-starve-floor"]["reasons"]
        )

    def test_single_tenant_fairness_boundary_is_non_discriminative(self) -> None:
        single_tenants = [{"id": "only-tenant", "submitted": 20, "completed": 20, "mean_wait": 3.0}]
        results = [
            _make_result(
                "mini-binpack",
                throughput=2.0,
                jain_fairness=None,
                tenants=single_tenants,
            ),
            _make_result(
                "mini-spread",
                throughput=2.5,
                jain_fairness=None,
                tenants=single_tenants,
            ),
        ]
        out = evaluate(results, "mini-binpack", {"goal": "throughput"})
        assert out["boundaries"]["single_tenant"] is True
        assert out["boundaries"]["fairness_discriminative"] is False
        assert "jain_fairness" not in out["pareto_objectives"]
        assert out["recommended"] == "mini-spread"

        spread = next(e for e in out["ranking"] if e["policy"] == "mini-spread")
        assert spread["metric_scores"]["jain_fairness"] == 0.0
        assert spread["vs_baseline"]["deltas"]["jain_fairness"]["effect"] == ("non_discriminative")

        # Explicit min_fairness still rejects when fairness is missing.
        out_req = evaluate(
            results,
            "mini-binpack",
            {"constraints": {"min_fairness": 0.80}},
        )
        assert out_req["recommended"] is None

    def test_per_seed_filtering_not_masked_by_good_mean(self) -> None:
        d1, d2 = "1" * 64, "2" * 64
        results = [
            _make_result("mini-binpack", seed=1, scenario_digest=d1, p95_wait=9.0),
            _make_result("mini-binpack", seed=2, scenario_digest=d2, p95_wait=9.0),
            # Mean p95_wait = 7.0 <= 10.0, but seed 2 is 12.0 > 10.0!
            _make_result(
                "mini-spread",
                seed=1,
                scenario_digest=d1,
                p95_wait=2.0,
                throughput=3.0,
            ),
            _make_result(
                "mini-spread",
                seed=2,
                scenario_digest=d2,
                p95_wait=12.0,
                throughput=3.0,
            ),
        ]
        out = evaluate(
            results,
            "mini-binpack",
            {"goal": "throughput", "constraints": {"max_p95": 10.0}},
        )
        assert out["recommended"] == "mini-binpack"
        spread = next(e for e in out["ranking"] if e["policy"] == "mini-spread")
        assert spread["eligible"] is False
        assert any("constraint_max_p95" in r for r in spread["reasons"])

    def test_cross_group_mismatches_and_missing_mandatory_metrics_rejected(
        self,
    ) -> None:
        d1, d2 = "1" * 64, "2" * 64
        results = [
            _make_result(
                "mini-binpack",
                seed=1,
                scenario_digest=d1,
                submitted=20,
                completed=20,
            ),
            _make_result(
                "mini-binpack",
                seed=2,
                scenario_digest=d2,
                submitted=20,
                completed=20,
            ),
            # Missing d2 -> scenario set mismatch
            _make_result(
                "mini-missing-scenario",
                seed=1,
                scenario_digest=d1,
                throughput=4.0,
            ),
            # Fidelity mismatch with baseline
            _make_result(
                "lab-native",
                seed=1,
                scenario_digest=d1,
                mapping_fidelity="lab_research_only",
                throughput=4.0,
            ),
            _make_result(
                "lab-native",
                seed=2,
                scenario_digest=d2,
                mapping_fidelity="lab_research_only",
                throughput=4.0,
            ),
            # Missing mandatory metric (p95_wait=None)
            _make_result(
                "mini-missing-p95",
                seed=1,
                scenario_digest=d1,
                p95_wait=None,
                throughput=5.0,
            ),
            _make_result(
                "mini-missing-p95",
                seed=2,
                scenario_digest=d2,
                p95_wait=1.0,
                throughput=5.0,
            ),
            # Submitted task count mismatch on d1
            _make_result(
                "mini-sub-mismatch",
                seed=1,
                scenario_digest=d1,
                submitted=10,
                completed=10,
                throughput=5.0,
            ),
            _make_result(
                "mini-sub-mismatch",
                seed=2,
                scenario_digest=d2,
                submitted=20,
                completed=20,
                throughput=5.0,
            ),
        ]
        out = evaluate(results, "mini-binpack", {"goal": "throughput"})
        assert out["recommended"] == "mini-binpack"
        by_p = {e["policy"]: e for e in out["ranking"]}
        assert by_p["mini-missing-scenario"]["eligible"] is False
        assert any(
            "cross_group_scenario_mismatch" in r for r in by_p["mini-missing-scenario"]["reasons"]
        )
        assert by_p["lab-native"]["eligible"] is False
        assert any(
            "cross_group_mapping_fidelity_mismatch" in r for r in by_p["lab-native"]["reasons"]
        )
        assert by_p["mini-missing-p95"]["eligible"] is False
        assert by_p["mini-missing-p95"]["score"] is None
        assert by_p["mini-sub-mismatch"]["eligible"] is False
        assert any(
            "cross_group_submitted_mismatch" in r for r in by_p["mini-sub-mismatch"]["reasons"]
        )


class TestDeduplicationAndExplainability:
    def test_deduplicates_by_scenario_digest_with_equal_weight_merge(
        self,
    ) -> None:
        d1, d2 = "a" * 64, "b" * 64
        # d1 appears twice (static jitter=0 duplicate seeds), d2 appears once.
        # Equal-weight merge across unique scenarios must yield (1.0 + 3.0)/2 = 2.0,
        # NOT (1.0 + 1.0 + 3.0)/3 = 1.6667.
        results = [
            _make_result(
                "mini-binpack",
                seed=1,
                scenario_digest=d1,
                throughput=1.0,
                p95_wait=10.0,
            ),
            _make_result(
                "mini-binpack",
                seed=2,
                scenario_digest=d1,
                throughput=1.0,
                p95_wait=10.0,
            ),
            _make_result(
                "mini-binpack",
                seed=3,
                scenario_digest=d2,
                throughput=3.0,
                p95_wait=6.0,
            ),
            _make_result(
                "mini-spread",
                seed=1,
                scenario_digest=d1,
                throughput=2.0,
                p95_wait=8.0,
            ),
            _make_result(
                "mini-spread",
                seed=2,
                scenario_digest=d1,
                throughput=2.0,
                p95_wait=8.0,
            ),
            _make_result(
                "mini-spread",
                seed=3,
                scenario_digest=d2,
                throughput=4.0,
                p95_wait=4.0,
            ),
        ]
        out = evaluate(results, "mini-binpack", {"goal": "throughput"})
        assert out["samples"]["deduplication_applied"] is True
        assert out["samples"]["baseline_raw_records"] == 3
        assert out["samples"]["baseline_unique_scenarios"] == 2
        assert out["samples"]["baseline_duplicate_records"] == 1

        by_p = {e["policy"]: e for e in out["ranking"]}
        assert by_p["mini-binpack"]["metrics"]["throughput"] == pytest.approx(2.0)
        assert by_p["mini-spread"]["metrics"]["throughput"] == pytest.approx(3.0)
        assert by_p["mini-spread"]["samples"]["unique_scenarios"] == 2
        assert by_p["mini-spread"]["samples"]["duplicate_records"] == 1

        # Multi-scenario stability & uncertainty populated
        stab = by_p["mini-spread"]["stability"]
        assert stab["paired_scenarios"] == 2
        assert stab["win_scenarios"] == 2
        assert stab["win_rate"] == pytest.approx(1.0)
        assert stab["assessment"] == "consistent_improvement"

        unc = by_p["mini-spread"]["uncertainty"]["metrics"]["throughput"]
        assert unc["sample_count"] == 2
        assert unc["std"] is not None
        assert unc["ci95_half_width"] is not None

    def test_duplicate_scenario_seed_failure_still_rejects_policy(
        self,
    ) -> None:
        digest = "c" * 64
        results = [
            _make_result("mini-binpack", seed=1, scenario_digest=digest),
            _make_result("mini-binpack", seed=2, scenario_digest=digest),
            _make_result(
                "mini-spread",
                seed=1,
                scenario_digest=digest,
                throughput=3.0,
                completed=20,
            ),
            # Same scenario_digest but seed 2 misses a completed task.
            _make_result(
                "mini-spread",
                seed=2,
                scenario_digest=digest,
                throughput=3.0,
                completed=19,
            ),
        ]
        out = evaluate(results, "mini-binpack", {"goal": "throughput"})
        assert out["recommended"] == "mini-binpack"
        spread = next(e for e in out["ranking"] if e["policy"] == "mini-spread")
        assert spread["eligible"] is False
        assert any("incomplete_placement" in r for r in spread["reasons"])

    def test_recommendation_summary_details_and_simulation_qualification(
        self,
    ) -> None:
        jobs_base = [
            {
                "id": "j1",
                "tenant": "t1",
                "arrival": 0.0,
                "start": 5.0,
                "end": 15.0,
                "wait": 5.0,
                "jct": 15.0,
                "nodes": ["n1"],
                "gpu_count": 1,
            },
            {
                "id": "j2",
                "tenant": "t2",
                "arrival": 0.0,
                "start": 4.0,
                "end": 14.0,
                "wait": 4.0,
                "jct": 14.0,
                "nodes": ["n2"],
                "gpu_count": 1,
            },
        ]
        jobs_cand = [
            {
                "id": "j1",
                "tenant": "t1",
                "arrival": 0.0,
                "start": 2.0,
                "end": 12.0,
                "wait": 2.0,
                "jct": 12.0,
                "nodes": ["n1"],
                "gpu_count": 1,
            },
            {
                "id": "j2",
                "tenant": "t2",
                "arrival": 0.0,
                "start": 6.0,
                "end": 16.0,
                "wait": 6.0,
                "jct": 16.0,
                "nodes": ["n2"],
                "gpu_count": 1,
            },
        ]
        results = [
            _make_result(
                "mini-binpack",
                mapping_fidelity="lab_research_only",
                throughput=2.0,
                p95_wait=10.0,
                utilization=0.75,
                submitted=len(jobs_base),
                completed=len(jobs_base),
                jobs=jobs_base,
                tenants=_multi_tenant_list(5.0, 4.0),
            ),
            _make_result(
                "mini-spread",
                mapping_fidelity="lab_research_only",
                throughput=2.6,
                p95_wait=8.0,
                utilization=0.70,
                submitted=len(jobs_cand),
                completed=len(jobs_cand),
                jobs=jobs_cand,
                tenants=_multi_tenant_list(2.0, 6.0),
            ),
        ]
        out = evaluate(results, "mini-binpack", {"goal": "throughput"})
        summary = out["recommendation_summary"]
        assert summary["recommended"] == "mini-spread"
        assert summary["pareto"]["in_pareto"] is True

        # Gains and costs captured
        gain_metrics = {g["metric"] for g in summary["vs_baseline"]["gains"]}
        cost_metrics = {c["metric"] for c in summary["vs_baseline"]["costs"]}
        assert "throughput" in gain_metrics
        assert "p95_wait" in gain_metrics
        assert "utilization" in cost_metrics

        # Job-level impact captured
        t_imp = summary["task_impact"]
        assert t_imp["job_level_available"] is True
        assert t_imp["compared_jobs"] == 2
        assert t_imp["wait_improved_jobs"] == 1
        assert t_imp["wait_regressed_jobs"] == 1
        assert t_imp["max_wait_increase"] == pytest.approx(2.0)
        assert t_imp["max_wait_decrease"] == pytest.approx(3.0)

        # Tenant-level impact captured
        ten_imp = summary["tenant_impact"]
        assert ten_imp["tenant_level_available"] is True
        assert ten_imp["improved_tenants"] == ["tenant-a"]
        assert ten_imp["regressed_tenants"] == ["tenant-b"]
        assert ten_imp["worst_tenant_wait_increase"]["tenant_id"] == "tenant-b"

        # Single scenario explicitly marked unverified
        assert summary["uncertainty"]["score"]["level"] == "insufficient_samples"
        assert summary["stability"]["assessment"] == "single_scenario_unverified"

        # Qualification never conflates simulation with runtime execution
        qual = summary["qualification"]
        assert qual["evidence_kind"] == "SIMULATED"
        assert qual["runtime_verified"] is False
        assert qual["can_apply_directly"] is False
        assert qual["exact_mini_mapping"] is False
        assert "policy_shadow" in qual["required_control_plane_checks"]
        assert "explicit_confirm" in qual["required_control_plane_checks"]


class TestValidationErrorsAndCompatibility:
    @pytest.mark.parametrize("bad_num", [math.nan, math.inf, -math.inf, True])
    def test_rejects_non_finite_or_bool_metrics(self, bad_num: Any) -> None:
        results = [
            _make_result("mini-binpack", throughput=bad_num),
        ]
        with pytest.raises(ValueError):
            evaluate(results, "mini-binpack", None)

    @pytest.mark.parametrize("bad_num", [math.nan, math.inf, -1.0, True])
    def test_rejects_invalid_option_weights_and_constraints(
        self,
        bad_num: Any,
    ) -> None:
        results = [_make_result("mini-binpack")]
        with pytest.raises(ValueError):
            evaluate(
                results,
                "mini-binpack",
                {"goal": "custom", "weights": {"throughput": bad_num}},
            )
        with pytest.raises(ValueError):
            evaluate(
                results,
                "mini-binpack",
                {"constraints": {"max_p95": bad_num}},
            )

    def test_rejects_invalid_contracts_and_options(self) -> None:
        valid = [_make_result("mini-binpack")]

        with pytest.raises(ValueError):
            evaluate([], "mini-binpack", None)
        with pytest.raises(ValueError):
            evaluate("not-a-list", "mini-binpack", None)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            evaluate(valid, "missing-policy", None)
        with pytest.raises(ValueError):
            evaluate(valid, "", None)
        with pytest.raises(ValueError):
            evaluate(valid, "mini-binpack", {"goal": "unknown"})
        with pytest.raises(ValueError):
            evaluate(valid, "mini-binpack", {"goal": "custom"})
        with pytest.raises(ValueError):
            evaluate(
                valid,
                "mini-binpack",
                {"goal": "custom", "weights": {"throughput": 0.0}},
            )
        with pytest.raises(ValueError):
            evaluate(
                valid,
                "mini-binpack",
                {"weights": {"latency": 1.0}},
            )
        with pytest.raises(ValueError):
            evaluate(
                valid,
                "mini-binpack",
                {"constraints": {"unknown_limit": 0.5}},
            )
        with pytest.raises(ValueError):
            evaluate(
                valid,
                "mini-binpack",
                {"unexpected": 1},
            )
        with pytest.raises(ValueError):
            evaluate(
                [_make_result("mini-binpack", utilization=1.2)],
                "mini-binpack",
                None,
            )
        with pytest.raises(ValueError):
            evaluate(
                [_make_result("mini-binpack", submitted=10, completed=11)],
                "mini-binpack",
                None,
            )
        with pytest.raises(ValueError):
            evaluate(
                [_make_result("mini-binpack", mapping_fidelity="unknown_mode")],
                "mini-binpack",
                None,
            )
        with pytest.raises(ValueError):
            evaluate(
                [_make_result("mini-binpack", seed=True)],
                "mini-binpack",
                None,
            )
        with pytest.raises(ValueError):
            evaluate(
                [_make_result("mini-binpack", scenario_digest="")],
                "mini-binpack",
                None,
            )
        with pytest.raises(ValueError):
            evaluate(
                [
                    _make_result(
                        "mini-binpack",
                        extra_metrics={"custom_stat": math.nan},
                    )
                ],
                "mini-binpack",
                None,
            )

    def test_compatibility_minimal_records_readonly_inputs_and_order_invariance(
        self,
    ) -> None:
        minimal_a = {
            "policy": "mini-binpack",
            "seed": "seed-a",
            "scenario_digest": "d" * 64,
            "metrics": {
                "submitted": 10,
                "completed": 10,
                "throughput": 2,
                "p95_wait": 5,
                "jain_fairness": 0.9,
                "utilization": 0.7,
            },
            "future_extension_field": {"note": "ignored"},
        }
        minimal_b = {
            "policy": "mini-spread",
            "seed": "seed-a",
            "scenario_digest": "d" * 64,
            "metrics": {
                "submitted": 10,
                "completed": 10,
                "throughput": 3,
                "p95_wait": 4,
                "jain_fairness": 0.92,
                "utilization": 0.75,
            },
        }
        snapshot_in = copy.deepcopy([minimal_a, minimal_b])
        readonly_options = MappingProxyType(
            {
                "weights": MappingProxyType({"throughput": 3, "p95_wait": 1}),
                "constraints": MappingProxyType(
                    {
                        "max_sla": None,
                        "min_fairness": None,
                        "min_completion": None,
                        "max_p95": None,
                    }
                ),
            }
        )

        out_1 = evaluate((minimal_a, minimal_b), "mini-binpack", readonly_options)
        out_2 = evaluate((minimal_b, minimal_a), "mini-binpack", readonly_options)

        assert [minimal_a, minimal_b] == snapshot_in
        assert out_1["goal"] == "custom"
        assert out_1["weights"]["throughput"] == pytest.approx(0.75)
        assert out_1["weights"]["p95_wait"] == pytest.approx(0.25)
        assert out_1["recommended"] == "mini-spread"
        assert out_1["ranking"] == out_2["ranking"]
        assert out_1["pareto"] == out_2["pareto"]
        assert out_1["boundaries"]["mapping_fidelity"] is None
        assert out_1["recommendation_summary"]["qualification"]["exact_mini_mapping"] is False
