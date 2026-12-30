"""Connected-mode contract check against a private, fixture-only Mini HTTP server.

Run with Mini's dev interpreter. No hardware or user endpoints are involved.
The ephemeral project key stays in process memory.
"""

import argparse
import asyncio
import contextlib
import os
import socket
import sys
import tempfile
import uuid
from pathlib import Path

import httpx
import uvicorn


async def check(root: Path, mini: Path, lab: Path) -> None:
    sys.path[:0] = [str(mini), str(Path(__file__).resolve().parents[1])]
    from api.routes import identity
    from core.database import Database
    from core.redis import RedisQueue
    from fakeredis import FakeServer
    from models import Base
    from repositories.identity import ApiKeyRepository
    from scripts.observatory_demo import connect_queue
    from tests.integration.test_orbit_api import _node, _portal, _task

    database = Database("sqlite+aiosqlite:///connected-fixture.sqlite3")
    queue = RedisQueue("redis://unused.invalid/0", log_stream_maxlen=100)
    await connect_queue(queue, FakeServer())
    try:
        async with database.engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        async with _portal(database, queue) as portal, _portal(database, queue) as other:
            # SQL test rows exercise the hardware inventory schema. There is no worker
            # process, Docker execution, hardware sampling or external auth in this test.
            portal.app.include_router(identity.router)
            portal.app.state.orbit_demo = False
            other.app.include_router(identity.router)
            await _node(database, "fixture-a", cards=4, fake=False)
            await _node(database, "fixture-b", cards=2, fake=False)
            for n in range(3):
                await _task(database, portal.project, fake=False, order=n)
            key = portal.client.headers["Authorization"].split(" ", 1)[1]
            # Issue the second project's key using this server's pepper.
            async with database.session() as session, session.begin():
                issued = await ApiKeyRepository.issue(
                    session,
                    project_id=other.project,
                    user_id=other.owner.user_id,
                    name="alternate-test-key",
                    hmac_key=portal.app.state.settings.api_key_pepper.encode(),
                    hash_key_id="v1",
                    created_by_user_id=other.owner.user_id,
                )
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                sock.listen()
                sock.setblocking(False)
                server = uvicorn.Server(
                    uvicorn.Config(
                        portal.app,
                        log_level="warning",
                        access_log=False,
                        proxy_headers=False,
                    )
                )
                serving = asyncio.create_task(server.serve(sockets=[sock]))
                state = root / "private"
                try:
                    async with asyncio.timeout(20):
                        while not server.started:
                            assert not serving.done()
                            await asyncio.sleep(0.05)
                    os.environ.update(
                        OBSERVATORY_ORBIT="1",
                        ORBIT_STATE=str(state),
                        ORBIT_MINI=str(mini),
                        ORBIT_LAB=str(lab),
                        ORBIT_MINI_URL=f"http://127.0.0.1:{sock.getsockname()[1]}",
                    )
                    from observatory.app import app

                    origin = "http://127.0.0.1:18971"
                    async with (
                        app.router.lifespan_context(app),
                        httpx.AsyncClient(
                            transport=httpx.ASGITransport(app=app),
                            base_url=origin + "/orbit/v1/",
                            headers={"X-Orbit": "1", "Origin": origin},
                            trust_env=False,
                        ) as client,
                    ):
                        state_info = (await client.get("status")).json()
                        assert state_info["mode"] == "connected" and state_info["requires_key"]
                        assert (await client.get("snapshots")).status_code == 401
                        client.headers["X-API-Key"] = key
                        assert (await client.get("status")).json()["policy"]["writable"]
                        captured = await client.post("snapshots", json={})
                        assert captured.status_code == 200
                        assert (
                            b"private-image" not in captured.content
                            and b"secret-rack" not in captured.content
                        )
                        assert len(captured.json()["snapshot"]["tasks"]) == 3
                        spec = {
                            "source": "snapshot",
                            "snapshot_id": captured.json()["id"],
                            "policies": ["mini-spread", "mini-binpack"],
                            "seeds": [42],
                        }
                        experiment = (await client.post("experiments", json=spec)).json()
                        rid = experiment["id"]
                        url = f"experiments/{rid}"
                        async with asyncio.timeout(45):
                            while experiment["status"] in ("running", "queued"):
                                await asyncio.sleep(0.25)
                                experiment = (await client.get(url)).json()
                        assert experiment["status"] == "succeeded"
                        assert experiment["applicable"] == ["mini-binpack"]
                        assert (
                            await client.get(url, headers={"X-API-Key": issued.token})
                        ).status_code == 404
                        assert not (
                            await client.get("snapshots", headers={"X-API-Key": issued.token})
                        ).json()["items"]
                        assert (await client.post(url + "/replay", json={})).status_code == 403
                        assert (await client.post("snapshots/fault", json={})).status_code == 403
                        proposal = {"policy": "mini-binpack"}
                        for step in ("preview", "shadow"):
                            response = await client.post(url + "/" + step, json=proposal)
                            assert response.status_code == 200
                        apply = proposal | {
                            "confirm": True,
                            "expected_version": 0,
                            "request_id": str(uuid.uuid4()),
                        }
                        response = await client.post(url + "/apply", json=apply)
                        assert response.status_code == 200 and response.json()["version"] == 1
                        assert (
                            await client.post(url + "/apply", json=apply)
                        ).json() == response.json()
                        rollback = {
                            "experiment_id": rid,
                            "confirm": True,
                            "expected_version": 1,
                            "request_id": str(uuid.uuid4()),
                        }
                        restored = await client.post("policy/rollback", json=rollback)
                        assert restored.status_code == 200 and restored.json()["policy"] == "spread"
                        async with database.session() as session, session.begin():
                            await ApiKeyRepository.revoke(session, portal.owner.api_key_id)
                        assert (await client.get(url)).status_code == 401
                    for path in state.rglob("*.json"):
                        raw = path.read_bytes()
                        assert key.encode() not in raw and issued.token.encode() not in raw
                finally:
                    server.should_exit = True
                    await serving
        print(
            "Connected HTTP: project isolation, snapshot, shadow, idempotency, rollback and revocation passed (fixtures only)."
        )
    finally:
        await queue.close()
        await database.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mini", type=Path, required=True)
    parser.add_argument("--lab", type=Path, required=True)
    opts = parser.parse_args()
    if not __debug__:
        raise SystemExit("Checks require assertions.")
    peer, engine = opts.mini.resolve(), opts.lab.resolve()
    with tempfile.TemporaryDirectory(prefix="orbit-http-") as tmp, contextlib.chdir(tmp):
        asyncio.run(check(Path(tmp).resolve(), peer, engine))
