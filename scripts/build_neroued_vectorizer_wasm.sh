#!/usr/bin/env bash
# Build neroued_vectorizer 0.2.0 as a Pyodide 0.28 wasm32 side module.
#
# The Python package and its API are unchanged. The extension statically links
# OpenCV 4.9.0 (core/imgproc/imgcodecs), potrace 1.16, Clipper2, spdlog and the
# image codecs; no second vectorizer is added.
#
# Required environment:
#   EMSDK_DIR          Emscripten 4.0.9 checkout (source emsdk_env.sh)
#   PYODIDE_ROOT       Pyodide 0.28 xbuildenv pyodide-root
#   PYODIDE_RUNTIME    Pyodide 0.28 package directory containing
#                      numpy-2.2.5-*.whl
#
# Optional:
#   OUT_DIR            default: dist/vectorizer-wasm
#   WORK_DIR           default: ${TMPDIR:-/tmp}/lumina-vectorizer-wasm
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${OUT_DIR:-$ROOT/dist/vectorizer-wasm}"
WORK_DIR="${WORK_DIR:-${TMPDIR:-/tmp}/lumina-vectorizer-wasm}"
NV_VERSION=0.2.0
OPENCV_VERSION=4.9.0
POTRACE_VERSION=1.16
ZLIB_VERSION=1.3.1
TAG=cp313-cp313-pyodide_2025_0_wasm32
WHEEL="neroued_vectorizer-${NV_VERSION}-${TAG}.whl"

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

NV_SRC="$WORK_DIR/src/neroued_vectorizer-${NV_VERSION}"
if [[ ! -d "$NV_SRC" ]]; then
  curl -fL --retry 3 -o "$WORK_DIR/src/neroued_vectorizer-${NV_VERSION}.tar.gz" \
    "https://files.pythonhosted.org/packages/source/n/neroued_vectorizer/neroued_vectorizer-${NV_VERSION}.tar.gz"
  mkdir -p "$NV_SRC"
  tar xf "$WORK_DIR/src/neroued_vectorizer-${NV_VERSION}.tar.gz" -C "$NV_SRC" --strip-components=1
fi
if [[ ! -d "$WORK_DIR/src/opencv-${OPENCV_VERSION}" ]]; then
  curl -fL --retry 3 -o "$WORK_DIR/src/opencv-${OPENCV_VERSION}.tar.gz" \
    "https://github.com/opencv/opencv/archive/refs/tags/${OPENCV_VERSION}.tar.gz"
  mkdir -p "$WORK_DIR/src/opencv-${OPENCV_VERSION}"
  tar xf "$WORK_DIR/src/opencv-${OPENCV_VERSION}.tar.gz" -C "$WORK_DIR/src/opencv-${OPENCV_VERSION}" --strip-components=1
fi
if [[ ! -d "$WORK_DIR/src/potrace-${POTRACE_VERSION}" ]]; then
  curl -fL --retry 3 -o "$WORK_DIR/src/potrace-${POTRACE_VERSION}.tar.gz" \
    "https://potrace.sourceforge.net/download/1.16/potrace-1.16.tar.gz"
  mkdir -p "$WORK_DIR/src/potrace-${POTRACE_VERSION}"
  tar xf "$WORK_DIR/src/potrace-${POTRACE_VERSION}.tar.gz" -C "$WORK_DIR/src/potrace-${POTRACE_VERSION}" --strip-components=1
fi
if [[ ! -d "$WORK_DIR/src/zlib-${ZLIB_VERSION}" ]]; then
  curl -fL --retry 3 -o "$WORK_DIR/src/zlib-${ZLIB_VERSION}.tar.gz" \
    "https://github.com/madler/zlib/archive/refs/tags/v${ZLIB_VERSION}.tar.gz"
  mkdir -p "$WORK_DIR/src/zlib-${ZLIB_VERSION}"
  tar xf "$WORK_DIR/src/zlib-${ZLIB_VERSION}.tar.gz" -C "$WORK_DIR/src/zlib-${ZLIB_VERSION}" --strip-components=1
fi

if [[ ! -x "$WORK_DIR/venv/bin/python" ]]; then
  python3 -m venv "$WORK_DIR/venv"
  "$WORK_DIR/venv/bin/pip" install -q "pybind11==2.13.6"
fi
PYBIND11_INCLUDE="$("$WORK_DIR/venv/bin/python" -c 'import pybind11; print(pybind11.get_include())')"

# --------------------------------------------------------------- OpenCV -----
if [[ ! -f "$WORK_DIR/build/opencv/install/lib/libopencv_core.a" ]]; then
  emcmake cmake -S "$WORK_DIR/src/opencv-${OPENCV_VERSION}" -B "$WORK_DIR/build/opencv" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_C_FLAGS='-fwasm-exceptions' -DCMAKE_CXX_FLAGS='-fwasm-exceptions' \
    -DBUILD_LIST=core,imgproc,imgcodecs -DBUILD_SHARED_LIBS=OFF \
    -DBUILD_TESTS=OFF -DBUILD_PERF_TESTS=OFF -DBUILD_EXAMPLES=OFF -DBUILD_opencv_apps=OFF \
    -DBUILD_opencv_python3=OFF -DBUILD_JAVA=OFF -DBUILD_OBJC=OFF \
    -DWITH_OPENCL=OFF -DWITH_OPENMP=OFF -DWITH_TBB=OFF -DWITH_IPP=OFF -DWITH_ITT=OFF -DWITH_EIGEN=OFF \
    -DWITH_PTHREADS_PF=OFF -DWITH_SIMD=OFF -DWITH_LAPACK=OFF -DWITH_PROTOBUF=OFF -DWITH_QUIRC=OFF \
    -DWITH_JPEG=ON -DWITH_PNG=ON -DWITH_TIFF=OFF -DWITH_WEBP=OFF -DWITH_OPENEXR=OFF \
    -DWITH_IMGCODEC_HDR=OFF -DWITH_IMGCODEC_SUNRASTER=OFF -DWITH_IMGCODEC_PXM=OFF -DWITH_IMGCODEC_PFM=OFF \
    -DWITH_ADE=OFF -DWITH_FFMPEG=OFF -DWITH_GSTREAMER=OFF -DWITH_V4L=OFF -DWITH_GTK=OFF \
    -DOPENCV_GENERATE_PKGCONFIG=OFF -DOPENCV_ENABLE_NONFREE=OFF -DCV_ENABLE_INTRINSICS=OFF
  cmake --build "$WORK_DIR/build/opencv" -j"$(nproc)"
  cmake --install "$WORK_DIR/build/opencv"
fi
CV="$WORK_DIR/build/opencv/install"
CV3="$WORK_DIR/build/opencv/3rdparty/lib"

# --------------------------------------------------------------- potrace ----
POT_BUILD="$WORK_DIR/build/potrace"
if [[ ! -f "$POT_BUILD/src/.libs/libpotrace.a" ]]; then
  mkdir -p "$POT_BUILD"
  (cd "$POT_BUILD" && emconfigure "$WORK_DIR/src/potrace-${POTRACE_VERSION}/configure" \
    --disable-shared --enable-static CFLAGS='-O2 -fPIC -fvisibility=hidden' \
    && emmake make -j"$(nproc)")
fi

# ------------------------------------------------------------------ zlib ----
ZLIB_BUILD="$WORK_DIR/build/zlib"
if [[ ! -f "$ZLIB_BUILD/libz.a" ]]; then
  mkdir -p "$ZLIB_BUILD"
  (cd "$ZLIB_BUILD" && emconfigure "$WORK_DIR/src/zlib-${ZLIB_VERSION}/configure" --static \
    && emmake make -j"$(nproc)" CFLAGS='-O2 -fPIC -fvisibility=hidden')
fi

# -------------------------------------------------------------- vectorizer --
OBJ="$WORK_DIR/build/obj"
rm -rf "$OBJ"
mkdir -p "$OBJ"
CXXFLAGS=(
  -O3 -g0 -std=c++20 -fPIC -fvisibility=hidden -fvisibility-inlines-hidden
  -fwasm-exceptions -sSUPPORT_LONGJMP -DNDEBUG -DFMT_CONSTEVAL=
  -DNV_HAS_POTRACE=1
  -I"$NV_SRC/include" -I"$NV_SRC/src" -I"$NV_SRC/3rdparty"
  -I"$NV_SRC/3rdparty/spdlog/include"
  -I"$NV_SRC/3rdparty/clipper2/CPP/Clipper2Lib/include"
  -I"$CV/include/opencv4" -I"$WORK_DIR/src/potrace-${POTRACE_VERSION}/src"
)
pids=()
for file in "$NV_SRC"/src/*.cpp "$NV_SRC"/src/*/*.cpp; do
  rel=${file#"$NV_SRC"/src/}
  em++ "${CXXFLAGS[@]}" -c "$file" -o "$OBJ/${rel//\//_}.o" &
  pids+=($!)
done
for file in "$NV_SRC"/3rdparty/clipper2/CPP/Clipper2Lib/src/*.cpp; do
  em++ "${CXXFLAGS[@]}" -c "$file" -o "$OBJ/clipper_$(basename "$file" .cpp).o" &
  pids+=($!)
done
em++ "${CXXFLAGS[@]}" -c "$NV_SRC/3rdparty/nanosvg/nanosvg_impl.cpp" -o "$OBJ/nanosvg_impl.o" &
pids+=($!)
em++ "${CXXFLAGS[@]}" \
  -I"$PYINC" -I"$WORK_DIR/numpy/numpy/_core/include" -I"$PYBIND11_INCLUDE" \
  -c "$NV_SRC/python/bindings.cpp" -o "$OBJ/bindings.o" &
pids+=($!)
for pid in "${pids[@]}"; do wait "$pid"; done

em++ "$OBJ"/*.o \
  -O3 -g0 -fwasm-exceptions -sSUPPORT_LONGJMP -sWASM_BIGINT -sSIDE_MODULE=1 -shared \
  "$CV/lib/libopencv_imgcodecs.a" "$CV/lib/libopencv_imgproc.a" "$CV/lib/libopencv_core.a" \
  "$CV3/liblibjpeg-turbo.a" "$CV3/liblibpng.a" "$CV3/liblibopenjp2.a" \
  "$POT_BUILD/src/.libs/libpotrace.a" "$ZLIB_BUILD/libz.a" \
  -o "$WORK_DIR/build/_core.so"

# ---------------------------------------------------------------- wheel -----
WHEEL_ROOT="$WORK_DIR/wheel"
rm -rf "$WHEEL_ROOT"
mkdir -p "$WHEEL_ROOT/neroued_vectorizer" "$WHEEL_ROOT/neroued_vectorizer-${NV_VERSION}.dist-info"
cp "$NV_SRC/python/neroued_vectorizer/__init__.py" \
  "$NV_SRC/python/neroued_vectorizer/_core.pyi" \
  "$NV_SRC/python/neroued_vectorizer/py.typed" "$WHEEL_ROOT/neroued_vectorizer/"
cp "$WORK_DIR/build/_core.so" "$WHEEL_ROOT/neroued_vectorizer/"
cp "$NV_SRC/LICENSE" "$WHEEL_ROOT/neroued_vectorizer-${NV_VERSION}.dist-info/LICENSE"
cat > "$WHEEL_ROOT/neroued_vectorizer-${NV_VERSION}.dist-info/METADATA" <<EOF
Metadata-Version: 2.4
Name: neroued-vectorizer
Version: ${NV_VERSION}
Summary: High-quality raster-to-SVG vectorization
Author: neroued
License-Expression: GPL-3.0-or-later
License-File: LICENSE
Requires-Python: >=3.10
Requires-Dist: numpy>=1.21
Classifier: Programming Language :: C++
Classifier: Programming Language :: Python :: 3.13

EOF
cat > "$WHEEL_ROOT/neroued_vectorizer-${NV_VERSION}.dist-info/WHEEL" <<EOF
Wheel-Version: 1.0
Generator: lumina-neroued-vectorizer manual Emscripten side-module
Root-Is-Purelib: false
Tag: ${TAG}
EOF

python3 - "$WHEEL_ROOT" "$OUT_DIR/$WHEEL" <<'PY'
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
