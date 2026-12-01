#!/usr/bin/env bash
# Build native/lumina-svg-core as Pyodide 0.28 wasm32 side modules.
#
# The standard scikit-build-core/pyodide path cannot configure this project:
# its CMakeLists requires a host Python interpreter/NumPy while cross-compiling
# to wasm32. This script follows the working manual Emscripten side-module
# pattern instead: compile LunaSVG/PlutoVG/Clipper2 and the pybind11 bindings
# with the Pyodide 0.28 CPython 3.13 headers, link with -sSIDE_MODULE=1, and
# package the two .so files as a wasm32 wheel.
#
# Required environment:
#   EMSDK_DIR          Emscripten 4.0.9 checkout (source emsdk_env.sh)
#   PYODIDE_ROOT       Pyodide 0.28 xbuildenv pyodide-root
#   PYBIND11_INCLUDE   pybind11 3.1.0 include directory
#
# Optional:
#   OUT_DIR            default: native/lumina-svg-core/dist
#   WORK_DIR           default: ${TMPDIR:-/tmp}/lumina-svg-wasm-build
#   SOURCE_REVISION    default: git rev-parse HEAD of this checkout
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE="$ROOT/native/lumina-svg-core"
OUT_DIR="${OUT_DIR:-$SOURCE/dist}"
WORK_DIR="${WORK_DIR:-${TMPDIR:-/tmp}/lumina-svg-wasm-build}"
SOURCE_REVISION="${SOURCE_REVISION:-$(git -C "$ROOT" rev-parse --short HEAD)}"
LUNASVG_REVISION=59690a23981489acc3f73b8db229ef57bb69c544
CLIPPER2_REVISION=21ebba05db8894f0c7217ad35ea518080f324946
VERSION=0.3.0
WHEEL="lumina_svg_core-${VERSION}-cp313-cp313-pyodide_2025_0_wasm32.whl"

if [[ -z "${EMSDK_DIR:-}" || ! -f "$EMSDK_DIR/emsdk_env.sh" ]]; then
  echo "EMSDK_DIR must point to the Emscripten 4.0.9 emsdk checkout" >&2
  exit 1
fi
if [[ -z "${PYODIDE_ROOT:-}" || ! -d "$PYODIDE_ROOT/cpython/installs" ]]; then
  echo "PYODIDE_ROOT must point to the Pyodide 0.28 xbuildenv pyodide-root" >&2
  exit 1
fi
if [[ -z "${PYBIND11_INCLUDE:-}" || ! -d "$PYBIND11_INCLUDE/pybind11" ]]; then
  echo "PYBIND11_INCLUDE must point to the pybind11 3.1.0 include directory" >&2
  exit 1
fi

PYINC="$(find "$PYODIDE_ROOT/cpython/installs" -maxdepth 3 -type d -name 'python3.13' | head -1)"
if [[ -z "$PYINC" ]]; then
  echo "Pyodide CPython 3.13 headers not found under $PYODIDE_ROOT" >&2
  exit 1
fi

DEPS="$WORK_DIR/deps"
BUILD="$WORK_DIR/build"
mkdir -p "$DEPS" "$BUILD/obj" "$OUT_DIR"
if [[ ! -d "$DEPS/lunasvg/.git" ]]; then
  git clone --quiet https://github.com/Neroued/lunasvg.git "$DEPS/lunasvg"
fi
if [[ ! -d "$DEPS/Clipper2/.git" ]]; then
  git clone --quiet https://github.com/AngusJohnson/Clipper2.git "$DEPS/Clipper2"
fi
git -C "$DEPS/lunasvg" reset --hard --quiet "$LUNASVG_REVISION"
git -C "$DEPS/Clipper2" reset --hard --quiet "$CLIPPER2_REVISION"
git -C "$DEPS/lunasvg" clean -fdq
git -C "$DEPS/Clipper2" clean -fdq
git -C "$DEPS/lunasvg" apply "$SOURCE/patches/lunasvg-paint-recorder.patch"
git -C "$DEPS/Clipper2" apply "$SOURCE/patches/clipper2-svg-miter-fallback.patch"

# shellcheck disable=SC1091
source "$EMSDK_DIR/emsdk_env.sh" >/dev/null
em++ --version | head -1

CXXFLAGS=(
  -O3 -g0 -std=c++17 -fPIC -fwasm-exceptions -sSUPPORT_LONGJMP
  -DNDEBUG -DLUNASVG_BUILD_STATIC -DPLUTOVG_BUILD_STATIC
  -DLUNASVG_DISABLE_LOAD_SYSTEM_FONTS -DPLUTOVG_DISABLE_FONT_FACE_CACHE_LOAD
  -I"$PYINC" -I"$PYBIND11_INCLUDE"
  -I"$SOURCE/include"
  -I"$DEPS/lunasvg/include" -I"$DEPS/lunasvg/source" -I"$DEPS/lunasvg/plutovg/include"
  -I"$DEPS/Clipper2/CPP/Clipper2Lib/include"
)
CFLAGS=(
  -O3 -g0 -std=c11 -fPIC -fwasm-exceptions -sSUPPORT_LONGJMP
  -DNDEBUG -DPLUTOVG_BUILD_STATIC -DPLUTOVG_DISABLE_FONT_FACE_CACHE_LOAD
  -I"$DEPS/lunasvg/plutovg/include" -I"$DEPS/lunasvg/plutovg/source"
)

compile_cpp() {
  em++ "${CXXFLAGS[@]}" -c "$1" -o "$2"
}
compile_c() {
  emcc "${CFLAGS[@]}" -c "$1" -o "$2"
}

SHARED_OBJS=()
for file in "$DEPS"/Clipper2/CPP/Clipper2Lib/src/*.cpp; do
  obj="$BUILD/obj/clipper_$(basename "$file" .cpp).o"
  compile_cpp "$file" "$obj"
  SHARED_OBJS+=("$obj")
done
for file in "$DEPS"/lunasvg/source/*.cpp; do
  obj="$BUILD/obj/lunasvg_$(basename "$file" .cpp).o"
  compile_cpp "$file" "$obj"
  SHARED_OBJS+=("$obj")
done
for file in "$DEPS"/lunasvg/plutovg/source/*.c; do
  obj="$BUILD/obj/plutovg_$(basename "$file" .c).o"
  compile_c "$file" "$obj"
  SHARED_OBJS+=("$obj")
done

CORE_OBJS=()
for name in bindings coordinate_projection geometry_kernel paint_command result stroke_expander; do
  obj="$BUILD/obj/core_$name.o"
  compile_cpp "$SOURCE/src/$name.cpp" "$obj"
  CORE_OBJS+=("$obj")
done
em++ "${SHARED_OBJS[@]}" "${CORE_OBJS[@]}" \
  -O3 -g0 -fwasm-exceptions -sSUPPORT_LONGJMP -sWASM_BIGINT \
  -sSIDE_MODULE=1 -shared -o "$OUT_DIR/_lumina_svg_core.so"

COMPENSATION_OBJS=()
obj="$BUILD/obj/compensation.o"
compile_cpp "$SOURCE/src/hole_compensation.cpp" "$obj"
COMPENSATION_OBJS+=("$obj")
em++ "${SHARED_OBJS[@]}" "${COMPENSATION_OBJS[@]}" \
  -O3 -g0 -fwasm-exceptions -sSUPPORT_LONGJMP -sWASM_BIGINT \
  -sSIDE_MODULE=1 -shared -o "$OUT_DIR/_lumina_svg_compensation.so"

python3 - "$SOURCE" "$OUT_DIR" "$VERSION" "$SOURCE_REVISION" "$WHEEL" <<'PY'
import base64
import csv
import hashlib
import io
import json
import sys
import zipfile
from pathlib import Path

source = Path(sys.argv[1])
out_dir = Path(sys.argv[2])
version = sys.argv[3]
source_revision = sys.argv[4]
wheel_name = sys.argv[5]
dist_info = f"lumina_svg_core-{version}.dist-info"
tag = "cp313-cp313-pyodide_2025_0_wasm32"


def record_hash(data: bytes) -> str:
    digest = hashlib.sha256(data).digest()
    return "sha256=" + base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


files = [
    ("lumina_svg_core/__init__.py", (source / "python/lumina_svg_core/__init__.py").read_bytes()),
    ("lumina_svg_core/_lumina_svg_core.so", (out_dir / "_lumina_svg_core.so").read_bytes()),
    ("lumina_svg_core/_lumina_svg_compensation.so", (out_dir / "_lumina_svg_compensation.so").read_bytes()),
    ("lumina_svg_core/LICENSE", (source / "LICENSE").read_bytes()),
    ("lumina_svg_core/THIRD_PARTY_NOTICES.md", (source / "THIRD_PARTY_NOTICES.md").read_bytes()),
]
for path in sorted((source / "THIRD_PARTY_LICENSES").glob("*")):
    files.append((f"lumina_svg_core/THIRD_PARTY_LICENSES/{path.name}", path.read_bytes()))
files.append((
    "lumina_svg_core/_build_info.json",
    (json.dumps({
        "version": version,
        "source_revision": source_revision,
        "source_dirty": False,
        "build": "manual-emscripten-side-module",
        "pyodide": "0.28.0",
        "python": "3.13.2",
    }, indent=2) + "\n").encode(),
))
files.append((f"{dist_info}/METADATA", f"""Metadata-Version: 2.4
Name: lumina-svg-core
Version: {version}
Summary: Print-oriented native SVG geometry analysis
Author: Lumina Layer Studio
License-Expression: Apache-2.0
License-File: LICENSE
License-File: THIRD_PARTY_NOTICES.md
Requires-Python: >=3.13
Requires-Dist: numpy>=2.0,<3
Classifier: Development Status :: 3 - Alpha
Classifier: Programming Language :: C++
Classifier: Programming Language :: Python :: 3.13
""".encode()))
files.append((f"{dist_info}/WHEEL", f"""Wheel-Version: 1.0
Generator: lumina-svg-core manual Emscripten side-module
Root-Is-Purelib: false
Tag: {tag}
""".encode()))
rows = [(name, record_hash(data), str(len(data))) for name, data in files]
rows.append((f"{dist_info}/RECORD", "", ""))
record = io.StringIO()
csv.writer(record, lineterminator="\n").writerows(rows)
files.append((f"{dist_info}/RECORD", record.getvalue().encode()))
output = out_dir / wheel_name
with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for name, data in files:
        info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
        info.external_attr = 0o644 << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        archive.writestr(info, data)
print(output)
print(f"{output.stat().st_size} bytes")
print(hashlib.sha256(output.read_bytes()).hexdigest())
PY
