"""Portable, regenerated Markdown report for a completed experiment."""

import json
from html import escape

from observatory.orbit_process import Row


def _text(value: object) -> str:
    return escape(str(value)).replace("|", "&#124;").replace("\n", " ").replace(chr(96), "&#96;")


def _number(value: float | None) -> str:
    return "—" if value is None else f"{value:.4g}"


def report(row: Row, snapshot: Row | None) -> str:
    result, rating = row["result"], row["rating"]
    manifest = result["manifest"]
    lines = [
        "# ORBIT 调度对照实验",
        "",
        f"实验 `{row['id']}` 创建于 {row['created_at']}，使用 Lab {manifest['engine_version']}。",
        f"源为 {manifest['source']}，输入摘要 `{manifest['input_digest']}`。",
        f"种子 {manifest['seeds']}，独立场景 {manifest['unique_scenarios']} 份。相同输入重复不扩大样本量。",
        "",
        "## SIMULATED · 同场景比较",
        "",
        "时间单位为秒，吞吐量为作业数每秒，利用率与违约率为 0–1。缺失指标以 — 表示。",
        "",
        "|策略|种子|完成/提交|利用率|平均等待|P50|P95|P99|平均 JCT|总跨度|吞吐|Jain|违约率|碎片|显存浪费|抢占|恢复代价|",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for r in result["results"]:
        m = r["metrics"]
        fields = (
            "utilization",
            "mean_wait",
            "p50_wait",
            "p95_wait",
            "p99_wait",
            "mean_jct",
            "makespan",
            "throughput",
            "jain_fairness",
            "sla_violation_rate",
            "fragmentation",
            "memory_waste",
            "preemptions",
            "recovery_cost",
        )
        cells = "|".join(_number(m[key]) for key in fields)
        lines.append(f"|{r['policy']}|{r['seed']}|{m['completed']}/{m['submitted']}|{cells}|")
    lines.extend(
        [
            "",
            "## 候选与限制",
            "",
            f"基线 {rating['baseline']}，目标 {rating['goal']}，推荐 {rating['recommended'] or '无可行候选'}。",
            "Pareto 前沿为 " + (", ".join(rating["pareto"]) or "空集") + "。",
            "仅对本次输入成立。排名不能代替权限检查、影子对比与人工确认。",
            "",
        ]
    )
    for item in rating["ranking"]:
        reasons = " / ".join(_text(r) for r in item["reasons"]) or "满足约束"
        lines.append(f"- {item['policy']} 得分 {_number(item['score'])}，{reasons}。")
    for limit in result["limitations"]:
        lines.append("- " + _text(limit))
    if manifest["source"] == "trace":
        lines.extend(
            [
                "",
                "作业来自 [Alibaba PAI v2020](https://github.com/alibaba/clusterdata/tree/"
                "3858992ca41bf92082e6d6522ddf0bebd14e838b/cluster-trace-gpu-v2020)，"
                "Weng 等，NSDI 2022，CC BY 4.0。沿用 Mini 的筛选和整卡投影，到达时间归零。",
            ]
        )
    if snapshot:
        lines.extend(
            [
                "",
                "## 输入质量与关联",
                "",
                f"快照 `{snapshot['id']}`，{snapshot['source']}，摘要 `{snapshot['digest']}`。",
            ]
        )
        for group, messages in snapshot["quality"].items():
            for message in messages:
                lines.append(f"- {group} · {_text(message)}")
        if snapshot.get("history_digest"):
            lines.append(f"历史输入摘要 `{snapshot['history_digest']}`。")
        for e in snapshot.get("events", [])[:20]:
            lines.append("- " + _text(e))
    lines.extend(["", "## 控制面证据", ""])
    if not row["actions"]:
        lines.append("本次实验尚未记录控制面操作。")
    for action in row["actions"]:
        kind, data = action["kind"], action["data"]
        prefix = f"- {action['created_at']} · {kind}"
        if kind == "replay":
            m = data["metrics"]
            lines.append(
                f"{prefix} · FAKE_RUNTIME · {data['policy']} v{data['version']}，"
                f"完成 {data['completed']}/{data['submitted']}，平均等待 {m['mean_wait']:.3f} s，"
                f"P95 {m['p95_wait']:.3f} s，负载 `{data['workload_digest']}`。"
            )
            for note in (data.get("comparison") or {}).get("notes", []):
                lines.append("  - " + _text(note))
        elif kind == "fault":
            if any(data[phase].get("clock_retries") for phase in ("impaired", "recovered")):
                lines.append(f"{prefix} · 故障快照 `{data['id']}`，时钟回拨，本次不比较耗时。")
                continue
            lines.append(
                f"{prefix} · FAKE_RUNTIME · 故障快照 `{data['id']}`，"
                f"离线期间和恢复后平均等待分别为 {data['impaired']['metrics']['mean_wait']:.3f} s "
                f"和 {data['recovered']['metrics']['mean_wait']:.3f} s。"
            )
        elif kind == "shadow":
            differences = sum(
                d["current_worker"] != d["candidate_worker"] for d in data["decisions"]
            )
            lines.append(
                f"{prefix} · SHADOW · {differences}/{len(data['decisions'])} 个候选落点改变。"
            )
        else:
            lines.append(
                f"{prefix} · v{data['version']} · {data.get('policy', data.get('candidate'))}"
            )
    lines.extend(
        [
            "",
            "## 复现实验参数",
            "",
            "```json",
            json.dumps(row["request"], indent=2, ensure_ascii=False).replace(chr(96), "\\u0060"),
            "```",
            "",
            "真实 GPU 和 NPU 尚未验收。",
        ]
    )
    return "\n".join(lines) + "\n"
