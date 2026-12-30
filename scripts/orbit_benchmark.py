"""Run seven ORBIT workloads serially. Each uses a fresh, disposable local workbench.

Run with Observatory's Python and --mini ROOT --lab ROOT --output NEW_REPORT.json.
--case NAME selects one workload. No HTTP listener, API key or existing state is used.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import hashlib
import json
import os
import platform
import signal
import subprocess
import sys
import tempfile
import time
import tomllib
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from observatory.orbit_process import Demo, Row, child_env, digest, python

CASES = (
    "classroom",
    "heterogeneous",
    "large-offline",
    "multi-tenant",
    "fragmentation",
    "fault-recovery",
    "policy-aba",
)
PLANS = {
    # Nodes, cards per node, jobs, tenants, profile, seeds.
    "heterogeneous": (18, 8, 384, 6, "mixed", [42, 73]),
    "large-offline": (64, 8, 4096, 12, "mixed", [42]),
    "multi-tenant": (6, 4, 256, 8, "mixed", [42, 73]),
    "fragmentation": (9, 8, 320, 4, "fragmentation", [42, 73]),
}
SCENARIOS = {
    "heterogeneous": ("heterogeneous-dual-stack", ["prefer-nvidia", "prefer-ascend", "topology"]),
    "multi-tenant": (
        "multi-tenant-borrow-reclaim",
        ["fairshare-no-borrow", "fairshare-borrow", "fairshare-reclaim"],
    ),
}


class BenchmarkError(RuntimeError):
    """Safe descriptions of benchmark precondition failures."""


def require(condition: object, reason: str) -> None:
    if not condition:
        raise BenchmarkError(reason)


async def request(path: str, body: Row | None = None) -> Row:
    """Drive the installed ASGI routes, including origin and input checks, in-process."""
    from observatory.app import app

    incoming = json.dumps(body).encode() if body is not None else b""
    headers = [
        (b"host", b"localhost"),
        (b"origin", b"http://localhost"),
        (b"x-orbit", b"1"),
        (b"content-type", b"application/json"),
        (b"content-length", str(len(incoming)).encode()),
    ]
    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST" if body is not None else "GET",
        "scheme": "http",
        "path": "/orbit/v1/" + path,
        "query_string": b"",
        "headers": headers,
        "server": ("localhost", 80),
        "client": ("127.0.0.1", 0),
    }
    delivered = False
    status = 0
    data = bytearray()

    async def receive() -> Row:
        nonlocal delivered
        if delivered:
            await asyncio.Event().wait()
        delivered = True
        return {"type": "http.request", "body": incoming, "more_body": False}

    async def send(message: Row) -> None:
        nonlocal status
        if message["type"] == "http.response.start":
            status = message["status"]
        elif message["type"] == "http.response.body":
            data.extend(message.get("body", b""))

    await app(scope, receive, send)
    value = json.loads(data)
    if status != 200:
        code = (value.get("error") or {}).get("code", "unknown")
        raise BenchmarkError(f"HTTP {status} {code}")
    return value


async def experiment(spec: Row, trials: list[Row]) -> Row:
    start = time.perf_counter()
    trial = await request("experiments", {**spec, "timeout_seconds": 480})
    rid = trial["id"]
    while trial["status"] in {"queued", "running"}:
        await asyncio.sleep(0.1)
        trial = await request(f"experiments/{rid}")
    require(trial["status"] == "succeeded", (trial.get("error") or {}).get("code", "trial failed"))
    result = trial["result"]
    manifest = result["manifest"]
    require(result["evidence_kind"] == "SIMULATED", "unexpected result type")
    samples = []
    for item in result["results"]:
        metrics = item["metrics"]
        cards: dict[str, int] = {}
        for segment in item["timeline"]:
            node = segment["node"]
            cards[node] = max(cards.get(node, 0), segment["capacity"])
        samples.append(
            {
                "seed": item["seed"],
                "policy": item["policy"],
                "scenario_digest": item["scenario_digest"],
                "mapping_fidelity": item["mapping_fidelity"],
                "nodes": len(cards),
                "devices": sum(cards.values()),
                "jobs": len(item["jobs"]),
                "events": len(item["trace"]),
                "tenants": item["tenants"],
                "metrics": metrics,
            }
        )
    trials.append(
        {
            "evidence_kind": result["evidence_kind"],
            "elapsed_seconds": time.perf_counter() - start,
            "request": {k: v for k, v in spec.items() if k != "snapshot_id"},
            "input_digest": manifest["input_digest"],
            "snapshot_digest": manifest.get("snapshot_digest"),
            "engine": manifest["engine_version"],
            "result_digest": trial["result_digest"],
            "recommended": trial["rating"]["recommended"],
            "ranking": [
                {key: row[key] for key in ("policy", "score", "eligible", "reasons")}
                for row in trial["rating"]["ranking"]
            ],
            "samples": samples,
        }
    )
    return trial


async def simulate(case: str) -> Row:
    nodes, cards, jobs, tenants, profile, seeds = PLANS[case]
    trials: list[Row] = []
    await experiment(
        {
            "source": "synthetic",
            "policies": ["binpack", "spread"],
            "seeds": seeds,
            "params": {
                "nodes": nodes,
                "gpus_per_node": cards,
                "jobs": jobs,
                "tenants": tenants,
                "profile": profile,
            },
        },
        trials,
    )
    if case in SCENARIOS:
        preset, policies = SCENARIOS[case]
        await experiment(
            {
                "source": "scenario",
                "scenario": preset,
                "policies": policies,
                "seeds": [42],
            },
            trials,
        )
    return {"trials": trials}


def checked_run(run: Row, policy: str, version: int, workers: int = 3) -> Row:
    require(not run.get("clock_retries"), "clock stepped backwards during replay, repeat benchmark")
    require(
        run["evidence_kind"] == "FAKE_RUNTIME"
        and run["version"] == version
        and run["policy"] == policy
        and len(run["workers"]) == workers
        and run["submitted"] == run["completed"] == 12
        and not run["active_reservations"],
        "unexpected Mini runtime or leaked reservation",
    )
    return run


async def run_demo(case: str) -> Row:
    state = await request("status")
    initial = state["policy"]
    require(
        state["mode"] == "demo"
        and state["lab"]
        and state["mini"]
        and initial["version"] == 0
        and initial["policy"] == "spread"
        and not initial["history"]
        and initial["writable"],
        "expected a clean local demo",
    )
    saved = await request("snapshots", {})
    snap = saved["snapshot"]
    require(
        saved["online"]
        and snap["source"] == "FAKE_RUNTIME"
        and len(snap["workers"]) == 3
        and len(snap["tasks"]) == 12
        and all(d["fake"] for w in snap["workers"] for d in w["gpu_devices"])
        and all(t["runtime_type"] == "fake" for t in snap["tasks"]),
        "not a fake batch",
    )
    trials: list[Row] = []
    spec = {"source": "snapshot", "policies": ["mini-spread", "mini-binpack"], "seeds": [42]}
    trial = await experiment(spec | {"snapshot_id": saved["id"]}, trials)
    route = "experiments/" + trial["id"] + "/"
    runs = [checked_run(await request(route + "replay", {}), "spread", 0)]
    report: Row = {"trials": trials, "runs": runs, "initial_policy": snap["policy"]}
    if case == "fault-recovery":
        fault = await request("snapshots/fault", {"experiment_id": trial["id"]})
        offline, online = fault["events"]
        require(
            not fault["online"]
            and offline["event"] == "offline"
            and online["event"] == "online"
            and offline["worker"] == online["worker"],
            "fault was not paired with recovery",
        )
        runs.append(checked_run(fault["impaired"], "spread", 0, workers=2))
        runs.append(checked_run(fault["recovered"], "spread", 0))
        require(
            offline["worker"] not in runs[1]["workers"] and online["worker"] in runs[2]["workers"],
            "worker inventory did not recover",
        )
        report["events"] = fault["events"]
        await experiment(spec | {"snapshot_id": fault["id"]}, trials)
    elif case == "policy-aba":
        proposal = {"policy": "mini-binpack"}
        require(proposal["policy"] in trial["applicable"], "candidate failed eligibility checks")
        preview = await request(route + "preview", proposal)
        shadow = await request(route + "shadow", proposal)
        require(
            preview["candidate"] == shadow["candidate"] == "binpack"
            and shadow["evidence_kind"] == "SHADOW"
            and len(shadow["decisions"]) == 12,
            "failed policy review",
        )
        report.update(preview=preview, shadow=shadow)
        # This scripted confirmation is scoped to the verified empty private demo.
        applied = await request(
            route + "apply",
            proposal
            | {
                "request_id": str(uuid.uuid4()),
                "confirm": True,
                "expected_version": 0,
            },
        )
        require(applied["version"] == 1 and applied["policy"] == "binpack", "unexpected apply")
        try:
            runs.append(checked_run(await request(route + "replay", {}), "binpack", 1))
        finally:
            restored = await request(
                "policy/rollback",
                {
                    "experiment_id": trial["id"],
                    "request_id": str(uuid.uuid4()),
                    "confirm": True,
                    "expected_version": 1,
                },
            )
        require(restored["version"] == 2 and restored["policy"] == "spread", "unexpected rollback")
        runs.append(checked_run(await request(route + "replay", {}), "spread", 2))
        policy = (await request("status"))["policy"]
        require(
            policy["history"] == [restored, applied] and policy["policy"] == "spread",
            "unexpected revision history",
        )
        report["history"] = policy["history"]
    require(len({run["workload_digest"] for run in runs}) == 1, "different replay workloads")
    return report


async def worker(case: str, mini: Path, lab: Path) -> Row:
    with tempfile.TemporaryDirectory(prefix="orbit-bench-") as tmp:
        root = Path(tmp).resolve() / "private"
        require(not root.exists() and not root.is_symlink(), "existing state refused")
        os.environ.update(
            OBSERVATORY_ORBIT="1", ORBIT_STATE=str(root), ORBIT_MINI=str(mini), ORBIT_LAB=str(lab)
        )
        from observatory.app import app

        work = app.state.orbit
        require(
            not work.endpoint
            and isinstance(work.demo, Demo)
            and work.root == root
            and work.demo.state == root / "control"
            and not root.exists(),
            "unsafe workbench",
        )
        async with app.router.lifespan_context(app):
            async with asyncio.timeout(900):
                return await simulate(case) if case in PLANS else await run_demo(case)


def windows_job(name: str) -> Any:
    import win32job

    job = win32job.CreateJobObject(None, name)
    category = win32job.JobObjectExtendedLimitInformation
    limits = win32job.QueryInformationJobObject(job, category)
    limits["BasicLimitInformation"]["LimitFlags"] = win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    win32job.SetInformationJobObject(job, category, limits)
    return job


def windows_resources(job: Any) -> Row:
    import win32job

    info = win32job.QueryInformationJobObject(job, win32job.JobObjectBasicAccountingInformation)
    limits = win32job.QueryInformationJobObject(job, win32job.JobObjectExtendedLimitInformation)
    require(info["ActiveProcesses"] == 0 and info["TotalProcesses"] >= 2, "incomplete Windows tree")
    return {
        "processes": info["TotalProcesses"],
        "cpu_user_seconds": info["TotalUserTime"] / 10_000_000,
        "cpu_kernel_seconds": info["TotalKernelTime"] / 10_000_000,
        "peak_private_commit_bytes": limits["PeakJobMemoryUsed"],
    }


def linux_rss(pid: int) -> int:
    pending = [pid]
    visited = set()
    pages = 0
    while pending:
        child = pending.pop()
        if child in visited:
            continue
        visited.add(child)
        root = Path("/proc") / str(child)
        with contextlib.suppress(FileNotFoundError, ProcessLookupError):
            pages += int((root / "statm").read_text().split()[1])
            for path in (root / "task").glob("*/children"):
                with contextlib.suppress(FileNotFoundError, ProcessLookupError):
                    pending.extend(map(int, path.read_text().split()))
    return pages * os.sysconf("SC_PAGE_SIZE")


def measure(case: str, mini: Path, lab: Path) -> Row:
    command = [
        sys.executable,
        "-E",
        "-s",
        "-B",
        "-X",
        "utf8",
        str(Path(__file__).resolve()),
        "--worker",
        case,
        "--mini",
        str(mini),
        "--lab",
        str(lab),
    ]
    env = child_env()
    with contextlib.ExitStack() as stack:
        output = stack.enter_context(tempfile.TemporaryFile())
        if os.name == "nt":
            env["ORBIT_BENCH_JOB"] = "ORBIT-bench-" + uuid.uuid4().hex
            job = windows_job(env["ORBIT_BENCH_JOB"])
            stack.callback(job.Close)
        else:
            import resource

            before = resource.getrusage(resource.RUSAGE_CHILDREN)
        started_at = datetime.now(UTC).isoformat()
        start = time.perf_counter()
        proc = subprocess.Popen(
            command,
            cwd=ROOT,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=output,
            stderr=subprocess.DEVNULL,
            start_new_session=os.name != "nt",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        try:
            if os.name == "nt":
                proc.wait(timeout=960)
            else:
                peak = samples = 0
                while proc.poll() is None:
                    peak = max(peak, linux_rss(proc.pid))
                    samples += 1
                    require(time.perf_counter() - start < 960, "worker timeout")
                    time.sleep(0.05)
            elapsed = time.perf_counter() - start
        finally:
            if proc.poll() is None:
                with contextlib.suppress(ProcessLookupError):
                    if os.name == "nt":
                        proc.kill()
                    else:
                        os.killpg(proc.pid, signal.SIGKILL)
                proc.wait()
        output.seek(0)
        raw = output.read()
        require(raw, "worker produced no result")
        result = json.loads(raw)
        require(proc.returncode == 0, result.get("error", "worker failed"))
        if os.name == "nt":
            usage = windows_resources(job)
        else:
            after = resource.getrusage(resource.RUSAGE_CHILDREN)
            require(peak > 0, "unable to sample Linux process memory")
            usage = {
                "peak_sampled_rss_bytes": peak,
                "samples": samples,
                "cpu_user_seconds": after.ru_utime - before.ru_utime,
                "cpu_kernel_seconds": after.ru_stime - before.ru_stime,
            }
    cpu = usage["cpu_user_seconds"] + usage["cpu_kernel_seconds"]
    return {
        "case": case,
        "started_at": started_at,
        "wall_seconds": elapsed,
        "cpu_seconds": cpu,
        "mean_cpu_cores": cpu / elapsed,
        **usage,
        **result,
    }


def fingerprint(path: Path, patterns: list[str]) -> Row:
    files = {}
    for pattern in patterns:
        for file in path.glob(pattern):
            contents = file.read_bytes().replace(b"\r\n", b"\n")
            files[file.relative_to(path).as_posix()] = hashlib.sha256(contents).hexdigest()
    metadata = tomllib.loads((path / "pyproject.toml").read_text("utf-8"))
    return {"version": metadata["project"]["version"], "selected_sources_sha256": digest(files)}


def environment(mini: Path, lab: Path) -> Row:
    if os.name == "nt":
        import win32api

        memory = win32api.GlobalMemoryStatusEx()["TotalPhys"]
    else:
        memory = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    projects = {}
    for name, path, patterns in [
        (
            "observatory",
            ROOT,
            ["observatory/app.py", "observatory/orbit*.py", "scripts/orbit_benchmark.py"],
        ),
        (
            "mini",
            mini,
            [
                "scripts/orbit*.py",
                "api/*/orbit*.py",
                "scheduler/*.py",
                "repositories/scheduler_policy.py",
            ],
        ),
        (
            "lab",
            lab,
            [
                "gpu_scheduler_lab/orbit/*.py",
                "gpu_scheduler_lab/workload/*.py",
                "gpu_scheduler_lab/schedulers/*.py",
                "gpu_scheduler_lab/simulator/*.py",
            ],
        ),
    ]:
        projects[name] = {
            **fingerprint(path, patterns),
            "python": subprocess.check_output(
                [
                    python(path),
                    "-E",
                    "-s",
                    "-B",
                    "-c",
                    "import platform;print(platform.python_version())",
                ],
                env=child_env(),
                text=True,
                stderr=subprocess.DEVNULL,
            ).strip(),
            "source_patterns": patterns,
        }
    return {
        "os": platform.system(),
        "release": platform.release(),
        "machine": platform.machine(),
        "logical_cpus": os.cpu_count(),
        "physical_memory_bytes": memory,
        "projects": projects,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--mini", required=True, type=Path)
    parser.add_argument("--lab", required=True, type=Path)
    parser.add_argument("--output", type=Path, help="New JSON file. Existing files are refused.")
    parser.add_argument(
        "--case", choices=CASES, help="Only run this group. Default runs all seven."
    )
    parser.add_argument("--worker", choices=CASES, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if sys.platform not in ("win32", "linux"):
        parser.error("process tree accounting requires Windows or Linux")
    if any(
        os.environ.get(k)
        for k in ("ORBIT_MINI_URL", "ORBIT_STATE", "DATABASE_URL", "MINI_DATABASE_URL")
    ):
        parser.error("connected or preconfigured state is refused")
    mini, lab = args.mini.resolve(), args.lab.resolve()
    if args.worker:
        if os.name == "nt":
            import win32api
            import win32job

            # Enrol the actual interpreter, not a short-lived Windows venv launcher.
            job = win32job.CreateJobObject(None, os.environ["ORBIT_BENCH_JOB"])
            win32job.AssignProcessToJobObject(job, win32api.GetCurrentProcess())
            job.Close()
        try:
            result = asyncio.run(worker(args.worker, mini, lab))
            print(json.dumps(result, allow_nan=False))
        except (RuntimeError, OSError, ValueError, TypeError, AttributeError, LookupError) as exc:
            error = str(exc) if isinstance(exc, BenchmarkError) else type(exc).__name__
            print(json.dumps({"error": error}))
            return 1
        return 0
    if not args.output or args.output.exists() or args.output.is_symlink():
        parser.error("--output must name a new file")
    require(
        (mini / "scripts/orbit_demo.py").is_file()
        and (lab / "gpu_scheduler_lab/orbit/__main__.py").is_file(),
        "missing ORBIT peer",
    )
    report: Row = {
        "contract_version": "orbit.benchmark/v1",
        "protocol": "1.1",
        "environment": environment(mini, lab),
        "method": {
            "wall": "One fresh Python process per case. Includes ASGI startup, peer execution, validation and cleanup.",
            "cpu": "User plus kernel CPU of the case process and descendants. Mean cores = CPU seconds / wall seconds.",
            "accounting": (
                "Windows job object. Kernel peak committed private bytes and cumulative CPU in 100 ns units."
                if os.name == "nt"
                else "Linux RUSAGE_CHILDREN CPU delta and sum of live /proc RSS sampled every 50 ms. Shared pages can count more than once and short peaks can be missed."
            ),
            "scope": "Serial groups. Synthetic and preset trials use Lab only. Demo runs use a fresh private Mini.",
            "units": "Seconds, bytes and ratios. SIMULATED time is separate from FAKE_RUNTIME time. REAL_HW_NOT_RUN.",
        },
        "results": [],
    }
    for case in [args.case] if args.case else CASES:
        print(f"{case} started", flush=True)
        data = measure(case, mini, lab)
        report["results"].append(data)
        print(f"{case} wall={data['wall_seconds']:.2f}s cpu={data['cpu_seconds']:.2f}s", flush=True)
    projects = report["environment"]["projects"]
    after = {
        name: fingerprint(path, projects[name]["source_patterns"])
        for name, path in (("observatory", ROOT), ("mini", mini), ("lab", lab))
    }
    report["fingerprints_at_end"] = after
    report["sources_unchanged"] = all(
        projects[name][key] == value
        for name, fields in after.items()
        for key, value in fields.items()
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2, ensure_ascii=False, allow_nan=False)
        stream.write("\n")
    if not report["sources_unchanged"]:
        print("Source changed during measurement. Repeat on a fixed revision.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except BenchmarkError as exc:
        raise SystemExit(str(exc)) from None
