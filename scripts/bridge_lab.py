"""Run the offline Mini v2 -> GPU Scheduler Lab -> Observatory result/v1 handoff."""

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LAB = ROOT.parent / "Convergence-Lab"
X0 = ROOT.parent / "Mini-AI-Cloud-Codex" / "x0-mini-v2-producer"

# Run the checked-in producer with its own public ORM fixtures and Python environment.
# The exporter deliberately rejects fake inventory, so never use live demo rows here.
EXPORT_FIXTURE = """
import json, runpy, sys
from pathlib import Path
from core.scheduler_lab_export import build_v2_export

fixture = runpy.run_path("tests/unit/test_scheduler_lab_export.py")
payload = build_v2_export(
    workers=[fixture["_worker"]()],
    devices=[fixture["_device"]()],
    tasks=[fixture["_task"]()],
    producer="mini-ai-cloud/" + sys.argv[1],
)
Path(sys.argv[2]).write_text(json.dumps(payload, indent=2, sort_keys=True, allow_nan=False) + "\\n", encoding="utf-8")
"""


def python(repo: Path) -> str:
    interpreter = (
        repo
        / ".venv"
        / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    )
    if not interpreter.is_file():
        raise SystemExit(f"Missing interpreter: {interpreter}")
    return str(interpreter)


def bridge(golden: bool) -> Path:
    lab = [python(LAB), "-B", "-m", "gpu_scheduler_lab"]
    base = ROOT / "build" / "bridge"
    base.mkdir(parents=True, exist_ok=True)
    output = Path(tempfile.mkdtemp(prefix="golden-" if golden else "x0-", dir=base))
    snapshot = output / "mini-v2.json"
    scenario = output / "scenario.yaml"
    if golden:
        shutil.copyfile(LAB / "tests/fixtures/mini_ai_cloud/v2-golden.json", snapshot)
    else:
        if not (X0 / "core/scheduler_lab_export.py").is_file():
            raise SystemExit(
                "Mini X0 producer not found. Use --golden for the public Lab fixture."
            )
        sha = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=X0, text=True
        ).strip()
        subprocess.run(
            [python(X0), "-B", "-c", EXPORT_FIXTURE, sha, str(snapshot)],
            cwd=X0,
            check=True,
        )

    payload = json.loads(snapshot.read_text(encoding="utf-8"))
    if payload["contract_version"] != "mini-ai-cloud.gpu-scheduler-lab/v2":
        raise ValueError("Expected a typed Mini v2 snapshot")
    print(f"Fixture producer: {payload['producer']}", flush=True)
    subprocess.run(
        [
            *lab,
            "import-mini-ai-cloud",
            "--input",
            str(snapshot),
            "--output",
            str(scenario),
        ],
        cwd=LAB,
        check=True,
    )
    subprocess.run(
        [
            *lab,
            "compare",
            "--scenario",
            str(scenario),
            "--schedulers",
            "binpack,spread",
            "--output-dir",
            str(output),
            "--no-charts",
        ],
        cwd=LAB,
        check=True,
    )
    # Lab validates the handoff on write. Check the exact artifact a user will import.
    result = output / "scenario-compare.json"
    data = json.loads(result.read_text(encoding="utf-8"))
    if (
        data["contract_version"] != "gpu-scheduler-lab.result/v1"
        or data["evidence_kind"] != "SIMULATED"
        or not data["limitations"]
        or [row["scheduler"] for row in data["results"]] != ["binpack", "spread"]
        or not all(
            row["jobs"] and row["trace"] and row["metrics"] for row in data["results"]
        )
    ):
        raise ValueError("Missing or inconsistent scheduler handoff")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--golden",
        action="store_true",
        help="Use the Lab's public two-vendor Mini fixture.",
    )
    print(f"Observatory import: {bridge(parser.parse_args().golden)}")
