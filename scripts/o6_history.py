"""Generate two independent ASGI observations of one disposable O6 archive."""

import asyncio
import contextlib
import io
import json
import multiprocessing
import os
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch


async def observe(seed: bool) -> dict:
    from core.database import Database
    from models import Base
    from models.identity import Project
    from models.scheduling import GPUDevice
    from sqlalchemy import update
    from tests.unit.test_observatory_evidence import (
        OTHER,
        PROJECT,
        ROOT,
        _client,
        _node,
        _scheduler,
        _task,
    )
    from worker import device_metrics as dm
    from worker import gpu_inventory as gi
    from worker import native_metrics as nm

    assert Path("control.sqlite3").exists() != seed
    db = Database("sqlite+aiosqlite:///control.sqlite3")
    try:
        if seed:
            async with db.engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            async with db.session() as session, session.begin():
                for i, project in enumerate((PROJECT, OTHER)):
                    session.add(
                        Project(id=project, name=f"Project {i}", slug=f"project-{i}")
                    )
            await _node(db, "alpha")
            task = await _task(db)
            assert (await _scheduler(db, None).run_once()).placed
            # Exercise the hardware-only endpoint with an isolated vendor double.
            async with db.session() as session, session.begin():
                await session.execute(
                    update(GPUDevice)
                    .where(GPUDevice.worker_id == "alpha")
                    .values(fake=False)
                )
            inventory = gi.parse_nvidia_smi_csv(
                "private-device-alpha-0, 0, test-model, 8192, 4000, 8.0"
            )
            with (
                patch.object(
                    gi.NvidiaSMIInventoryProvider, "discover", return_value=inventory
                ),
                patch.object(nm, "sample_nvidia") as vendor,
            ):
                for i in range(62):
                    vendor.return_value = (
                        {} if i == 60 else {"source": "nvml", "utilization_pct": i}
                    )
                    assert dm.collect("alpha", "nvidia") == int(i != 60)
                    await asyncio.sleep(0.002)  # distinct UTC observations on Windows

        devices = f"{ROOT}/workers/alpha/devices"
        responses = {}
        async with _client(db, None) as client:

            async def read(path: str) -> dict:
                res = await client.get(path)
                res.raise_for_status()
                assert "private-device" not in res.text
                assert res.headers["cache-control"] == "private, no-store"
                responses[path] = res.json()
                return responses[path]

            card = (await read(devices))["items"][0]
            history = f"{devices}/{card['device_key']}/history?limit=60"
            recent = await read(history)
            assert recent["storage"] == "local" and len(recent["items"]) == 60
            assert recent["next_before"] == recent["items"][0]["seq"]
            older = await read(f"{history}&before={recent['next_before']}")
            assert older["next_before"] is None and len(older["items"]) == 2
            rows = older["items"] + recent["items"]
            seqs = [row["seq"] for row in rows]
            assert seqs == sorted(set(seqs))
            for i, row in enumerate(rows):
                tele = row["device"]["telemetry"]
                assert (tele is None) if i == 60 else tele["utilization_pct"] == i
                assert (
                    row["device"]["reserved"]
                    and row["device"]["task_id"] == card["task_id"]
                )
            if seed:
                assert card["task_id"] == str(task)

        async with _client(db, None, project=OTHER) as client:
            hidden = await client.get(history)
            hidden.raise_for_status()
            assert card["task_id"] not in hidden.text
            assert len(hidden.json()["items"]) == 60
            assert all(
                not row["device"]["reserved"] and row["device"]["task_id"] is None
                for row in hidden.json()["items"]
            )

        return {"pid": os.getpid(), "project": str(PROJECT), "responses": responses}
    finally:
        await db.dispose()


def phase(mini: str, directory: str, seed: bool) -> None:
    os.chdir(directory)
    sys.path.insert(0, mini)
    os.environ["MINI_DEVICE_METRICS_DIR"] = str(Path.cwd() / "metrics")
    with contextlib.redirect_stdout(io.StringIO()):
        payload = asyncio.run(observe(seed))
    Path("response.json").write_text(json.dumps(payload), encoding="utf-8")


def main() -> None:
    mini = Path.cwd()
    if not (mini / "tests/unit/test_device_history.py").is_file():
        raise SystemExit("The O6 Mini checkout is required as working directory.")
    ctx = multiprocessing.get_context("spawn")
    runs = []
    with tempfile.TemporaryDirectory(prefix="o6-restart-") as directory:
        for seed in (True, False):
            worker = ctx.Process(target=phase, args=(str(mini), directory, seed))
            worker.start()
            worker.join(90)
            if worker.is_alive():
                worker.terminate()
                worker.join()
                raise SystemExit("Mini history process timed out")
            if worker.exitcode:
                raise SystemExit("Mini history process failed")
            payload = json.loads(
                (Path(directory) / "response.json").read_text(encoding="utf-8")
            )
            assert payload["pid"] == worker.pid
            runs.append(payload)
    print(json.dumps(runs))


if __name__ == "__main__":
    main()
