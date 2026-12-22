"""Authenticated loopback transport; only Tauri's broker receives the token."""
import asyncio
import json
import os
import secrets
import signal
import sys
from pathlib import Path
from contextlib import AsyncExitStack
from aiohttp import web
from platformdirs import user_data_path
from pydantic import ValidationError
from .contracts import RPC
from .core import Core
from .skydive import embedded_skydive

ALLOWED_ORIGINS={'http://localhost:1420','http://127.0.0.1:1420','tauri://localhost','http://tauri.localhost','https://tauri.localhost'}

def create_app(core,token):
    @web.middleware
    async def authenticate(request,handler):
        origin=request.headers.get('Origin')
        if origin and origin not in ALLOWED_ORIGINS:return web.json_response({'error':'Origin rejected'},status=403)
        if not secrets.compare_digest(request.headers.get('Authorization',''),'Bearer '+token):
            return web.json_response({'error':'Unauthorized'},status=401)
        return await handler(request)
    app=web.Application(middlewares=[authenticate],client_max_size=21_000_000)
    async def rpc(request):
        try:
            data=RPC.model_validate(await request.json())
            result=await core.rpc(data)
            return web.json_response({'ok':True,'data':result},dumps=lambda x:json.dumps(x,default=str))
        except (ValueError,PermissionError,ValidationError) as e:
            # Never echo Pydantic inputs or raw request objects (may contain credentials).
            message='Invalid request fields.' if isinstance(e,ValidationError) else str(e)[:500]
            return web.json_response({'ok':False,'error':message},status=400)
        except Exception:
            core.error('Operation failed. Check configuration and diagnostics.')
            return web.json_response({'ok':False,'error':'Operation failed. Check configuration and diagnostics.'},status=500)
    app.router.add_post('/rpc',rpc)
    return app

async def main():
    # Supervisor sends bootstrap over private stdin pipe, never through argv or disk.
    line=await asyncio.to_thread(sys.stdin.readline)
    bootstrap=json.loads(line)
    token=bootstrap.get('token','')
    if len(token)<32:raise RuntimeError('Authenticated supervisor bootstrap required.')
    data_dir=Path(os.environ.get('TONY_DATA_DIR',str(user_data_path('Tony','Tony'))))
    core=Core(data_dir);runner=web.AppRunner(create_app(core,token),access_log=None)
    await runner.setup();site=web.TCPSite(runner,'127.0.0.1',0);await site.start()
    port=site._server.sockets[0].getsockname()[1]
    async with AsyncExitStack() as runtime:
        skydive_directory = None
        if sys.platform == 'darwin' and os.environ.get('TONY_WORKSPACE_ENABLED') == '1':
            try:
                skydive_directory = await runtime.enter_async_context(
                    embedded_skydive(core.credentials, data_dir, os.environ.get('TONY_SKYDIVE_DEV_ENV'))
                )
            except (ImportError, OSError, ValueError):
                core.error('Embedded Open Skydive could not initialize. Check the TONY installation.')
        print(json.dumps({'port':port,'ready':True,'skydive_directory':skydive_directory}),flush=True)
        await core.start()
        stop=asyncio.Event();loop=asyncio.get_running_loop()
        for sig in (signal.SIGTERM,signal.SIGINT):
            try:loop.add_signal_handler(sig,stop.set)
            except NotImplementedError:pass
        async def parent_watch():
            while await asyncio.to_thread(sys.stdin.readline):pass
            stop.set()
        watcher=asyncio.create_task(parent_watch())
        try:await stop.wait()
        finally:
            watcher.cancel();await core.close();await runner.cleanup()

if __name__=='__main__':asyncio.run(main())
