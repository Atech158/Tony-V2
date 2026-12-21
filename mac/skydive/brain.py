"""Run the upstream brain in TONY's private Unix socket directory."""
import asyncio
import os
import struct
import sys
from pathlib import Path
from types import SimpleNamespace

from openskydive.config import load_config
from openskydive.server import Hub

MAX_FRAME = 16 << 20


class SessionChannel:
    request = SimpleNamespace(path="/v1/session")

    def __init__(self, reader, writer):
        self.reader, self.writer = reader, writer

    async def recv(self):
        length = struct.unpack("!I", await self.reader.readexactly(4))[0]
        if not 1 <= length <= MAX_FRAME:
            raise ValueError("invalid frame size")
        frame = await self.reader.readexactly(length)
        if frame[0] == 0:
            return frame[1:].decode()
        if frame[0] == 1:
            return frame[1:]
        raise ValueError("invalid frame type")

    def __aiter__(self):
        return self

    async def __anext__(self):
        try:
            return await self.recv()
        except asyncio.IncompleteReadError:
            raise StopAsyncIteration from None

    async def send(self, payload):
        text = isinstance(payload, str)
        data = payload.encode() if text else payload
        if len(data) + 1 > MAX_FRAME:
            raise ValueError("frame is too large")
        self.writer.write(struct.pack("!IB", len(data) + 1, 0 if text else 1) + data)
        await self.writer.drain()

    async def close(self, *_args):
        self.writer.close()


async def main(directory):
    defaults = directory / "defaults.toml"
    defaults.write_text("", encoding="utf-8")
    config = load_config(
        path=defaults,
        overrides={"provider": os.environ.get("TONY_SKYDIVE_PROVIDER", "gemini:gemini-2.5-flash-lite")},
    )
    hub = Hub(config)

    async def session(reader, writer):
        try:
            await hub.websocket(SessionChannel(reader, writer))
        except (asyncio.IncompleteReadError, ConnectionError):
            pass
        finally:
            writer.close()

    native = await asyncio.start_unix_server(session, directory / "s")
    commands = await asyncio.start_unix_server(hub.control, directory / "c", limit=256 << 10)
    async with native, commands:
        await asyncio.Future()


if __name__ == "__main__":
    os.umask(0o077)
    asyncio.run(main(Path(sys.argv[1])))
