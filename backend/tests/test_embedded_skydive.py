import asyncio
import json
import stat
from pathlib import Path

import pytest

from tony.skydive import SessionChannel, embedded_skydive


@pytest.mark.asyncio
async def test_openskydive_session_runs_in_backend_event_loop(tmp_path, monkeypatch):
    pytest.importorskip("openskydive.server")
    monkeypatch.setenv("TONY_SKYDIVE_PROVIDER", "fake:demo")

    async def control(directory):
        reader, writer = await asyncio.open_unix_connection(directory / "c")
        try:
            writer.write(b'{"op":"tasks"}\n')
            await writer.drain()
            return json.loads(await asyncio.wait_for(reader.readline(), 2))
        finally:
            writer.close()
            await writer.wait_closed()

    async with embedded_skydive(None, tmp_path) as directory:
        directory = Path(directory)
        assert stat.S_IMODE(directory.stat().st_mode) == 0o700
        assert await control(directory) == {"offline": True}
        reader, writer = await asyncio.open_unix_connection(directory / "s")
        try:
            channel = SessionChannel(reader, writer)
            await channel.send(json.dumps({"type": "session.create", "data": {"mode": "dry-run"}}))
            event = json.loads(await asyncio.wait_for(channel.recv(), 2))
            assert event["type"] == "session.created"
            assert event["data"]["provider"] == "fake:demo"
            assert json.loads(await asyncio.wait_for(channel.recv(), 2))["type"] == "computer.label.updated"
            assert "value" in await control(directory)
        finally:
            writer.close()
            await writer.wait_closed()

    assert not directory.exists()
