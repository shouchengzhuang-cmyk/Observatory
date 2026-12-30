"""Pure-Python simulation rating and recommendation core for Project ORBIT.

Evaluates Lab v2 simulation results against a baseline policy with explicit
per-metric semantics, per-seed hard filtering, scenario-digest deduplication,
equal-weight aggregation, Pareto frontier analysis, and strict separation
between simulated recommendations and control-plane execution authority.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

EVIDENCE_KIND = "SIMULATED"
EPS = 1e-12

VALID_GOALS = (
    "throughput",
    "latency",
    "fairness",
    "utilization",
    "custom",
)
WEIGHT_KEYS = (
    "throughput",
    "p95_wait",
    "jain_fairness",
    "utilization",
)
CONSTRAINT_KEYS = (
    "max_sla",
    "min_fairness",
    "min_completion",
    "max_p95",
)
OPTION_KEYS = ("goal", "weights", "constraints")
VALID_MAPPING_FIDELITIES = ("exact_mini_batch", "lab_research_only")

GOAL_WEIGHTS: dict[str, dict[str, float]] = {
    "throughput": {
        "throughput": 0.45,
        "p95_wait": 0.25,
        "jain_fairness": 0.15,
        "utilization": 0.15,
    },
    "latency": {
        "throughput": 0.20,
        "p95_wait": 0.50,
        "jain_fairness": 0.15,
        "utilization": 0.15,
    },
    "fairness": {
        "throughput": 0.20,
        "p95_wait": 0.20,
        "jain_fairness": 0.45,
        "utilization": 0.15,
    },
    "utilization": {
        "throughput": 0.25,
        "p95_wait": 0.20,
        "jain_fairness": 0.15,
        "utilization": 0.40,
    },
}

# Default safety guardrails when explicit constraints are not supplied.
DEFAULT_MIN_COMPLETION = 1.0
DEFAULT_SEVERE_SLA_VIOLATION = 0.20
DEFAULT_MAX_SLA_REGRESSION = 0.10
DEFAULT_MIN_FAIRNESS = 0.50
DEFAULT_MAX_FAIRNESS_DROP = 0.15

REQUIRED_CONTROL_PLANE_CHECKS = (
    "online_saved_snapshot",
    "expected_policy_version",
    "successful_experiment",
    "exact_mini_batch_mapping",
    "hard_constraints_passed",
    "policy_preview",
    "policy_shadow",
    "explicit_confirm",
)

# Direction of improvement for core and auxiliary Lab metrics.
METRIC_DIRECTIONS: dict[str, str] = {
    "throughput": "higher_is_better",
    "p95_wait": "lower_is_better",
    "jain_fairness": "higher_is_better",
    "utilization": "higher_is_better",
    "completion_rate": "higher_is_better",
    "sla_violation_rate": "lower_is_better",
    "mean_wait": "lower_is_better",
    "p50_wait": "lower_is_better",
    "p99_wait": "lower_is_better",
    "mean_jct": "lower_is_better",
    "makespan": "lower_is_better",
    "fragmentation": "lower_is_better",
    "memory_waste": "lower_is_better",
    "preemptions": "lower_is_better",
    "recovery_cost": "lower_is_better",
}

METRIC_SEMANTICS: dict[str, dict[str, Any]] = {
    "throughput": {
        "direction": "higher_is_better",
        "unit": "tasks/s",
        "range": [0.0, None],
        "score_formula": "(candidate - baseline) / (candidate + baseline)",
        "mandatory": "always",
    },
    "p95_wait": {
        "direction": "lower_is_better",
        "unit": "seconds",
        "range": [0.0, None],
        "score_formula": "(baseline - candidate) / (candidate + baseline)",
        "mandatory": "always",
    },
    "jain_fairness": {
        "direction": "higher_is_better",
        "unit": "ratio",
        "range": [0.0, 1.0],
        "score_formula": ("candidate - baseline (0.0 non-discriminative in single-tenant)"),
        "mandatory": "multi_tenant_or_explicit_min_fairness",
    },
    "utilization": {
        "direction": "higher_is_better",
        "unit": "ratio",
        "range": [0.0, 1.0],
        "score_formula": "candidate - baseline",
        "mandatory": "always",
    },
}

_RATIO_METRICS = frozenset({"utilization", "sla_violation_rate", "jain_fairness"})
_NON_NEGATIVE_METRICS = frozenset(
    {
        "submitted",
        "completed",
        "mean_wait",
        "p50_wait",
        "p95_wait",
        "p99_wait",
        "mean_jct",
        "makespan",
        "throughput",
        "fragmentation",
        "memory_waste",
        "preemptions",
        "recovery_cost",
    }
)
_AUX_METRICS = (
    "sla_violation_rate",
    "mean_wait",
    "p50_wait",
    "p99_wait",
    "mean_jct",
    "makespan",
    "fragmentation",
    "memory_waste",
    "preemptions",
    "recovery_cost",
)

# Two-sided 95% Student-t critical values for df = 1..30 (df > 30 uses 1.96).
_T_CRITICAL_95: dict[int, float] = {
    1: 12.706,
    2: 4.303,
    3: 3.182,
    4: 2.776,
    5: 2.571,
    6: 2.447,
    7: 2.365,
    8: 2.306,
    9: 2.262,
    10: 2.228,
    11: 2.201,
    12: 2.179,
    13: 2.160,
    14: 2.145,
    15: 2.131,
    16: 2.120,
    17: 2.110,
    18: 2.101,
    19: 2.093,
    20: 2.086,
    21: 2.080,
    22: 2.074,
    23: 2.069,
    24: 2.064,
    25: 2.060,
    26: 2.056,
    27: 2.052,
    28: 2.048,
    29: 2.045,
    30: 2.042,
}


@dataclass(frozen=True)
class _ParsedOptions:
    goal: str
    weights: dict[str, float]
    requested_constraints: dict[str, float | None]
    min_completion: float
    max_sla: float | None
    min_fairness: float | None
    max_p95: float | None


@dataclass(frozen=True)
class _JobRecord:
    job_id: str
    tenant: str | None
    wait: float | None
    jct: float | None
    placed: bool


@dataclass(frozen=True)
class _TenantRecord:
    tenant_id: str
    submitted: float | None
    completed: float | None
    mean_wait: float | None


@dataclass(frozen=True)
class _ParsedRecord:
    index: int
    policy: str
    seed: int | str
    scenario_digest: str
    mapping_fidelity: str | None
    metrics: dict[str, float | None]
    jobs: tuple[_JobRecord, ...] | None
    tenants: tuple[_TenantRecord, ...] | None
    unplaced_job_count: int


@dataclass(frozen=True)
class _ScenarioSample:
    scenario_digest: str
    seeds: tuple[int | str, ...]
    record_count: int
    metrics: dict[str, float | None]
    jobs: dict[str, _JobRecord] | None
    tenants: dict[str, _TenantRecord] | None
    unplaced_job_count: int


def _require_non_empty_str(value: Any, name: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{name} must be a non-empty string")
    return value


def _require_finite_number(
    value: Any,
    name: str,
    *,
    min_value: float | None = None,
    max_value: float | None = None,
) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite number")
    number = float(value)
    if not math.isfinite(number):
        raise ValueError(f"{name} must be finite, got {value!r}")
    if min_value is not None and number < min_value:
        raise ValueError(f"{name} must be >= {min_value}, got {number}")
    if max_value is not None and number > max_value:
        raise ValueError(f"{name} must be <= {max_value}, got {number}")
    return number


def _optional_finite_number(
    value: Any,
    name: str,
    *,
    min_value: float | None = None,
    max_value: float | None = None,
) -> float | None:
    if value is None:
        return None
    return _require_finite_number(
        value,
        name,
        min_value=min_value,
        max_value=max_value,
    )


def _parse_seed(value: Any, index: int) -> int | str:
    if isinstance(value, bool):
        raise ValueError(f"results[{index}].seed must not be a boolean")
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip():
        return value
    raise ValueError(f"results[{index}].seed must be an int or non-empty string")


def _parse_options(options: Mapping[str, Any] | None) -> _ParsedOptions:
    if options is None:
        opts: Mapping[str, Any] = {}
    elif isinstance(options, Mapping):
        opts = options
    else:
        raise ValueError("options must be a mapping or None")

    unknown_opts = sorted(set(opts.keys()) - set(OPTION_KEYS))
    if unknown_opts:
        raise ValueError(f"Unknown options keys: {', '.join(unknown_opts)}")

    raw_goal = opts.get("goal")
    raw_weights = opts.get("weights")
    raw_constraints = opts.get("constraints")

    if raw_goal is None:
        goal = "custom" if raw_weights is not None else "throughput"
    else:
        if not isinstance(raw_goal, str) or raw_goal not in VALID_GOALS:
            raise ValueError(f"options.goal must be one of {', '.join(VALID_GOALS)}")
        goal = raw_goal

    if raw_weights is not None:
        if not isinstance(raw_weights, Mapping):
            raise ValueError("options.weights must be a mapping")
        unknown_w = sorted(set(raw_weights.keys()) - set(WEIGHT_KEYS))
        if unknown_w:
            raise ValueError(
                f"Unknown weight keys: {', '.join(unknown_w)}; "
                f"allowed keys are {', '.join(WEIGHT_KEYS)}"
            )
        parsed_weights: dict[str, float] = {}
        for key in WEIGHT_KEYS:
            val = raw_weights.get(key, 0.0)
            parsed_weights[key] = _require_finite_number(
                val,
                f"options.weights.{key}",
                min_value=0.0,
            )
        largest = max(parsed_weights.values())
        if largest <= 0.0:
            raise ValueError("options.weights must have a positive sum")
        scaled = {k: v / largest for k, v in parsed_weights.items()}
        total_w = math.fsum(scaled.values())
        weights = {k: v / total_w for k, v in scaled.items()}
    else:
        if goal == "custom":
            raise ValueError("options.weights is required when options.goal='custom'")
        weights = dict(GOAL_WEIGHTS[goal])

    if raw_constraints is None:
        c_map: Mapping[str, Any] = {}
    elif isinstance(raw_constraints, Mapping):
        c_map = raw_constraints
    else:
        raise ValueError("options.constraints must be a mapping or None")

    unknown_c = sorted(set(c_map.keys()) - set(CONSTRAINT_KEYS))
    if unknown_c:
        raise ValueError(f"Unknown constraint keys: {', '.join(unknown_c)}")

    max_sla = _optional_finite_number(
        c_map.get("max_sla"),
        "options.constraints.max_sla",
        min_value=0.0,
        max_value=1.0,
    )
    min_fairness = _optional_finite_number(
        c_map.get("min_fairness"),
        "options.constraints.min_fairness",
        min_value=0.0,
        max_value=1.0,
    )
    req_min_completion = _optional_finite_number(
        c_map.get("min_completion"),
        "options.constraints.min_completion",
        min_value=0.0,
        max_value=1.0,
    )
    max_p95 = _optional_finite_number(
        c_map.get("max_p95"),
        "options.constraints.max_p95",
        min_value=0.0,
    )

    requested_constraints = {
        "max_sla": max_sla,
        "min_fairness": min_fairness,
        "min_completion": req_min_completion,
        "max_p95": max_p95,
    }
    # Dropping expensive jobs can improve every latency statistic. Preserve the
    # requested threshold in the report but never recommend an incomplete run.
    effective_min_completion = DEFAULT_MIN_COMPLETION

    return _ParsedOptions(
        goal=goal,
        weights=weights,
        requested_constraints=requested_constraints,
        min_completion=effective_min_completion,
        max_sla=max_sla,
        min_fairness=min_fairness,
        max_p95=max_p95,
    )


def _parse_jobs(
    raw_jobs: Any,
    index: int,
) -> tuple[tuple[_JobRecord, ...] | None, int]:
    if raw_jobs is None:
        return None, 0
    if isinstance(raw_jobs, (str, bytes)) or not isinstance(raw_jobs, Sequence):
        raise ValueError(f"results[{index}].jobs must be a sequence or None")

    parsed: list[_JobRecord] = []
    unplaced = 0
    for j_idx, item in enumerate(raw_jobs):
        if not isinstance(item, Mapping):
            raise ValueError(f"results[{index}].jobs[{j_idx}] must be a mapping")
        job_id = _require_non_empty_str(
            item.get("id"),
            f"results[{index}].jobs[{j_idx}].id",
        )
        raw_tenant = item.get("tenant")
        tenant: str | None
        if raw_tenant is None:
            tenant = None
        else:
            tenant = _require_non_empty_str(
                raw_tenant,
                f"results[{index}].jobs[{j_idx}].tenant",
            )
        _optional_finite_number(
            item.get("arrival"),
            f"results[{index}].jobs[{j_idx}].arrival",
            min_value=0.0,
        )
        start = _optional_finite_number(
            item.get("start"),
            f"results[{index}].jobs[{j_idx}].start",
            min_value=0.0,
        )
        end = _optional_finite_number(
            item.get("end"),
            f"results[{index}].jobs[{j_idx}].end",
            min_value=0.0,
        )
        wait = _optional_finite_number(
            item.get("wait"),
            f"results[{index}].jobs[{j_idx}].wait",
            min_value=0.0,
        )
        jct = _optional_finite_number(
            item.get("jct"),
            f"results[{index}].jobs[{j_idx}].jct",
            min_value=0.0,
        )
        _optional_finite_number(
            item.get("gpu_count"),
            f"results[{index}].jobs[{j_idx}].gpu_count",
            min_value=0.0,
        )
        nodes = item.get("nodes")
        if nodes is not None and (
            isinstance(nodes, (str, bytes)) or not isinstance(nodes, Sequence)
        ):
            raise ValueError(f"results[{index}].jobs[{j_idx}].nodes must be a sequence")
        has_nodes = nodes is None or len(nodes) > 0
        placed = start is not None and end is not None and has_nodes
        if not placed:
            unplaced += 1
        parsed.append(
            _JobRecord(
                job_id=job_id,
                tenant=tenant,
                wait=wait,
                jct=jct,
                placed=placed,
            )
        )
    return tuple(parsed), unplaced


def _parse_tenants(
    raw_tenants: Any,
    index: int,
) -> tuple[_TenantRecord, ...] | None:
    if raw_tenants is None:
        return None
    if isinstance(raw_tenants, (str, bytes)) or not isinstance(raw_tenants, Sequence):
        raise ValueError(f"results[{index}].tenants must be a sequence or None")

    parsed: list[_TenantRecord] = []
    for t_idx, item in enumerate(raw_tenants):
        if not isinstance(item, Mapping):
            raise ValueError(f"results[{index}].tenants[{t_idx}] must be a mapping")
        tenant_id = _require_non_empty_str(
            item.get("id"),
            f"results[{index}].tenants[{t_idx}].id",
        )
        submitted = _optional_finite_number(
            item.get("submitted"),
            f"results[{index}].tenants[{t_idx}].submitted",
            min_value=0.0,
        )
        completed = _optional_finite_number(
            item.get("completed"),
            f"results[{index}].tenants[{t_idx}].completed",
            min_value=0.0,
        )
        if submitted is not None and completed is not None and completed > submitted + EPS:
            raise ValueError(f"results[{index}].tenants[{t_idx}].completed exceeds submitted")
        mean_wait = _optional_finite_number(
            item.get("mean_wait"),
            f"results[{index}].tenants[{t_idx}].mean_wait",
            min_value=0.0,
        )
        parsed.append(
            _TenantRecord(
                tenant_id=tenant_id,
                submitted=submitted,
                completed=completed,
                mean_wait=mean_wait,
            )
        )
    return tuple(parsed)


def _parse_record(raw: Any, index: int) -> _ParsedRecord:
    if not isinstance(raw, Mapping):
        raise ValueError(f"results[{index}] must be a mapping")

    policy = _require_non_empty_str(
        raw.get("policy"),
        f"results[{index}].policy",
    )
    seed = _parse_seed(raw.get("seed"), index)
    scenario_digest = _require_non_empty_str(
        raw.get("scenario_digest"),
        f"results[{index}].scenario_digest",
    )

    raw_fidelity = raw.get("mapping_fidelity")
    if raw_fidelity is None:
        mapping_fidelity: str | None = None
    else:
        if not isinstance(raw_fidelity, str) or raw_fidelity not in VALID_MAPPING_FIDELITIES:
            raise ValueError(
                f"results[{index}].mapping_fidelity must be one of "
                f"{', '.join(VALID_MAPPING_FIDELITIES)}"
            )
        mapping_fidelity = raw_fidelity

    raw_metrics = raw.get("metrics")
    if not isinstance(raw_metrics, Mapping):
        raise ValueError(f"results[{index}].metrics must be a mapping")

    metrics: dict[str, float | None] = {}
    for key in _RATIO_METRICS:
        metrics[key] = _optional_finite_number(
            raw_metrics.get(key),
            f"results[{index}].metrics.{key}",
            min_value=0.0,
            max_value=1.0,
        )
    for key in _NON_NEGATIVE_METRICS:
        metrics[key] = _optional_finite_number(
            raw_metrics.get(key),
            f"results[{index}].metrics.{key}",
            min_value=0.0,
        )

    # Validate any extra numeric metric values are also finite.
    known_metric_keys = _RATIO_METRICS | _NON_NEGATIVE_METRICS
    for key, val in raw_metrics.items():
        if key in known_metric_keys or val is None:
            continue
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            if not math.isfinite(float(val)):
                raise ValueError(f"results[{index}].metrics.{key} must be finite, got {val!r}")

    submitted = metrics["submitted"]
    completed = metrics["completed"]
    if submitted is not None and completed is not None and completed > submitted + EPS:
        raise ValueError(
            f"results[{index}].metrics.completed ({completed}) exceeds submitted ({submitted})"
        )

    if submitted is not None and completed is not None and submitted > 0.0:
        metrics["completion_rate"] = completed / submitted
    else:
        metrics["completion_rate"] = None

    jobs, unplaced = _parse_jobs(raw.get("jobs"), index)
    if jobs is not None:
        if submitted is not None and len(jobs) != submitted:
            raise ValueError(f"results[{index}].jobs count differs from submitted")
        if len({job.job_id for job in jobs}) != len(jobs):
            raise ValueError(f"results[{index}].jobs contains duplicate IDs")
    tenants = _parse_tenants(raw.get("tenants"), index)

    return _ParsedRecord(
        index=index,
        policy=policy,
        seed=seed,
        scenario_digest=scenario_digest,
        mapping_fidelity=mapping_fidelity,
        metrics=metrics,
        jobs=jobs,
        tenants=tenants,
        unplaced_job_count=unplaced,
    )


def _extract_record_tenant_ids(record: _ParsedRecord) -> set[str]:
    if record.tenants:
        return {t.tenant_id for t in record.tenants}
    if record.jobs:
        return {j.tenant for j in record.jobs if j.tenant is not None}
    return set()


def _detect_tenant_boundary(records: Sequence[_ParsedRecord]) -> dict[str, Any]:
    per_scenario_tenants: dict[str, set[str]] = defaultdict(set)
    for rec in records:
        t_ids = _extract_record_tenant_ids(rec)
        if t_ids:
            per_scenario_tenants[rec.scenario_digest].update(t_ids)

    if not per_scenario_tenants:
        return {
            "single_tenant": False,
            "tenant_count": None,
            "fairness_discriminative": True,
            "fairness_boundary_note": (
                "Tenant metadata not provided; assuming multi-tenant scope so "
                "fairness scoring and severe fairness-drop guardrails remain active."
            ),
        }

    max_tenants = max(len(ids) for ids in per_scenario_tenants.values())
    all_tenants = set().union(*per_scenario_tenants.values())
    single_tenant = max_tenants <= 1
    if single_tenant:
        note = (
            "Single-tenant workload detected (tenant_count=1); Jain fairness "
            "has no discriminative power across policies. Fairness metric score "
            "is neutralized (0.0) and default multi-tenant fairness guardrails "
            "are bypassed unless constraints.min_fairness is explicitly set."
        )
    else:
        note = (
            f"Multi-tenant workload detected ({len(all_tenants)} tenant(s)); "
            "Jain fairness is active in scoring, Pareto dominance, and "
            "severe-degradation guardrails."
        )

    return {
        "single_tenant": single_tenant,
        "tenant_count": len(all_tenants),
        "fairness_discriminative": not single_tenant,
        "fairness_boundary_note": note,
    }


def _mean_or_none(values: Sequence[float | None]) -> float | None:
    if not values or any(v is None for v in values):
        return None
    present = [v for v in values if v is not None]
    return sum(present) / len(present)


def _mean_present(values: Sequence[float | None]) -> float | None:
    present = [v for v in values if v is not None]
    if not present:
        return None
    return sum(present) / len(present)


def _build_tenants_from_record(
    record: _ParsedRecord,
) -> dict[str, _TenantRecord] | None:
    if record.tenants is not None:
        return {t.tenant_id: t for t in record.tenants}
    if record.jobs is None:
        return None

    grouped: dict[str, list[_JobRecord]] = defaultdict(list)
    for job in record.jobs:
        if job.tenant is not None:
            grouped[job.tenant].append(job)
    if not grouped:
        return None

    derived: dict[str, _TenantRecord] = {}
    for tenant_id, jobs in grouped.items():
        submitted = float(len(jobs))
        completed = float(sum(1 for j in jobs if j.placed))
        waits = [j.wait for j in jobs if j.wait is not None]
        mean_wait = (sum(waits) / len(waits)) if waits else None
        derived[tenant_id] = _TenantRecord(
            tenant_id=tenant_id,
            submitted=submitted,
            completed=completed,
            mean_wait=mean_wait,
        )
    return derived


def _aggregate_scenario_group(
    scenario_digest: str,
    group_records: Sequence[_ParsedRecord],
) -> _ScenarioSample:
    ordered = sorted(
        group_records,
        key=lambda r: (str(r.seed), r.index),
    )
    all_metric_keys = (
        tuple(WEIGHT_KEYS) + ("submitted", "completed", "completion_rate") + _AUX_METRICS
    )
    merged_metrics: dict[str, float | None] = {}
    for key in all_metric_keys:
        vals = [r.metrics.get(key) for r in ordered]
        merged_metrics[key] = _mean_or_none(vals)

    # Deduplicate jobs across identical-scenario records by equal-weight mean.
    jobs_maps: list[dict[str, _JobRecord]] = [
        {j.job_id: j for j in r.jobs} for r in ordered if r.jobs is not None
    ]
    merged_jobs: dict[str, _JobRecord] | None
    if jobs_maps:
        merged_jobs = {}
        job_ids = sorted({jid for m in jobs_maps for jid in m})
        for jid in job_ids:
            entries = [m[jid] for m in jobs_maps if jid in m]
            merged_jobs[jid] = _JobRecord(
                job_id=jid,
                tenant=entries[0].tenant,
                wait=_mean_present([e.wait for e in entries]),
                jct=_mean_present([e.jct for e in entries]),
                placed=all(e.placed for e in entries),
            )
    else:
        merged_jobs = None

    # Deduplicate tenants across identical-scenario records by equal-weight mean.
    tenant_maps = [tm for r in ordered if (tm := _build_tenants_from_record(r)) is not None]
    merged_tenants: dict[str, _TenantRecord] | None
    if tenant_maps:
        merged_tenants = {}
        tenant_ids = sorted({tid for m in tenant_maps for tid in m})
        for tid in tenant_ids:
            entries = [m[tid] for m in tenant_maps if tid in m]
            merged_tenants[tid] = _TenantRecord(
                tenant_id=tid,
                submitted=_mean_present([e.submitted for e in entries]),
                completed=_mean_present([e.completed for e in entries]),
                mean_wait=_mean_present([e.mean_wait for e in entries]),
            )
    else:
        merged_tenants = None

    unique_seeds: list[int | str] = []
    seen_seeds: set[tuple[type, int | str]] = set()
    for rec in ordered:
        marker = (type(rec.seed), rec.seed)
        if marker not in seen_seeds:
            seen_seeds.add(marker)
            unique_seeds.append(rec.seed)

    return _ScenarioSample(
        scenario_digest=scenario_digest,
        seeds=tuple(unique_seeds),
        record_count=len(ordered),
        metrics=merged_metrics,
        jobs=merged_jobs,
        tenants=merged_tenants,
        unplaced_job_count=max(r.unplaced_job_count for r in ordered),
    )


def _check_seed_constraints(
    record: _ParsedRecord,
    baseline_scenario: _ScenarioSample | None,
    parsed_options: _ParsedOptions,
    *,
    single_tenant: bool,
    is_baseline: bool,
) -> list[str]:
    reasons: list[str] = []
    tag = f"seed={record.seed},scenario={record.scenario_digest[:12]}"
    metrics = record.metrics

    submitted = metrics["submitted"]
    completed = metrics["completed"]

    if submitted is None or completed is None:
        reasons.append(f"missing_mandatory_metric:submitted_or_completed ({tag})")
    elif submitted <= 0.0:
        reasons.append(f"zero_submitted_tasks ({tag})")
    elif completed != submitted:
        reasons.append(f"incomplete_placement:completed={completed:g}/{submitted:g} ({tag})")
    elif record.unplaced_job_count:
        reasons.append(f"incomplete_placement:unplaced_jobs={record.unplaced_job_count} ({tag})")

    # Mandatory core scoring metrics (cannot be rescued by weighting).
    for key in ("throughput", "p95_wait", "utilization"):
        if metrics[key] is None:
            reasons.append(f"missing_mandatory_metric:{key} ({tag})")

    fairness = metrics["jain_fairness"]
    if not single_tenant and fairness is None:
        reasons.append(f"missing_mandatory_metric:jain_fairness ({tag})")

    # Explicit max_p95 constraint.
    if parsed_options.max_p95 is not None:
        p95 = metrics["p95_wait"]
        if p95 is None:
            reasons.append(f"missing_metric_for_max_p95 ({tag})")
        elif p95 > parsed_options.max_p95 + EPS:
            reasons.append(
                f"constraint_max_p95:p95_wait={p95:.6g} > {parsed_options.max_p95:.6g} ({tag})"
            )

    # SLA constraint & default severe-violation protection.
    sla = metrics["sla_violation_rate"]
    if parsed_options.max_sla is not None:
        if sla is None:
            reasons.append(
                f"missing_sla_for_explicit_max_sla:max_sla={parsed_options.max_sla:.6g} ({tag})"
            )
        elif sla > parsed_options.max_sla + EPS:
            reasons.append(
                f"constraint_max_sla:sla_violation_rate={sla:.6g} > "
                f"{parsed_options.max_sla:.6g} ({tag})"
            )
    elif sla is not None:
        if sla > DEFAULT_SEVERE_SLA_VIOLATION + EPS:
            reasons.append(
                f"default_severe_sla_violation:sla_violation_rate={sla:.6g} > "
                f"{DEFAULT_SEVERE_SLA_VIOLATION:.2f} ({tag})"
            )
        if not is_baseline and baseline_scenario is not None:
            base_sla = baseline_scenario.metrics["sla_violation_rate"]
            if base_sla is not None and sla - base_sla > DEFAULT_MAX_SLA_REGRESSION + EPS:
                reasons.append(
                    f"default_severe_sla_regression:delta=+{sla - base_sla:.6g}"
                    f" > {DEFAULT_MAX_SLA_REGRESSION:.2f} ({tag})"
                )

    # Fairness constraint & default severe-degradation protection.
    if parsed_options.min_fairness is not None:
        if fairness is None:
            reasons.append(
                f"missing_fairness_for_explicit_min_fairness:"
                f"min_fairness={parsed_options.min_fairness:.6g} ({tag})"
            )
        elif fairness < parsed_options.min_fairness - EPS:
            reasons.append(
                f"constraint_min_fairness:jain_fairness={fairness:.6g} < "
                f"{parsed_options.min_fairness:.6g} ({tag})"
            )
    elif not single_tenant and fairness is not None:
        if fairness < DEFAULT_MIN_FAIRNESS - EPS:
            reasons.append(
                f"default_severe_fairness_floor:jain_fairness={fairness:.6g} < "
                f"{DEFAULT_MIN_FAIRNESS:.2f} ({tag})"
            )
        if not is_baseline and baseline_scenario is not None:
            base_fair = baseline_scenario.metrics["jain_fairness"]
            if base_fair is not None and base_fair - fairness > DEFAULT_MAX_FAIRNESS_DROP + EPS:
                reasons.append(
                    f"default_severe_fairness_drop:"
                    f"drop={base_fair - fairness:.6g} > "
                    f"{DEFAULT_MAX_FAIRNESS_DROP:.2f} ({tag})"
                )

    return reasons


def _score_metric(
    metric_name: str,
    candidate_val: float | None,
    baseline_val: float | None,
    *,
    fairness_discriminative: bool,
) -> float | None:
    if metric_name == "jain_fairness" and not fairness_discriminative:
        return 0.0
    if candidate_val is None or baseline_val is None:
        return None
    if metric_name == "throughput":
        denom = candidate_val + baseline_val
        if denom <= EPS:
            return 0.0
        return (candidate_val - baseline_val) / denom
    if metric_name == "p95_wait":
        denom = candidate_val + baseline_val
        if denom <= EPS:
            return 0.0
        return (baseline_val - candidate_val) / denom
    if metric_name in ("jain_fairness", "utilization"):
        return candidate_val - baseline_val
    raise ValueError(f"Unsupported scoring metric: {metric_name}")


def _compute_weighted_score(
    metric_scores: Mapping[str, float | None],
    weights: Mapping[str, float],
) -> tuple[float | None, dict[str, float | None]]:
    contributions: dict[str, float | None] = {}
    total = 0.0
    missing_weighted = False

    for key in WEIGHT_KEYS:
        weight = weights[key]
        m_score = metric_scores[key]
        if m_score is None:
            contributions[key] = None
            if weight > 0.0:
                missing_weighted = True
        else:
            contrib = weight * m_score
            contributions[key] = contrib
            total += contrib

    if missing_weighted:
        return None, contributions
    return total, contributions


def _compute_uncertainty_series(values: Sequence[float | None]) -> dict[str, Any]:
    present = [v for v in values if v is not None]
    count = len(present)
    if count == 0:
        return {
            "sample_count": 0,
            "mean": None,
            "std": None,
            "stderr": None,
            "ci95_half_width": None,
            "min": None,
            "max": None,
            "level": "unavailable",
        }
    mean_val = sum(present) / count
    min_val = min(present)
    max_val = max(present)
    if count == 1:
        return {
            "sample_count": 1,
            "mean": mean_val,
            "std": None,
            "stderr": None,
            "ci95_half_width": None,
            "min": min_val,
            "max": max_val,
            "level": "insufficient_samples",
        }

    variance = sum((v - mean_val) ** 2 for v in present) / (count - 1)
    std_val = math.sqrt(max(0.0, variance))
    stderr = std_val / math.sqrt(count)
    t_crit = _T_CRITICAL_95.get(count - 1, 1.96)
    ci95 = t_crit * stderr
    # Opposite effects can average to zero while varying substantially by scenario.
    cv = std_val / abs(mean_val) if abs(mean_val) > EPS else (math.inf if std_val > EPS else 0.0)
    if cv <= 0.05:
        level = "low"
    elif cv <= 0.15:
        level = "moderate"
    else:
        level = "high"

    return {
        "sample_count": count,
        "mean": mean_val,
        "std": std_val,
        "stderr": stderr,
        "ci95_half_width": ci95,
        "min": min_val,
        "max": max_val,
        "level": level,
    }


def _compute_stability(
    scenario_scores: Sequence[float],
    *,
    is_baseline: bool,
) -> dict[str, Any]:
    count = len(scenario_scores)
    if is_baseline:
        return {
            "paired_scenarios": count,
            "win_scenarios": 0,
            "tie_scenarios": count,
            "loss_scenarios": 0,
            "win_rate": 0.0,
            "best_scenario_score": 0.0 if count else None,
            "worst_scenario_score": 0.0 if count else None,
            "score_std": 0.0 if count >= 2 else None,
            "assessment": ("baseline_reference" if count >= 2 else "baseline_single_scenario"),
        }

    if count == 0:
        return {
            "paired_scenarios": 0,
            "win_scenarios": 0,
            "tie_scenarios": 0,
            "loss_scenarios": 0,
            "win_rate": None,
            "best_scenario_score": None,
            "worst_scenario_score": None,
            "score_std": None,
            "assessment": "unpaired_or_incomplete",
        }

    wins = sum(1 for s in scenario_scores if s > EPS)
    losses = sum(1 for s in scenario_scores if s < -EPS)
    ties = count - wins - losses
    win_rate = wins / count
    best_score = max(scenario_scores)
    worst_score = min(scenario_scores)

    if count == 1:
        score_std = None
        assessment = "single_scenario_unverified"
    else:
        mean_s = sum(scenario_scores) / count
        var_s = sum((s - mean_s) ** 2 for s in scenario_scores) / (count - 1)
        score_std = math.sqrt(max(0.0, var_s))
        if losses == 0 and wins > 0:
            assessment = "consistent_improvement"
        elif wins == 0 and losses > 0:
            assessment = "consistent_regression"
        elif wins == 0 and losses == 0:
            assessment = "identical_to_baseline"
        else:
            assessment = "mixed_tradeoff"

    return {
        "paired_scenarios": count,
        "win_scenarios": wins,
        "tie_scenarios": ties,
        "loss_scenarios": losses,
        "win_rate": win_rate,
        "best_scenario_score": best_score,
        "worst_scenario_score": worst_score,
        "score_std": score_std,
        "assessment": assessment,
    }


def _compute_vs_baseline(
    cand_metrics: Mapping[str, float | None],
    base_metrics: Mapping[str, float | None],
    *,
    fairness_discriminative: bool,
) -> dict[str, Any]:
    gains: list[dict[str, Any]] = []
    costs: list[dict[str, Any]] = []
    unchanged: list[str] = []
    deltas: dict[str, dict[str, Any]] = {}

    for metric_name, direction in METRIC_DIRECTIONS.items():
        c_val = cand_metrics.get(metric_name)
        b_val = base_metrics.get(metric_name)

        if metric_name == "jain_fairness" and not fairness_discriminative:
            deltas[metric_name] = {
                "baseline": b_val,
                "candidate": c_val,
                "delta": ((c_val - b_val) if c_val is not None and b_val is not None else None),
                "relative_delta": None,
                "effect": "non_discriminative",
            }
            continue

        if c_val is None or b_val is None:
            deltas[metric_name] = {
                "baseline": b_val,
                "candidate": c_val,
                "delta": None,
                "relative_delta": None,
                "effect": "unavailable",
            }
            continue

        delta = c_val - b_val
        rel_delta = (delta / b_val) if abs(b_val) > EPS else None

        if abs(delta) <= EPS:
            effect = "unchanged"
            unchanged.append(metric_name)
        else:
            improved = delta > 0.0 if direction == "higher_is_better" else delta < 0.0
            effect = "improved" if improved else "regressed"
            item = {
                "metric": metric_name,
                "baseline": b_val,
                "candidate": c_val,
                "delta": delta,
                "relative_delta": rel_delta,
            }
            if improved:
                gains.append(item)
            else:
                costs.append(item)

        deltas[metric_name] = {
            "baseline": b_val,
            "candidate": c_val,
            "delta": delta,
            "relative_delta": rel_delta,
            "effect": effect,
        }

    return {
        "gains": gains,
        "costs": costs,
        "unchanged": unchanged,
        "deltas": deltas,
    }


def _compute_task_impact(
    cand_scenarios: Mapping[str, _ScenarioSample],
    base_scenarios: Mapping[str, _ScenarioSample],
    cand_metrics: Mapping[str, float | None],
    base_metrics: Mapping[str, float | None],
) -> dict[str, Any]:
    submitted = cand_metrics.get("submitted")
    completed = cand_metrics.get("completed")
    incomplete = (
        (submitted - completed) if submitted is not None and completed is not None else None
    )
    base_completed = base_metrics.get("completed")
    base_submitted = base_metrics.get("submitted")
    base_incomplete = (
        (base_submitted - base_completed)
        if base_submitted is not None and base_completed is not None
        else None
    )

    compared_jobs = 0
    wait_improved = 0
    wait_regressed = 0
    wait_unchanged = 0
    jct_improved = 0
    jct_regressed = 0
    max_wait_increase: float | None = None
    max_wait_decrease: float | None = None
    unplaced_jobs = sum(s.unplaced_job_count for s in cand_scenarios.values())
    has_job_detail = False

    shared_digests = sorted(set(cand_scenarios) & set(base_scenarios))
    for digest in shared_digests:
        c_jobs = cand_scenarios[digest].jobs
        b_jobs = base_scenarios[digest].jobs
        if not c_jobs or not b_jobs:
            continue
        shared_ids = sorted(set(c_jobs) & set(b_jobs))
        if shared_ids:
            has_job_detail = True
        for jid in shared_ids:
            c_job = c_jobs[jid]
            b_job = b_jobs[jid]
            compared_jobs += 1
            if c_job.wait is not None and b_job.wait is not None:
                diff = c_job.wait - b_job.wait
                if diff < -EPS:
                    wait_improved += 1
                    dec = -diff
                    if max_wait_decrease is None or dec > max_wait_decrease:
                        max_wait_decrease = dec
                elif diff > EPS:
                    wait_regressed += 1
                    if max_wait_increase is None or diff > max_wait_increase:
                        max_wait_increase = diff
                else:
                    wait_unchanged += 1
            if c_job.jct is not None and b_job.jct is not None:
                j_diff = c_job.jct - b_job.jct
                if j_diff < -EPS:
                    jct_improved += 1
                elif j_diff > EPS:
                    jct_regressed += 1

    return {
        "submitted_mean": submitted,
        "completed_mean": completed,
        "incomplete_mean": incomplete,
        "completion_rate": cand_metrics.get("completion_rate"),
        "incomplete_delta_vs_baseline": (
            (incomplete - base_incomplete)
            if incomplete is not None and base_incomplete is not None
            else None
        ),
        "unplaced_jobs_total": unplaced_jobs,
        "job_level_available": has_job_detail,
        "compared_jobs": compared_jobs if has_job_detail else 0,
        "wait_improved_jobs": wait_improved if has_job_detail else None,
        "wait_regressed_jobs": wait_regressed if has_job_detail else None,
        "wait_unchanged_jobs": wait_unchanged if has_job_detail else None,
        "jct_improved_jobs": jct_improved if has_job_detail else None,
        "jct_regressed_jobs": jct_regressed if has_job_detail else None,
        "max_wait_increase": max_wait_increase,
        "max_wait_decrease": max_wait_decrease,
        "note": (
            "Computed from paired scenario jobs and aggregate metrics."
            if has_job_detail
            else "Job-level records unavailable; task impact reflects "
            "aggregate completion and wait metrics only."
        ),
    }


def _aggregate_policy_tenants(
    scenarios: Mapping[str, _ScenarioSample],
) -> dict[str, dict[str, float | None]]:
    buckets: dict[str, list[_TenantRecord]] = defaultdict(list)
    for sample in scenarios.values():
        if sample.tenants is None:
            continue
        for tid, t_rec in sample.tenants.items():
            buckets[tid].append(t_rec)

    aggregated: dict[str, dict[str, float | None]] = {}
    for tid in sorted(buckets):
        recs = buckets[tid]
        sub = _mean_present([r.submitted for r in recs])
        comp = _mean_present([r.completed for r in recs])
        comp_rate = (comp / sub) if sub is not None and comp is not None and sub > 0.0 else None
        aggregated[tid] = {
            "submitted": sub,
            "completed": comp,
            "completion_rate": comp_rate,
            "mean_wait": _mean_present([r.mean_wait for r in recs]),
        }
    return aggregated


def _compute_tenant_impact(
    cand_scenarios: Mapping[str, _ScenarioSample],
    base_scenarios: Mapping[str, _ScenarioSample],
    tenant_boundary: Mapping[str, Any],
) -> dict[str, Any]:
    cand_tenants = _aggregate_policy_tenants(cand_scenarios)
    base_tenants = _aggregate_policy_tenants(base_scenarios)
    all_tids = sorted(set(cand_tenants) | set(base_tenants))

    if not all_tids:
        return {
            "tenant_level_available": False,
            "tenant_count": tenant_boundary["tenant_count"],
            "single_tenant": tenant_boundary["single_tenant"],
            "fairness_discriminative": tenant_boundary["fairness_discriminative"],
            "improved_tenants": [],
            "regressed_tenants": [],
            "unchanged_tenants": [],
            "worst_tenant_wait_increase": None,
            "per_tenant": [],
            "note": (
                "Tenant-level breakdown unavailable in input records; "
                "relying on aggregate jain_fairness only."
            ),
        }

    improved: list[str] = []
    regressed: list[str] = []
    unchanged: list[str] = []
    per_tenant: list[dict[str, Any]] = []
    worst_increase: dict[str, Any] | None = None

    for tid in all_tids:
        c_info = cand_tenants.get(tid, {})
        b_info = base_tenants.get(tid, {})
        c_wait = c_info.get("mean_wait")
        b_wait = b_info.get("mean_wait")
        wait_delta = (c_wait - b_wait) if c_wait is not None and b_wait is not None else None
        if wait_delta is not None:
            if wait_delta < -EPS:
                improved.append(tid)
            elif wait_delta > EPS:
                regressed.append(tid)
                if worst_increase is None or wait_delta > worst_increase["mean_wait_delta"]:
                    worst_increase = {
                        "tenant_id": tid,
                        "mean_wait_delta": wait_delta,
                    }
            else:
                unchanged.append(tid)

        per_tenant.append(
            {
                "id": tid,
                "submitted": c_info.get("submitted"),
                "completed": c_info.get("completed"),
                "completion_rate": c_info.get("completion_rate"),
                "mean_wait": c_wait,
                "baseline_mean_wait": b_wait,
                "mean_wait_delta": wait_delta,
            }
        )

    return {
        "tenant_level_available": True,
        "tenant_count": tenant_boundary["tenant_count"],
        "single_tenant": tenant_boundary["single_tenant"],
        "fairness_discriminative": tenant_boundary["fairness_discriminative"],
        "improved_tenants": improved,
        "regressed_tenants": regressed,
        "unchanged_tenants": unchanged,
        "worst_tenant_wait_increase": worst_increase,
        "per_tenant": per_tenant,
        "note": tenant_boundary["fairness_boundary_note"],
    }


def _dominates(
    a_metrics: Mapping[str, float | None],
    b_metrics: Mapping[str, float | None],
    objectives: Sequence[str],
) -> bool:
    strictly_better = False
    for metric_name in objectives:
        a_val = a_metrics.get(metric_name)
        b_val = b_metrics.get(metric_name)
        if a_val is None or b_val is None:
            return False
        direction = METRIC_DIRECTIONS[metric_name]
        if direction == "higher_is_better":
            if a_val < b_val - EPS:
                return False
            if a_val > b_val + EPS:
                strictly_better = True
        else:
            if a_val > b_val + EPS:
                return False
            if a_val < b_val - EPS:
                strictly_better = True
    return strictly_better


def _compute_pareto(
    ordered_entries: Sequence[Mapping[str, Any]],
    objectives: Sequence[str],
) -> list[str]:
    eligible_entries = [e for e in ordered_entries if e["eligible"]]
    pareto: list[str] = []
    for cand in eligible_entries:
        dominated = any(
            other["policy"] != cand["policy"]
            and _dominates(other["metrics"], cand["metrics"], objectives)
            for other in eligible_entries
        )
        if not dominated:
            pareto.append(cand["policy"])
    return pareto


def _build_qualification(
    *,
    eligible: bool,
    reasons: Sequence[str],
    mapping_fidelity: str | None,
) -> dict[str, Any]:
    exact_mapping = mapping_fidelity == "exact_mini_batch"
    blockers: list[str] = []
    if not eligible:
        blockers.extend(reasons)
    if not exact_mapping:
        blockers.append(
            f"mapping_fidelity_not_exact_mini_batch:actual={mapping_fidelity or 'unspecified'}"
        )
    blockers.append("simulated_only_requires_control_plane_verification")

    return {
        "evidence_kind": EVIDENCE_KIND,
        "runtime_verified": False,
        "simulation_eligible": eligible,
        "exact_mini_mapping": exact_mapping,
        "can_apply_directly": False,
        "apply_blockers": blockers,
        "required_control_plane_checks": list(REQUIRED_CONTROL_PLANE_CHECKS),
        "import_permission_note": (
            "Imported files and simulation outputs never grant control-plane "
            "write or apply permissions."
        ),
    }


def _dedupe_preserve_order(items: Sequence[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for item in items:
        if item not in seen:
            seen.add(item)
            result.append(item)
    return result


def _build_recommendation_summary(
    *,
    recommended: str | None,
    baseline: str,
    ranking: Sequence[Mapping[str, Any]],
    pareto: Sequence[str],
) -> dict[str, Any]:
    by_policy = {entry["policy"]: entry for entry in ranking}
    if recommended is None:
        return {
            "recommended": None,
            "status": "no_eligible_policy",
            "rationale": [
                "No policy satisfied all hard constraints and cross-group consistency checks."
            ],
            "vs_baseline": None,
            "task_impact": None,
            "tenant_impact": None,
            "samples": None,
            "uncertainty": None,
            "stability": None,
            "pareto": {
                "in_pareto": False,
                "pareto_policies": list(pareto),
            },
            "qualification": {
                "evidence_kind": EVIDENCE_KIND,
                "runtime_verified": False,
                "simulation_eligible": False,
                "exact_mini_mapping": False,
                "can_apply_directly": False,
                "apply_blockers": ["no_eligible_policy"],
                "required_control_plane_checks": list(REQUIRED_CONTROL_PLANE_CHECKS),
            },
        }

    chosen = by_policy[recommended]
    base_entry = by_policy[baseline]
    is_keep_baseline = recommended == baseline
    rationale: list[str] = []
    if is_keep_baseline:
        rationale.append(
            f"Retaining baseline '{baseline}': no eligible alternative outscored the baseline."
        )
    else:
        score = chosen["score"]
        score_str = f"{score:+.4f}" if score is not None else "n/a"
        rationale.append(
            f"Recommended '{recommended}' over baseline '{baseline}' (weighted score {score_str})."
        )
        if not base_entry["eligible"]:
            rationale.append(f"Baseline '{baseline}' failed hard eligibility checks.")
    if chosen["samples"]["unique_scenarios"] < 2:
        rationale.append(
            "Only 1 unique scenario was evaluated; cross-scenario uncertainty "
            "and stability are unverified."
        )
    if not chosen["qualification"]["exact_mini_mapping"]:
        rationale.append(
            "Policy uses non-exact mapping fidelity and is research-only "
            "(not eligible for Mini control-plane apply)."
        )
    rationale.append(
        "Evidence level is SIMULATED; manual apply still requires preview, "
        "shadow, snapshot/version checks, and explicit confirmation."
    )

    return {
        "recommended": recommended,
        "status": "keep_baseline" if is_keep_baseline else "recommended",
        "rationale": rationale,
        "vs_baseline": chosen["vs_baseline"],
        "task_impact": chosen["task_impact"],
        "tenant_impact": chosen["tenant_impact"],
        "samples": chosen["samples"],
        "uncertainty": chosen["uncertainty"],
        "stability": chosen["stability"],
        "pareto": {
            "in_pareto": chosen["in_pareto"],
            "pareto_policies": list(pareto),
        },
        "qualification": chosen["qualification"],
    }


def evaluate(
    results: Sequence[Mapping[str, Any]],
    baseline: str,
    options: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Evaluate Lab v2 simulation results and recommend an eligible policy.

    Args:
        results: Non-empty sequence of Lab result/v2 entries.
        baseline: Baseline policy identifier present in ``results``.
        options: Optional mapping supporting ``goal``, ``weights``, and
            ``constraints`` (``max_sla``, ``min_fairness``, ``min_completion``,
            ``max_p95``).

    Returns:
        Structured dictionary containing ranking, Pareto frontier, sample and
        deduplication metadata, uncertainty, stability, task/tenant impact,
        threshold/boundary explanations, and simulation-only qualification.

    Raises:
        ValueError: If inputs, options, or numeric fields are invalid or
            non-finite.
    """
    if isinstance(results, (str, bytes)) or not isinstance(results, Sequence):
        raise ValueError("results must be a non-empty sequence")
    if len(results) == 0:
        raise ValueError("results must be a non-empty sequence")

    baseline_policy = _require_non_empty_str(baseline, "baseline")
    parsed_options = _parse_options(options)
    parsed_records = [_parse_record(item, idx) for idx, item in enumerate(results)]

    records_by_policy: dict[str, list[_ParsedRecord]] = defaultdict(list)
    per_seed: dict[str, dict[int | str, str]] = defaultdict(dict)
    first_trial: dict[tuple[str, str], Mapping[str, Any]] = {}
    inconsistent: set[str] = set()
    workloads: dict[str, dict[str, tuple[Any, ...]] | None] = {}
    for rec in parsed_records:
        if rec.seed in per_seed[rec.policy]:
            raise ValueError("duplicate policy and seed")
        per_seed[rec.policy][rec.seed] = rec.scenario_digest
        # The same digest must describe the same submitted jobs. Placement,
        # elapsed time and elastic execution segments may legitimately differ.
        jobs = results[rec.index].get("jobs")
        signature = (
            None
            if jobs is None
            else {
                job["id"]: (
                    job.get("tenant"),
                    job.get("arrival"),
                    job.get("duration"),
                    job.get("gpu_count"),
                )
                for job in jobs
            }
        )
        if workloads.setdefault(rec.scenario_digest, signature) != signature:
            raise ValueError("submitted jobs differ within a scenario")
        trial = results[rec.index]
        first = first_trial.setdefault((rec.policy, rec.scenario_digest), trial)
        if first is not trial and any(
            first.get(field) != trial.get(field)
            for field in ("metrics", "jobs", "tenants", "trace")
        ):
            inconsistent.add(rec.policy)
        records_by_policy[rec.policy].append(rec)

    if baseline_policy not in records_by_policy:
        raise ValueError(f"baseline policy '{baseline_policy}' not in results")

    tenant_boundary = _detect_tenant_boundary(parsed_records)
    single_tenant = bool(tenant_boundary["single_tenant"])
    fairness_discriminative = bool(tenant_boundary["fairness_discriminative"])

    # Group each policy's records by scenario_digest for deduplication.
    scenarios_by_policy: dict[str, dict[str, _ScenarioSample]] = {}
    fidelities_by_policy: dict[str, set[str | None]] = {}
    for policy, p_records in records_by_policy.items():
        fidelities_by_policy[policy] = {r.mapping_fidelity for r in p_records}
        by_digest: dict[str, list[_ParsedRecord]] = defaultdict(list)
        for rec in p_records:
            by_digest[rec.scenario_digest].append(rec)
        scenarios_by_policy[policy] = {
            digest: _aggregate_scenario_group(digest, grp)
            for digest, grp in sorted(by_digest.items())
        }

    baseline_scenarios = scenarios_by_policy[baseline_policy]
    baseline_digests = set(baseline_scenarios.keys())
    baseline_fidelities = fidelities_by_policy[baseline_policy]
    baseline_fidelity = next(iter(baseline_fidelities)) if len(baseline_fidelities) == 1 else None

    # Aggregate equal-weight metrics across unique scenarios per policy.
    agg_metrics_by_policy: dict[str, dict[str, float | None]] = {}
    all_metric_keys = (
        tuple(WEIGHT_KEYS) + ("submitted", "completed", "completion_rate") + _AUX_METRICS
    )
    for policy, sc_map in scenarios_by_policy.items():
        samples = [sc_map[d] for d in sorted(sc_map)]
        agg: dict[str, float | None] = {}
        for key in all_metric_keys:
            vals = [s.metrics.get(key) for s in samples]
            if key in (
                "throughput",
                "p95_wait",
                "utilization",
                "submitted",
                "completed",
            ):
                agg[key] = _mean_or_none(vals)
            elif key == "jain_fairness" and not single_tenant:
                agg[key] = _mean_or_none(vals)
            else:
                agg[key] = _mean_present(vals)
        agg_metrics_by_policy[policy] = agg

    baseline_agg_metrics = agg_metrics_by_policy[baseline_policy]

    any_sla_present = any(r.metrics["sla_violation_rate"] is not None for r in parsed_records)

    raw_entries: list[dict[str, Any]] = []
    for policy in sorted(records_by_policy):
        p_records = records_by_policy[policy]
        sc_map = scenarios_by_policy[policy]
        p_fidelities = fidelities_by_policy[policy]
        is_baseline = policy == baseline_policy
        reasons: list[str] = []

        # Cross-group consistency checks (cannot be rescued by weighting).
        if policy in inconsistent or baseline_policy in inconsistent:
            reasons.append("inconsistent_repeated_scenario")
        if len(p_fidelities) > 1:
            reasons.append(
                "inconsistent_mapping_fidelity_within_policy:"
                f"{sorted(str(f) for f in p_fidelities)}"
            )
            p_fidelity: str | None = None
        else:
            p_fidelity = next(iter(p_fidelities))

        if not is_baseline:
            if per_seed[policy] != per_seed[baseline_policy]:
                reasons.append("cross_group_seed_mismatch")
            p_digests = set(sc_map.keys())
            if p_digests != baseline_digests:
                missing_d = sorted(baseline_digests - p_digests)
                extra_d = sorted(p_digests - baseline_digests)
                reasons.append(
                    f"cross_group_scenario_mismatch:missing={len(missing_d)},extra={len(extra_d)}"
                )
            if p_fidelity != baseline_fidelity:
                reasons.append(
                    f"cross_group_mapping_fidelity_mismatch:"
                    f"policy={p_fidelity},baseline={baseline_fidelity}"
                )
            for digest in sorted(p_digests & baseline_digests):
                c_sub = sc_map[digest].metrics["submitted"]
                b_sub = baseline_scenarios[digest].metrics["submitted"]
                if c_sub is not None and b_sub is not None and abs(c_sub - b_sub) > EPS:
                    reasons.append(
                        f"cross_group_submitted_mismatch:"
                        f"scenario={digest[:12]},policy={c_sub:g},"
                        f"baseline={b_sub:g}"
                    )

        # Per-seed hard filtering (evaluated on every raw record before dedup).
        for rec in sorted(
            p_records,
            key=lambda r: (r.scenario_digest, str(r.seed), r.index),
        ):
            base_sc = baseline_scenarios.get(rec.scenario_digest)
            reasons.extend(
                _check_seed_constraints(
                    rec,
                    base_sc,
                    parsed_options,
                    single_tenant=single_tenant,
                    is_baseline=is_baseline,
                )
            )

        deduped_reasons = _dedupe_preserve_order(reasons)
        eligible = len(deduped_reasons) == 0

        cand_metrics = agg_metrics_by_policy[policy]
        metric_scores = {
            key: _score_metric(
                key,
                cand_metrics[key],
                baseline_agg_metrics[key],
                fairness_discriminative=fairness_discriminative,
            )
            for key in WEIGHT_KEYS
        }
        score, contributions = _compute_weighted_score(
            metric_scores,
            parsed_options.weights,
        )
        if not fairness_discriminative and not any(
            weight > 0 for key, weight in parsed_options.weights.items() if key != "jain_fairness"
        ):
            score = None
        if score is None:
            eligible = False
            deduped_reasons.append("no_comparable_weighted_metrics")

        # Paired per-scenario scores for stability and score uncertainty.
        shared_digests = sorted(set(sc_map) & baseline_digests)
        paired_scores: list[float] = []
        for digest in shared_digests:
            if is_baseline:
                paired_scores.append(0.0)
                continue
            sc_m_scores = {
                key: _score_metric(
                    key,
                    sc_map[digest].metrics[key],
                    baseline_scenarios[digest].metrics[key],
                    fairness_discriminative=fairness_discriminative,
                )
                for key in WEIGHT_KEYS
            }
            sc_score, _ = _compute_weighted_score(
                sc_m_scores,
                parsed_options.weights,
            )
            if sc_score is not None:
                paired_scores.append(sc_score)

        ordered_samples = [sc_map[d] for d in sorted(sc_map)]
        uncertainty_metrics = {
            key: _compute_uncertainty_series([s.metrics[key] for s in ordered_samples])
            for key in (*WEIGHT_KEYS, "completion_rate", "sla_violation_rate")
        }
        uncertainty_score = _compute_uncertainty_series(paired_scores)

        unique_seeds: list[int | str] = []
        seen_seed_keys: set[tuple[type, int | str]] = set()
        for rec in sorted(
            p_records,
            key=lambda r: (type(r.seed).__name__, str(r.seed), r.scenario_digest),
        ):
            marker = (type(rec.seed), rec.seed)
            if marker not in seen_seed_keys:
                seen_seed_keys.add(marker)
                unique_seeds.append(rec.seed)

        raw_count = len(p_records)
        unique_count = len(sc_map)
        dup_count = raw_count - unique_count

        raw_entries.append(
            {
                "policy": policy,
                "is_baseline": is_baseline,
                "score": score,
                "eligible": eligible,
                "reasons": deduped_reasons,
                "mapping_fidelity": p_fidelity,
                "metrics": cand_metrics,
                "metric_scores": metric_scores,
                "metric_contributions": contributions,
                "vs_baseline": _compute_vs_baseline(
                    cand_metrics,
                    baseline_agg_metrics,
                    fairness_discriminative=fairness_discriminative,
                ),
                "task_impact": _compute_task_impact(
                    sc_map,
                    baseline_scenarios,
                    cand_metrics,
                    baseline_agg_metrics,
                ),
                "tenant_impact": _compute_tenant_impact(
                    sc_map,
                    baseline_scenarios,
                    tenant_boundary,
                ),
                "samples": {
                    "raw_records": raw_count,
                    "unique_scenarios": unique_count,
                    "duplicate_records": dup_count,
                    "deduplication_applied": dup_count > 0,
                    "seeds": unique_seeds,
                    "scenario_digests": sorted(sc_map.keys()),
                },
                "uncertainty": {
                    "score": uncertainty_score,
                    "metrics": uncertainty_metrics,
                },
                "stability": _compute_stability(
                    paired_scores,
                    is_baseline=is_baseline,
                ),
                "qualification": _build_qualification(
                    eligible=eligible,
                    reasons=deduped_reasons,
                    mapping_fidelity=p_fidelity,
                ),
            }
        )

    def _sort_key(entry: Mapping[str, Any]) -> tuple[int, int, float, int, str]:
        score_val = entry["score"]
        # Quantize slightly at 1e-12 so baseline wins exact floating ties.
        neg_score = -round(score_val, 12) if score_val is not None else float("inf")
        return (
            0 if entry["eligible"] else 1,
            0 if score_val is not None else 1,
            neg_score,
            0 if entry["is_baseline"] else 1,
            entry["policy"],
        )

    ranked_entries = sorted(raw_entries, key=_sort_key)

    pareto_objectives = [
        key for key in WEIGHT_KEYS if key != "jain_fairness" or fairness_discriminative
    ]
    pareto_policies = _compute_pareto(ranked_entries, pareto_objectives)
    pareto_set = set(pareto_policies)

    for idx, entry in enumerate(ranked_entries, start=1):
        entry["rank"] = idx
        entry["in_pareto"] = entry["policy"] in pareto_set

    eligible_ranked = [e for e in ranked_entries if e["eligible"]]
    recommended: str | None = eligible_ranked[0]["policy"] if eligible_ranked else None

    if any_sla_present:
        if parsed_options.max_sla is not None:
            sla_note = (
                "SLA violation rate is present; explicit constraints.max_sla "
                f"({parsed_options.max_sla:.2f}) enforced per seed."
            )
        else:
            sla_note = (
                "SLA violation rate is present; default severe-violation "
                f"guardrails enforced per seed (<= {DEFAULT_SEVERE_SLA_VIOLATION:.2f} "
                f"absolute and <= +{DEFAULT_MAX_SLA_REGRESSION:.2f} vs baseline)."
            )
    else:
        if parsed_options.max_sla is not None:
            sla_note = (
                "No SLA data present in results; explicit constraints.max_sla "
                "causes per-seed rejection."
            )
        else:
            sla_note = (
                "No SLA data present in results; SLA constraints are not "
                "enforced because constraints.max_sla was not explicitly set."
            )

    base_raw_count = len(records_by_policy[baseline_policy])
    base_unique_count = len(baseline_scenarios)
    any_dedup = any(e["samples"]["deduplication_applied"] for e in ranked_entries)

    effective_constraints = {
        "min_completion": parsed_options.min_completion,
        "max_sla": (
            parsed_options.max_sla
            if parsed_options.max_sla is not None
            else (DEFAULT_SEVERE_SLA_VIOLATION if any_sla_present else None)
        ),
        "max_sla_regression_vs_baseline": (
            None
            if parsed_options.max_sla is not None or not any_sla_present
            else DEFAULT_MAX_SLA_REGRESSION
        ),
        "min_fairness": (
            parsed_options.min_fairness
            if parsed_options.min_fairness is not None
            else (None if single_tenant else DEFAULT_MIN_FAIRNESS)
        ),
        "max_fairness_drop_vs_baseline": (
            None
            if parsed_options.min_fairness is not None or single_tenant
            else DEFAULT_MAX_FAIRNESS_DROP
        ),
        "max_p95": parsed_options.max_p95,
    }

    defaults_explanation = {
        "min_completion": (
            "A recommendation requires every submitted job to complete in each trial. "
            "A lower requested threshold does not waive this safety condition."
        ),
        "sla_guardrail": (
            "When SLA metrics are absent, policies are rejected only if "
            "constraints.max_sla is explicitly supplied. When SLA metrics are "
            "present and max_sla is omitted, default guardrails reject severe "
            f"violations (> {DEFAULT_SEVERE_SLA_VIOLATION:.2f}) or severe "
            f"regressions (> +{DEFAULT_MAX_SLA_REGRESSION:.2f} vs baseline)."
        ),
        "fairness_guardrail": (
            "In multi-tenant workloads without explicit min_fairness, severe "
            f"fairness collapse (< {DEFAULT_MIN_FAIRNESS:.2f}) or steep drop "
            f"(> {DEFAULT_MAX_FAIRNESS_DROP:.2f} below baseline) is hard-"
            "rejected per seed so high throughput/utilization weights cannot "
            "override severe starvation."
        ),
        "single_tenant_boundary": tenant_boundary["fairness_boundary_note"],
    }

    recommendation_summary = _build_recommendation_summary(
        recommended=recommended,
        baseline=baseline_policy,
        ranking=ranked_entries,
        pareto=pareto_policies,
    )

    return {
        "evidence_kind": EVIDENCE_KIND,
        "runtime_verified": False,
        "simulation_notice": (
            "Simulation timeline evaluation only; never treat simulated "
            "recommendations as live runtime verification or apply authority."
        ),
        "baseline": baseline_policy,
        "recommended": recommended,
        "pareto": pareto_policies,
        "pareto_objectives": pareto_objectives,
        "goal": parsed_options.goal,
        "weights": dict(parsed_options.weights),
        "metric_semantics": METRIC_SEMANTICS,
        "constraints": {
            "requested": parsed_options.requested_constraints,
            "effective": effective_constraints,
            "defaults_explanation": defaults_explanation,
        },
        "samples": {
            "total_raw_records": len(parsed_records),
            "baseline_raw_records": base_raw_count,
            "baseline_unique_scenarios": base_unique_count,
            "baseline_duplicate_records": base_raw_count - base_unique_count,
            "deduplication_applied": any_dedup,
            "scenario_digests": sorted(baseline_digests),
        },
        "boundaries": {
            "single_tenant": single_tenant,
            "tenant_count": tenant_boundary["tenant_count"],
            "fairness_discriminative": fairness_discriminative,
            "fairness_boundary_note": tenant_boundary["fairness_boundary_note"],
            "sla_available": any_sla_present,
            "sla_boundary_note": sla_note,
            "mapping_fidelity": baseline_fidelity,
            "apply_requires_control_plane_verification": True,
            "required_control_plane_checks": list(REQUIRED_CONTROL_PLANE_CHECKS),
        },
        "recommendation_summary": recommendation_summary,
        "ranking": ranked_entries,
    }
