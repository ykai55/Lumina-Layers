#!/usr/bin/env bash
# Build rawpy 0.28.0 / LibRaw 0.22.2 as a Pyodide 0.28 wasm32 side module.
#
# The Python package is unchanged. LibRaw is built as a PIC static library and
# statically linked into a single _rawpy.so; there is no shared libraw in the
# wheel and no Python-side RAW implementation.
#
# Required environment:
#   EMSDK_DIR          Emscripten 4.0.9 checkout (source emsdk_env.sh)
#   PYODIDE_ROOT       Pyodide 0.28 xbuildenv pyodide-root
#   PYODIDE_RUNTIME    Pyodide 0.28 package directory containing
#                      numpy-2.2.5-*.whl
#
# Optional:
#   OUT_DIR            default: dist/rawpy-wasm
#   WORK_DIR           default: ${TMPDIR:-/tmp}/lumina-rawpy-wasm
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${OUT_DIR:-$ROOT/dist/rawpy-wasm}"
WORK_DIR="${WORK_DIR:-${TMPDIR:-/tmp}/lumina-rawpy-wasm}"
RAWPY_VERSION=0.28.0
TAG=cp313-cp313-pyodide_2025_0_wasm32
WHEEL="rawpy-${RAWPY_VERSION}-${TAG}.whl"

if [[ -z "${EMSDK_DIR:-}" || ! -f "$EMSDK_DIR/emsdk_env.sh" ]]; then
  echo "EMSDK_DIR must point to the Emscripten 4.0.9 emsdk checkout" >&2
  exit 1
fi
if [[ -z "${PYODIDE_ROOT:-}" || ! -d "$PYODIDE_ROOT/cpython/installs" ]]; then
  echo "PYODIDE_ROOT must point to the Pyodide 0.28 xbuildenv pyodide-root" >&2
  exit 1
fi
if [[ -z "${PYODIDE_RUNTIME:-}" || ! -d "$PYODIDE_RUNTIME" ]]; then
  echo "PYODIDE_RUNTIME must point to the vendored Pyodide 0.28 package directory" >&2
  exit 1
fi

PYINC="$(find "$PYODIDE_ROOT/cpython/installs" -maxdepth 3 -type d -name 'python3.13' | head -1)"
NUMPY_WHEEL="$(find "$PYODIDE_RUNTIME" -maxdepth 1 -name 'numpy-2.2.5-*.whl' | head -1)"
if [[ -z "$PYINC" || -z "$NUMPY_WHEEL" ]]; then
  echo "Pyodide CPython 3.13 headers and numpy-2.2.5 must be available" >&2
  exit 1
fi

# shellcheck disable=SC1091
source "$EMSDK_DIR/emsdk_env.sh" >/dev/null
em++ --version | head -1
mkdir -p "$WORK_DIR/src" "$WORK_DIR/build" "$WORK_DIR/venv" "$WORK_DIR/numpy" "$OUT_DIR"
if [[ ! -d "$WORK_DIR/numpy/numpy/_core/include" ]]; then
  unzip -q -o "$NUMPY_WHEEL" -d "$WORK_DIR/numpy"
fi

SRC="$WORK_DIR/src/rawpy-${RAWPY_VERSION}"
if [[ ! -d "$SRC" ]]; then
  curl -fL --retry 3 -o "$WORK_DIR/src/rawpy-${RAWPY_VERSION}.tar.gz" \
    "https://files.pythonhosted.org/packages/source/r/rawpy/rawpy-${RAWPY_VERSION}.tar.gz"
  mkdir -p "$SRC"
  tar xf "$WORK_DIR/src/rawpy-${RAWPY_VERSION}.tar.gz" -C "$SRC" --strip-components=1
fi

# Cython is run with the same NumPy .pxd version that Pyodide imports.
if [[ ! -x "$WORK_DIR/venv/bin/cython" ]]; then
  python3 -m venv "$WORK_DIR/venv"
  "$WORK_DIR/venv/bin/pip" install -q "Cython==3.0.12" "numpy==2.2.5"
fi

# ---------------------------------------------------------------- LibRaw ----
if [[ ! -f "$WORK_DIR/build/libraw/libraw_r.a" ]]; then
  rm -rf "$WORK_DIR/build/libraw"
  emcmake cmake -S "$SRC/external/LibRaw-cmake" -B "$WORK_DIR/build/libraw" -G Ninja \
    -DLIBRAW_PATH="$SRC/external/LibRaw" \
    -DBUILD_SHARED_LIBS=OFF \
    -DENABLE_OPENMP=OFF -DENABLE_LCMS=OFF -DENABLE_JASPER=OFF \
    -DENABLE_EXAMPLES=OFF -DENABLE_RAWSPEED=OFF \
    -DENABLE_X3FTOOLS=OFF -DENABLE_6BY9RPI=OFF \
    -DMATH_LIBRARY=m \
    -DCMAKE_DISABLE_FIND_PACKAGE_JPEG=ON \
    -DCMAKE_DISABLE_FIND_PACKAGE_ZLIB=ON \
    -DCMAKE_BUILD_TYPE=Release
  cmake --build "$WORK_DIR/build/libraw" -j"$(nproc)"
fi

# ---------------------------------------------------------------- rawpy -----
"$WORK_DIR/venv/bin/cython" --cplus -3 "$SRC/rawpy/_rawpy.pyx" \
  -o "$WORK_DIR/build/_rawpy.cpp"
em++ -O3 -g0 -std=c++17 -fPIC -fwasm-exceptions -sSUPPORT_LONGJMP -DNDEBUG \
  -D_HAS_LIBRAW_CONFIG_H=1 \
  -I"$PYINC" -I"$WORK_DIR/numpy/numpy/_core/include" \
  -I"$SRC/rawpy" -I"$SRC/external/LibRaw" \
  -I"$SRC/external/LibRaw/libraw" -I"$WORK_DIR/build/libraw" \
  -c "$WORK_DIR/build/_rawpy.cpp" -o "$WORK_DIR/build/_rawpy.o"
em++ "$WORK_DIR/build/_rawpy.o" "$WORK_DIR/build/libraw/libraw_r.a" \
  -O3 -g0 -fwasm-exceptions -sSUPPORT_LONGJMP -sWASM_BIGINT -sSIDE_MODULE=1 -shared \
  -o "$WORK_DIR/build/_rawpy.so"

# ---------------------------------------------------------------- wheel -----
mkdir -p "$WORK_DIR/wheel/rawpy"
cp "$SRC/rawpy/__init__.py" "$SRC/rawpy/enhance.py" "$SRC/rawpy/_rawpy.pyi" \
  "$SRC/rawpy/py.typed" "$SRC/rawpy/_version.py" "$WORK_DIR/wheel/rawpy/"
cp "$WORK_DIR/build/_rawpy.so" "$WORK_DIR/wheel/rawpy/"
mkdir -p "$WORK_DIR/wheel/rawpy-${RAWPY_VERSION}.dist-info"
cp "$SRC/LICENSE" "$WORK_DIR/wheel/rawpy-${RAWPY_VERSION}.dist-info/LICENSE"
cp "$SRC/LICENSE.LibRaw" "$WORK_DIR/wheel/rawpy-${RAWPY_VERSION}.dist-info/LICENSE.LibRaw"
cat > "$WORK_DIR/wheel/rawpy-${RAWPY_VERSION}.dist-info/METADATA" <<EOF
Metadata-Version: 2.4
Name: rawpy
Version: ${RAWPY_VERSION}
Summary: RAW image processing for Python, a wrapper for libraw
Author: Maik Riechert
License-Expression: MIT
License-File: LICENSE
License-File: LICENSE.LibRaw
Requires-Python: >=3.11
Requires-Dist: numpy>=1.26.0
Classifier: Programming Language :: Cython
Classifier: Programming Language :: Python :: 3.13

EOF
cat > "$WORK_DIR/wheel/rawpy-${RAWPY_VERSION}.dist-info/WHEEL" <<EOF
Wheel-Version: 1.0
Generator: lumina-rawpy manual Emscripten side-module
Root-Is-Purelib: false
Tag: ${TAG}
EOF

python3 - "$WORK_DIR/wheel" "$OUT_DIR/$WHEEL" <<'PY'
from __future__ import annotations
import base64
import hashlib
import sys
import zipfile
from pathlib import Path

root = Path(sys.argv[1])
out = Path(sys.argv[2])
files = []
for path in sorted(root.rglob("*")):
    if path.is_file():
        files.append((path.relative_to(root).as_posix(), path.read_bytes()))
dist_info = next(name for name, _ in files if name.endswith(".dist-info/METADATA"))
dist_info = dist_info.split("/", 1)[0]
record = []
for name, data in files:
    digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
    record.append(f"{name},sha256={digest},{len(data)}")
record.append(f"{dist_info}/RECORD,,")
files.append((f"{dist_info}/RECORD", ("\n".join(record) + "\n").encode()))
out.parent.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for name, data in files:
        info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
        info.external_attr = 0o644 << 16
        archive.writestr(info, data)
print(out)
PY

sha256sum "$OUT_DIR/$WHEEL"
