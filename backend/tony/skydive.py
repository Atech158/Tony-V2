"""Host Open Skydive sessions on TONY’s existing asyncio backend."""
import asyncio
import os
import struct
import tempfile
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path
from types import SimpleNamespace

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


@asynccontextmanager
async def embedded_skydive(credentials, data_dir, dev_env=None):
    from dotenv import dotenv_values
    from openskydive.config import Config
    from openskydive.server import Hub

    options = dotenv_values(dev_env, interpolate=False) if dev_env else {}

    def setting(name):
        return os.environ.get(name) or options.get(name)

    class TonyConfig(Config):
        def api_key(self, vendor):
            if vendor == "gemini":
                try:
                    return credentials.get() or setting("GEMINI_API_KEY")
                except RuntimeError:
                    return setting("GEMINI_API_KEY")
            if vendor == "openrouter":
                return setting("OPENROUTER_API_KEY")
            return super().api_key(vendor)

        def has_api_key(self, vendor):
            return bool(self.api_key(vendor))

    provider = setting("TONY_SKYDIVE_PROVIDER")
    if not provider:
        provider = "gemini:gemini-3.5-flash-lite"
        if not setting("GEMINI_API_KEY") and setting("OPENROUTER_API_KEY"):
            try:
                use_keychain = await asyncio.to_thread(credentials.configured)
            except RuntimeError:
                use_keychain = False
            if not use_keychain:
                provider = "openrouter:google/gemini-2.5-flash-lite"
    hub = Hub(TonyConfig(provider=provider, data_dir=str(data_dir / "skydive")))
    connections = set()

    def accept(handler):
        async def connection(reader, writer):
            connections.add(writer)
            try:
                await handler(reader, writer)
            except (asyncio.IncompleteReadError, ConnectionError):
                pass
            finally:
                writer.close()
                connections.discard(writer)

        return connection

    async def session(reader, writer):
        await hub.websocket(SessionChannel(reader, writer))

    # A short pathname fits the Unix socket address limit even on macOS.
    with tempfile.TemporaryDirectory(prefix="tony-v2-", dir="/tmp") as directory:
        async with AsyncExitStack() as stack:
            native = await asyncio.start_unix_server(accept(session), Path(directory) / "s")
            await stack.enter_async_context(native)
            control = await asyncio.start_unix_server(accept(hub.control), Path(directory) / "c", limit=256 << 10)
            await stack.enter_async_context(control)
            try:
                yield directory
            finally:
                native.close()
                control.close()
                for writer in connections.copy():
                    writer.close()
