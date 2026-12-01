"""Generic browser-local runtime for the existing FastAPI application.

This module is the browser-side counterpart of :mod:`api.app`. It lets the
unmodified FastAPI routes and ``core``/``utils`` modules run inside Pyodide:
the worker passes an HTTP-shaped request in, the real ASGI app handles it, and
the response comes back as status, headers and a MEMFS body file.

The runtime is deliberately feature-agnostic. It knows about HTTP, files,
sessions, the two Pyodide limitations that the whole backend shares
(single-threaded execution and missing native modules), and the data-driven
desktop-only route boundary. It does not know about converter features, puzzle
pieces or LUT modes.

Browser-only infrastructure (Pyodide boot, wheel unpacking, worker messages,
MEMFS path transfer) stays in ``frontend/src/wasmLocal``.
"""

from __future__ import annotations

import asyncio
import contextvars
import inspect
import json
import os
import sys
import time
import traceback
import types
import uuid
from pathlib import Path
from typing import Any, Iterable

LOCAL_RUNTIME_ROOT = "/tmp/lumina-local-backend"
LOCAL_RUNTIME_RESPONSE_DIR = f"{LOCAL_RUNTIME_ROOT}/responses"

# Capabilities that need the installed desktop app. Prefix entries match the
# exact route and every child route below it. Browser-safe system routes
# (health, bed sizes, registry/device data) and the project/workflow routes run
# through the bridge are intentionally absent.
DESKTOP_ONLY_ROUTE_ROOTS: tuple[str, ...] = (
    "/api/slicer",  # installed slicer detection, custom paths and launch
    "/api/workshop/v1",  # module install/runtime/backend process control
    "/api/system/machine-registry/bed-model",  # native STL from an installed slicer
    "/api/system/3mf-templates",  # desktop template store on the host filesystem
)
DESKTOP_ONLY_STATUS = 501
DESKTOP_ONLY_CODE = "desktop_only"
DESKTOP_ONLY_DETAIL = (
    "This feature is available only in the Lumina desktop app, not in the "
    "browser-local runtime."
)

_RUNTIME_INSTALLED = False
_RUNTIME_APP: Any | None = None


def is_pyodide() -> bool:
    """Return whether this interpreter is Pyodide's WebAssembly CPython."""

    return sys.platform == "emscripten" or "pyodide" in sys.modules


def desktop_only_route_root(path: str) -> str | None:
    """Return the desktop-only policy root for a request path, if any."""

    for root in DESKTOP_ONLY_ROUTE_ROOTS:
        if path == root or path.startswith(f"{root}/"):
            return root
    return None


def _desktop_only_response(payload: dict[str, Any]) -> dict[str, Any]:
    """Return the stable error for a capability outside browser-local mode."""

    body = json.dumps(
        {"detail": DESKTOP_ONLY_DETAIL, "code": DESKTOP_ONLY_CODE}
    ).encode("utf-8")
    response_dir = Path(str(payload.get("response_dir") or LOCAL_RUNTIME_RESPONSE_DIR))
    response_dir.mkdir(parents=True, exist_ok=True)
    request_id = str(payload.get("request_id") or uuid.uuid4().hex)
    body_path = response_dir / f"response-{request_id}.bin"
    body_path.write_bytes(body)
    return {
        "status": DESKTOP_ONLY_STATUS,
        "headers": [["content-type", "application/json"]],
        "body_path": str(body_path),
        "body_length": len(body),
        "duration_ms": 0.0,
        "desktop_only": True,
    }


class LocalWorkerPool:
    """Run worker-pool jobs inline on Pyodide's single event loop.

    The production pool uses ``ProcessPoolExecutor``. Pyodide has neither
    processes nor threads, so the backend's ``pool.submit``/``submit_timed``
    contract is implemented by executing the same top-level worker function in
    the current interpreter. Callers still await a future-like result and the
    route/worker boundary is unchanged.
    """

    def __init__(self, max_workers: int = 1) -> None:
        self._max_workers = max(1, int(max_workers))

    @property
    def max_workers(self) -> int:
        return self._max_workers

    @property
    def max_tasks_per_child(self) -> None:
        return None

    @property
    def demand_snapshot_path(self) -> None:
        return None

    @property
    def outstanding_tasks(self) -> int:
        return 0

    @property
    def is_alive(self) -> bool:
        return True

    def start(self) -> None:
        return None

    def shutdown(self, wait: bool = True) -> None:
        return None

    async def submit(
        self, fn: Any, *args: Any, macos_runtime: str | None = None, **kwargs: Any
    ) -> Any:
        return (await self.submit_timed(fn, *args))[0]

    async def submit_timed(self, fn: Any, *args: Any) -> tuple[Any, dict[str, float]]:
        # Yield once so request tasks, progress handlers and middleware can run
        # before a long CPU job takes over the single Pyodide thread.
        await asyncio.sleep(0)
        started = time.perf_counter()
        context = contextvars.copy_context()
        value = context.run(fn, *args)
        if inspect.isawaitable(value):
            value = await value
        return value, {
            "worker_total_ms": round((time.perf_counter() - started) * 1000.0, 3)
        }


def _inline_to_thread(func: Any, /, *args: Any, **kwargs: Any) -> Any:
    """Pyodide cannot start worker threads; execute the callable inline."""

    async def run() -> Any:
        value = func(*args, **kwargs)
        if inspect.isawaitable(value):
            value = await value
        return value

    return run()


def _install_thread_shims() -> None:
    """Make Starlette/FastAPI run sync handlers without worker threads."""

    import anyio.to_thread as anyio_to_thread
    import starlette.concurrency as starlette_concurrency

    anyio_to_thread.run_sync = _inline_to_thread
    starlette_concurrency.run_in_threadpool = _inline_to_thread
    asyncio.to_thread = _inline_to_thread

    import concurrent.futures as futures
    import threading

    def inline_executor_submit(
        self: futures.ThreadPoolExecutor, fn: Any, /, *args: Any, **kwargs: Any
    ) -> futures.Future:
        future: futures.Future = futures.Future()
        try:
            future.set_result(fn(*args, **kwargs))
        except BaseException as exc:  # noqa: BLE001 - mirrors executor semantics
            future.set_exception(exc)
        return future

    futures.ThreadPoolExecutor.submit = inline_executor_submit

    def inline_thread_start(self: threading.Thread) -> None:
        started = getattr(self, "_started", None)
        if started is not None:
            started.set()
        try:
            self.run()
        finally:
            self._is_stopped = True
            lock = getattr(self, "_tstate_lock", None)
            if lock is not None:
                lock.release()

    threading.Thread.start = inline_thread_start


def _module(name: str, attributes: dict[str, Any]) -> types.ModuleType:
    import importlib.machinery

    module = types.ModuleType(name)
    module.__spec__ = importlib.machinery.ModuleSpec(name, loader=None)
    for key, value in attributes.items():
        setattr(module, key, value)
    return module


def _install_missing_native_modules() -> None:
    """Install generic compatibility shims for native modules absent from Pyodide.

    The backend already treats RAW, Numba, HEIF and similar dependencies as
    optional. These modules are imported eagerly by routes that cannot run in
    the browser yet, so a module-level shim keeps the shared app importable.
    Any actual use raises a clear error instead of silently substituting a
    second implementation.
    """

    if "psutil" not in sys.modules:
        class Process:
            def __init__(self, pid: int | None = None) -> None:
                self.pid = pid or os.getpid()

            def create_time(self) -> float:
                return 0.0

            def status(self) -> str:
                return "running"

            def memory_info(self) -> Any:
                raise RuntimeError("process memory is unavailable in Pyodide")

            def kill(self) -> None:
                return None

        sys.modules["psutil"] = _module(
            "psutil",
            {
                "STATUS_ZOMBIE": "zombie",
                "Error": RuntimeError,
                "NoSuchProcess": RuntimeError,
                "AccessDenied": RuntimeError,
                "Process": Process,
                "pid_exists": lambda pid: True,
                "wait_procs": lambda procs, timeout=None: ([], list(procs)),
            },
        )

    if "mapbox_earcut" not in sys.modules:
        def triangulate(*args: Any, **kwargs: Any) -> Any:
            raise NotImplementedError(
                "mapbox_earcut is not available in the local browser runtime"
            )

        sys.modules["mapbox_earcut"] = _module(
            "mapbox_earcut",
            {"triangulate_float64": triangulate, "triangulate_float32": triangulate},
        )

    if "manifold3d" not in sys.modules:
        class Manifold:
            def __init__(self, *args: Any, **kwargs: Any) -> None:
                raise NotImplementedError(
                    "manifold3d is not available in the local browser runtime"
                )

        sys.modules["manifold3d"] = _module("manifold3d", {"Manifold": Manifold})

    if "resvg_py" not in sys.modules:
        def svg_to_bytes(*args: Any, **kwargs: Any) -> Any:
            raise NotImplementedError(
                "resvg_py is not available in the local browser runtime"
            )

        sys.modules["resvg_py"] = _module("resvg_py", {"svg_to_bytes": svg_to_bytes})



def install_runtime_shims() -> None:
    """Install the generic Pyodide compatibility layer exactly once."""

    global _RUNTIME_INSTALLED
    if _RUNTIME_INSTALLED:
        return
    if not is_pyodide():
        return
    _install_thread_shims()
    _install_missing_native_modules()
    _RUNTIME_INSTALLED = True


def create_local_app() -> Any:
    """Import the real FastAPI app and replace only the process-bound pool."""

    global _RUNTIME_APP
    if _RUNTIME_APP is not None:
        return _RUNTIME_APP

    install_runtime_shims()

    import api.dependencies as dependencies
    import api.app as app_module

    local_pool = LocalWorkerPool(max_workers=1)
    dependencies.worker_pool = local_pool
    app_module.worker_pool = local_pool
    app_module.app.state.local_runtime = True
    app_module.app.state.local_worker_pool = local_pool
    _RUNTIME_APP = app_module.app
    return _RUNTIME_APP


def _multipart_body(
    fields: Iterable[Iterable[Any]],
    files: Iterable[dict[str, Any]],
) -> tuple[bytes, str]:
    """Build a multipart/form-data body from worker field/file entries.

    The browser adapter splits ``FormData`` into scalar fields and file bytes so
    binary payloads cross the worker boundary as MEMFS files. Rebuilding the
    standard body here keeps FastAPI's normal ``UploadFile`` parsing in charge.
    """

    boundary = f"----lumina-local-{uuid.uuid4().hex}"
    chunks: list[bytes] = []

    def append_field(name: str, value: str) -> None:
        chunks.append(
            (
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="{name}"\r\n\r\n'
                f"{value}\r\n"
            ).encode("utf-8")
        )

    for entry in fields:
        name, value = entry
        append_field(str(name), str(value))

    for item in files:
        name = str(item.get("field") or "file")
        filename = str(item.get("filename") or name)
        content_type = str(item.get("content_type") or "application/octet-stream")
        path = Path(str(item.get("path") or ""))
        data = path.read_bytes() if path.is_file() else b""
        chunks.append(
            (
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="{name}"; '
                f'filename="{filename}"\r\n'
                f"Content-Type: {content_type}\r\n\r\n"
            ).encode("utf-8")
        )
        chunks.append(data)
        chunks.append(b"\r\n")

    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


async def _read_request_body(payload: dict[str, Any]) -> tuple[bytes, str | None]:
    fields = payload.get("fields") or []
    files = payload.get("files") or []
    if fields or files:
        return _multipart_body(fields, files)
    body = payload.get("body")
    if isinstance(body, (bytes, bytearray)):
        return bytes(body), None
    if isinstance(body, str):
        return body.encode("utf-8"), None
    body_path = payload.get("body_path")
    if body_path:
        path = Path(str(body_path))
        if path.is_file():
            return path.read_bytes(), None
    return b"", None


async def handle_asgi_request(app: Any, payload: dict[str, Any]) -> dict[str, Any]:
    """Run one HTTP-shaped request through any ASGI application."""

    method = str(payload.get("method") or "GET").upper()
    path = str(payload.get("path") or "/")
    if not path.startswith("/"):
        path = f"/{path}"
    query = str(payload.get("query") or "")
    if query.startswith("?"):
        query = query[1:]

    if desktop_only_route_root(path) is not None:
        return _desktop_only_response(payload)

    headers: list[tuple[bytes, bytes]] = []
    for name, value in payload.get("headers") or []:
        headers.append((str(name).lower().encode("latin-1"), str(value).encode("latin-1")))
    # The adapter sends only browser-visible request headers, so Host is
    # absent. The app is running on the same machine as the page; give ASGI
    # the loopback host and client identity that the local-origin guards use.
    if not any(name == b"host" for name, _value in headers):
        headers.append((b"host", b"localhost"))

    body, generated_content_type = await _read_request_body(payload)
    if generated_content_type:
        headers = [
            (name, value)
            for name, value in headers
            if name not in {b"content-type", b"content-length"}
        ]
        headers.append((b"content-type", generated_content_type.encode("latin-1")))
        headers.append((b"content-length", str(len(body)).encode("latin-1")))
    elif not any(name == b"content-length" for name, _value in headers):
        headers.append((b"content-length", str(len(body)).encode("latin-1")))

    request_id = str(payload.get("request_id") or uuid.uuid4().hex)
    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("utf-8"),
        "query_string": query.encode("utf-8"),
        "root_path": "",
        "headers": headers,
        "server": ("127.0.0.1", 80),
        "client": ("127.0.0.1", 12345),
        "state": {"request_id": request_id},
    }

    delivered = False
    messages: list[dict[str, Any]] = []

    async def receive() -> dict[str, Any]:
        nonlocal delivered
        if not delivered:
            delivered = True
            return {"type": "http.request", "body": body, "more_body": False}
        return {"type": "http.disconnect"}

    async def send(message: dict[str, Any]) -> None:
        messages.append(message)

    started = time.perf_counter()
    try:
        await app(scope, receive, send)
    except BaseException as exc:  # noqa: BLE001 - transport boundary
        message = f"{type(exc).__name__}: {exc}"
        return {
            "status": 500,
            "headers": [["content-type", "application/json"]],
            "body_path": None,
            "body_length": 0,
            "body_text": json.dumps({"detail": message}),
            "error": message,
            "traceback": traceback.format_exc(),
            "duration_ms": round((time.perf_counter() - started) * 1000.0, 3),
        }

    response_start = next(
        (message for message in messages if message.get("type") == "http.response.start"),
        None,
    )
    if response_start is None:
        return {
            "status": 500,
            "headers": [["content-type", "application/json"]],
            "body_path": None,
            "body_length": 0,
            "body_text": json.dumps({"detail": "Local backend produced no response"}),
            "duration_ms": round((time.perf_counter() - started) * 1000.0, 3),
        }

    response_headers = [
        [name.decode("latin-1"), value.decode("latin-1")]
        for name, value in response_start.get("headers", [])
    ]
    body_chunks: list[bytes] = []
    for message in messages:
        if message.get("type") == "http.response.body":
            chunk = message.get("body", b"")
            if chunk:
                body_chunks.append(bytes(chunk))
        elif message.get("type") == "http.response.pathsend":
            response_path = Path(str(message.get("path") or ""))
            if response_path.is_file():
                body_chunks.append(response_path.read_bytes())

    response_body = b"".join(body_chunks)
    response_dir = Path(str(payload.get("response_dir") or LOCAL_RUNTIME_RESPONSE_DIR))
    response_dir.mkdir(parents=True, exist_ok=True)
    body_path = response_dir / f"response-{request_id}.bin"
    body_path.write_bytes(response_body)

    return {
        "status": int(response_start["status"]),
        "headers": response_headers,
        "body_path": str(body_path),
        "body_length": len(response_body),
        "duration_ms": round((time.perf_counter() - started) * 1000.0, 3),
    }


async def handle_request(payload: dict[str, Any]) -> dict[str, Any]:
    """Run one request through the real local backend application."""

    return await handle_asgi_request(create_local_app(), payload)


async def handle_request_json(request_json: str) -> str:
    """Worker entry point: parse one JSON request and return JSON metadata."""

    return json.dumps(await handle_request(json.loads(request_json)))
