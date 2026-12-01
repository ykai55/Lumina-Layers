#!/usr/bin/env bash
# Build the vector/SVG Pyodide wheels used by the generic browser-local bridge.
#
# Produces:
#   mapbox_earcut-2.1.0-cp313-cp313-pyodide_2025_0_wasm32.whl
#   manifold3d-3.5.5-cp313-cp313-pyodide_2025_0_wasm32.whl
#   shapely-2.2.0-cp313-cp313-pyodide_2025_0_wasm32.whl
#   resvg_py-0.5.0-cp313-cp313-pyodide_2025_0_wasm32.whl
#
# Required environment:
#   EMSDK_DIR          Emscripten 4.0.9 checkout (source emsdk_env.sh)
#   PYODIDE_ROOT       Pyodide 0.28 xbuildenv pyodide-root
#   RUSTUP_TOOLCHAIN   default: nightly-2025-02-01 (Pyodide 0.28 ABI)
#   PYODIDE_RUNTIME    Pyodide 0.28 runtime directory containing
#                      numpy-2.2.5-*.whl and geos-3.12.1.zip
#
# Optional:
#   OUT_DIR            default: dist/vector-wasm
#   WORK_DIR           default: ${TMPDIR:-/tmp}/lumina-vector-wasm
#   VENDOR_DIR         copy wheels to integration-app/.../vendor when set
#
# The script downloads pinned upstream sources and applies only the
# cross-compilation edits recorded in docs/local-backend-bridge.md.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${OUT_DIR:-$ROOT/dist/vector-wasm}"
WORK_DIR="${WORK_DIR:-${TMPDIR:-/tmp}/lumina-vector-wasm}"
RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-nightly-2025-02-01}"
PYODIDE_RUNTIME="${PYODIDE_RUNTIME:-}"
TAG=cp313-cp313-pyodide_2025_0_wasm32
NANOBIND_VERSION=2.12.0
EARCUT_VERSION=2.1.0
MANIFOLD_VERSION=3.5.5
SHAPELY_VERSION=2.2.0
RESVG_VERSION=0.5.0
GEOS_VERSION=3.12.1

if [[ -z "${EMSDK_DIR:-}" || ! -f "$EMSDK_DIR/emsdk_env.sh" ]]; then
  echo "EMSDK_DIR must point to the Emscripten 4.0.9 emsdk checkout" >&2
  exit 1
fi
if [[ -z "${PYODIDE_ROOT:-}" || ! -d "$PYODIDE_ROOT/cpython/installs" ]]; then
  echo "PYODIDE_ROOT must point to the Pyodide 0.28 xbuildenv pyodide-root" >&2
  exit 1
fi
if [[ -z "$PYODIDE_RUNTIME" || ! -d "$PYODIDE_RUNTIME" ]]; then
  echo "PYODIDE_RUNTIME must point to the vendored Pyodide 0.28 package directory" >&2
  exit 1
fi

PYINC="$(find "$PYODIDE_ROOT/cpython/installs" -maxdepth 3 -type d -name 'python3.13' | head -1)"
if [[ -z "$PYINC" ]]; then
  echo "Pyodide CPython 3.13 headers not found under $PYODIDE_ROOT" >&2
  exit 1
fi
NUMPY_WHEEL="$(find "$PYODIDE_RUNTIME" -maxdepth 1 -name 'numpy-2.2.5-*.whl' | head -1)"
GEOS_ZIP="$(find "$PYODIDE_RUNTIME" -maxdepth 1 -name 'geos-3.12.1.zip' | head -1)"
if [[ -z "$NUMPY_WHEEL" || -z "$GEOS_ZIP" ]]; then
  echo "numpy-2.2.5 and geos-3.12.1 must be vendored in $PYODIDE_RUNTIME" >&2
  exit 1
fi

# shellcheck disable=SC1091
source "$EMSDK_DIR/emsdk_env.sh" >/dev/null
em++ --version | head -1
mkdir -p "$WORK_DIR/src" "$WORK_DIR/build" "$WORK_DIR/venv" "$OUT_DIR"

fetch() {
  local url="$1" name="$2"
  if [[ ! -f "$WORK_DIR/src/$name" ]]; then
    curl -fL --retry 3 -o "$WORK_DIR/src/$name" "$url"
  fi
}

fetch "https://files.pythonhosted.org/packages/source/m/mapbox_earcut/mapbox_earcut-${EARCUT_VERSION}.tar.gz" "mapbox_earcut-${EARCUT_VERSION}.tar.gz"
fetch "https://files.pythonhosted.org/packages/source/m/manifold3d/manifold3d-${MANIFOLD_VERSION}.tar.gz" "manifold3d-${MANIFOLD_VERSION}.tar.gz"
fetch "https://files.pythonhosted.org/packages/source/s/shapely/shapely-${SHAPELY_VERSION}.tar.gz" "shapely-${SHAPELY_VERSION}.tar.gz"
fetch "https://files.pythonhosted.org/packages/source/r/resvg_py/resvg_py-${RESVG_VERSION}.tar.gz" "resvg_py-${RESVG_VERSION}.tar.gz"
fetch "https://files.pythonhosted.org/packages/source/n/nanobind/nanobind-${NANOBIND_VERSION}.tar.gz" "nanobind-${NANOBIND_VERSION}.tar.gz"
fetch "https://download.osgeo.org/geos/geos-${GEOS_VERSION}.tar.bz2" "geos-${GEOS_VERSION}.tar.bz2"
fetch "https://cdn.jsdelivr.net/pyodide/v0.28.0/full/geos-3.12.1.zip" "geos-runtime-3.12.1.zip"

for archive in "$WORK_DIR"/src/*.tar.gz "$WORK_DIR"/src/*.tar.bz2; do
  name="$(basename "$archive")"
  dir="${name%.tar.gz}"; dir="${dir%.tar.bz2}"
  if [[ ! -d "$WORK_DIR/src/$dir" ]]; then
    mkdir -p "$WORK_DIR/src/$dir"
    tar xf "$archive" -C "$WORK_DIR/src/$dir" --strip-components=1
  fi
done
if [[ ! -d "$WORK_DIR/src/geos-runtime" ]]; then
  mkdir -p "$WORK_DIR/src/geos-runtime"
  unzip -q "$WORK_DIR/src/geos-runtime-3.12.1.zip" -d "$WORK_DIR/src/geos-runtime"
fi
unzip -q -o "$NUMPY_WHEEL" -d "$WORK_DIR/src/numpy-runtime"

# Hugging Face style venv for host build tools.
if [[ ! -x "$WORK_DIR/venv/bin/maturin" ]]; then
  python3 -m venv "$WORK_DIR/venv"
  "$WORK_DIR/venv/bin/pip" install -q "maturin==1.10.2" "Cython==3.0.12" "numpy"
fi

# ---------------------------------------------------------------- earcut ----
mkdir -p "$WORK_DIR/build/earcut"
EAR="$WORK_DIR/src/mapbox_earcut-${EARCUT_VERSION}"
NB="$WORK_DIR/src/nanobind-${NANOBIND_VERSION}"
CFLAGS=(-O3 -g0 -std=c++17 -fPIC -fwasm-exceptions -sSUPPORT_LONGJMP
  -DNDEBUG -DPy_LIMITED_API=0x030C0000 -DNB_STATIC
  -I"$PYINC" -I"$NB/include" -I"$NB/ext/robin_map/include" -I"$EAR/include")
em++ "${CFLAGS[@]}" -c "$EAR/src/main.cpp" -o "$WORK_DIR/build/earcut/main.o"
em++ "${CFLAGS[@]}" -c "$NB/src/nb_combined.cpp" -o "$WORK_DIR/build/earcut/nb_combined.o"
em++ "$WORK_DIR/build/earcut/main.o" "$WORK_DIR/build/earcut/nb_combined.o" \
  -O3 -g0 -fwasm-exceptions -sSUPPORT_LONGJMP -sWASM_BIGINT -sSIDE_MODULE=1 -shared \
  -o "$WORK_DIR/build/earcut/_core.so"

# -------------------------------------------------------------- manifold ----
MAN="$WORK_DIR/src/manifold3d-${MANIFOLD_VERSION}"
mkdir -p "$WORK_DIR/build/manifold"
emcmake cmake -S "$MAN" -B "$WORK_DIR/build/manifold" -G Ninja \
  -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
  -DMANIFOLD_TEST=OFF -DMANIFOLD_PYBIND=OFF -DMANIFOLD_CBIND=OFF \
  -DMANIFOLD_JSBIND=OFF -DMANIFOLD_PAR=OFF -DMANIFOLD_CROSS_SECTION=ON \
  -DMANIFOLD_USE_BUILTIN_CLIPPER2=ON -DMANIFOLD_DOWNLOADS=ON \
  -DCMAKE_CXX_FLAGS="-O3 -fwasm-exceptions -fPIC" \
  -DCMAKE_C_FLAGS="-O3 -fwasm-exceptions -fPIC" >/dev/null
cmake --build "$WORK_DIR/build/manifold" --target manifold -j "$(nproc)" >/dev/null
mkdir -p "$WORK_DIR/build/manifold-python" "$WORK_DIR/build/manifold/bindings/python"
(
  cd "$WORK_DIR/build/manifold/bindings/python"
  python3 "$MAN/bindings/python/gen_docs.py" >/dev/null
)
MF=(-O3 -g0 -std=c++17 -fPIC -fwasm-exceptions -sSUPPORT_LONGJMP -DNDEBUG
  -Wno-c++11-narrowing -DPy_LIMITED_API=0x030C0000 -DNB_STATIC
  -DMODULE_NAME=manifold3d -DMANIFOLD_PAR=-1 -DMANIFOLD_CROSS_SECTION
  -I"$PYINC" -I"$NB/include" -I"$NB/ext/robin_map/include"
  -I"$MAN/include" -I"$WORK_DIR/build/manifold/include"
  -I"$WORK_DIR/build/manifold/bindings/python")
em++ "${MF[@]}" -c "$MAN/bindings/python/manifold3d.cpp" -o "$WORK_DIR/build/manifold-python/manifold3d.o"
em++ -O3 -g0 -std=c++17 -fPIC -fwasm-exceptions -sSUPPORT_LONGJMP -DNDEBUG \
  -DPy_LIMITED_API=0x030C0000 -DNB_STATIC \
  -I"$PYINC" -I"$NB/include" -I"$NB/ext/robin_map/include" \
  -c "$NB/src/nb_combined.cpp" -o "$WORK_DIR/build/manifold-python/nb_combined.o"
em++ "$WORK_DIR/build/manifold-python/manifold3d.o" "$WORK_DIR/build/manifold-python/nb_combined.o" \
  "$WORK_DIR/build/manifold/src/libmanifold.a" \
  "$WORK_DIR/build/manifold/_deps/clipper2-build/libClipper2.a" \
  -O3 -g0 -fwasm-exceptions -sSUPPORT_LONGJMP -sWASM_BIGINT -sSIDE_MODULE=1 -shared \
  -o "$WORK_DIR/build/manifold-python/manifold3d.so"

# --------------------------------------------------------------- shapely ----
SHA="$WORK_DIR/src/shapely-${SHAPELY_VERSION}"
GEOSSRC="$WORK_DIR/src/geos-${GEOS_VERSION}"
GEOSPREFIX="$WORK_DIR/build/geos-prefix"
rm -rf "$GEOSPREFIX"
mkdir -p "$GEOSPREFIX/include" "$GEOSPREFIX/lib" "$GEOSPREFIX/bin" "$GEOSPREFIX/lib/pkgconfig"
cp -a "$GEOSSRC/include/geos" "$GEOSPREFIX/include/"
cp "$GEOSSRC/include/geos.h" "$GEOSPREFIX/include/" 2>/dev/null || true
cp "$WORK_DIR/src/geos-runtime/libgeos.so" "$GEOSPREFIX/lib/"
cp "$WORK_DIR/src/geos-runtime/libgeos_c.so" "$GEOSPREFIX/lib/"
python3 - "$GEOSSRC" "$GEOSPREFIX" <<'PY'
from pathlib import Path
import sys
src, out = Path(sys.argv[1]), Path(sys.argv[2])
values = {
    "VERSION_MAJOR": "3", "VERSION_MINOR": "12", "VERSION_PATCH": "1",
    "VERSION": "3.12.1", "JTS_PORT": "1.18.0",
    "CAPI_VERSION_MAJOR": "1", "CAPI_VERSION_MINOR": "18",
    "CAPI_VERSION_PATCH": "1", "CAPI_VERSION": "1.18.1",
}
for source, target in [
    ("capi/geos_c.h.in", "include/geos_c.h"),
    ("include/geos/version.h.in", "include/geos/version.h"),
]:
    text = (src / source).read_text()
    for key, value in values.items():
        text = text.replace("@" + key + "@", value)
    (out / target).write_text(text)
PY
cat > "$GEOSPREFIX/lib/pkgconfig/geos.pc" <<EOF
prefix=$GEOSPREFIX
includedir=\${prefix}/include
libdir=\${prefix}/lib
Name: GEOS
Description: Geometry Engine, Open Source
Version: ${GEOS_VERSION}
Cflags: -I\${includedir}
Libs: -L\${libdir} -lgeos_c
EOF
mkdir -p "$WORK_DIR/build/shapely/lib" "$WORK_DIR/build/shapely/out"
"$WORK_DIR/venv/bin/cython" -3 --fast-fail \
  "$SHA/src/shapely/_geos.pyx" -o "$WORK_DIR/build/shapely/_geos.c"
"$WORK_DIR/venv/bin/cython" -3 --fast-fail \
  "$SHA/src/shapely/_geometry_helpers.pyx" -o "$WORK_DIR/build/shapely/_geometry_helpers.c"
NPINC="$WORK_DIR/src/numpy-runtime/numpy/_core/include"
DEFS=(
  '-DPyDataType_TYPEOBJ(d)=(((PyArray_Descr *)(d))->typeobj)'
  '-DPyDataType_KIND(d)=(((PyArray_Descr *)(d))->kind)'
  '-DPyDataType_TYPE(d)=(((PyArray_Descr *)(d))->type)'
  '-DPyDataType_BYTEORDER(d)=(((PyArray_Descr *)(d))->byteorder)'
  '-DPyDataType_TYPENUM(d)=(((PyArray_Descr *)(d))->type_num)'
  '-D_PyUFuncObject_GET_ITEM_DATA(u)=((PyUFuncObject *)(u))'
  '-D_PyDatetimeScalarObject_GetValue(o)=(((PyDatetimeScalarObject *)(o))->obval)'
  '-D_PyTimedeltaScalarObject_GetValue(o)=(((PyTimedeltaScalarObject *)(o))->obval)'
  '-D_PyDatetimeScalarObject_GetMetadata(o)=(((PyDatetimeScalarObject *)(o))->obmeta)'
)
SCFLAGS=(-O3 -g0 -fPIC -fwasm-exceptions -sSUPPORT_LONGJMP -DNDEBUG
  -DGEOS_USE_ONLY_R_API -DNPY_NO_DEPRECATED_API=0 "${DEFS[@]}"
  -I"$PYINC" -I"$NPINC" -I"$GEOSPREFIX/include" -I"$SHA/src/shapely/lib")
SLINK=(-O3 -g0 -fwasm-exceptions -sSUPPORT_LONGJMP -sWASM_BIGINT
  -sSIDE_MODULE=1 -shared -L"$GEOSPREFIX/lib" -lgeos_c)
for f in "$SHA"/src/shapely/lib/*.c "$SHA"/src/shapely/lib/lib.c; do
  emcc "${SCFLAGS[@]}" -c "$f" -o "$WORK_DIR/build/shapely/lib/$(basename "$f" .c).o"
done
emcc "$WORK_DIR"/build/shapely/lib/*.o "${SLINK[@]}" \
  -o "$WORK_DIR/build/shapely/out/lib.cpython-313-wasm32-emscripten.so"
emcc "${SCFLAGS[@]}" -c "$WORK_DIR/build/shapely/_geos.c" -o "$WORK_DIR/build/shapely/_geos.o"
emcc "$WORK_DIR/build/shapely/_geos.o" "${SLINK[@]}" \
  -o "$WORK_DIR/build/shapely/out/_geos.cpython-313-wasm32-emscripten.so"
emcc "${SCFLAGS[@]}" -c "$WORK_DIR/build/shapely/_geometry_helpers.c" -o "$WORK_DIR/build/shapely/_geometry_helpers.o"
emcc "$WORK_DIR/build/shapely/_geometry_helpers.o" "${SLINK[@]}" \
  -o "$WORK_DIR/build/shapely/out/_geometry_helpers.cpython-313-wasm32-emscripten.so"
(cd "$SHA" && "$WORK_DIR/venv/bin/python" generate_version.py --outfile _version.py >/dev/null 2>&1 || true)

# ----------------------------------------------------------------- resvg ----
# Pyodide 0.28 pins Rust nightly-2025-02-01; install its Emscripten sysroot
# once for this toolchain.
SYSROOT="$(rustup run "$RUSTUP_TOOLCHAIN" rustc --print sysroot)"
if [[ ! -d "$SYSROOT/lib/rustlib/wasm32-unknown-emscripten" ]]; then
  echo "Installing the Pyodide Rust sysroot into $SYSROOT" >&2
  curl -fL -o "$WORK_DIR/rust-sysroot.tar.bz2" \
    "https://github.com/pyodide/rust-emscripten-wasm-eh-sysroot/releases/download/emcc-4.0.9_nightly-2025-02-01/emcc-4.0.9_nightly-2025-02-01.tar.bz2"
  mkdir -p "$WORK_DIR/rust-sysroot"
  tar xjf "$WORK_DIR/rust-sysroot.tar.bz2" -C "$WORK_DIR/rust-sysroot"
  cp -a "$WORK_DIR/rust-sysroot/wasm32-unknown-emscripten" "$SYSROOT/lib/rustlib/"
fi
RESVG="$WORK_DIR/src/resvg_py-${RESVG_VERSION}"
# Rust 1.86 (the Pyodide 0.28 toolchain) does not accept the let-chains used
# by upstream 0.5.0. These two rewrites are semantically identical.
python3 - "$RESVG" <<'PY'
from pathlib import Path
import sys
root = Path(sys.argv[1])
build = root / "build.rs"
text = build.read_text()
old = '''    while let Some(line) = lines.next() {
        if line.trim() == "name = \\"resvg\\""
            && let Some(version_line) = lines.find(|l| l.trim().starts_with("version"))
        {
            let version = version_line
                .split('=')
                .nth(1)
                .unwrap()
                .trim()
                .trim_matches('"');

            println!("cargo:rustc-env=DEP_RESVG_VERSION={version}");
            break;
        }
    }'''
new = '''    while let Some(line) = lines.next() {
        if line.trim() == "name = \\"resvg\\"" {
            if let Some(version_line) = lines.find(|l| l.trim().starts_with("version")) {
                let version = version_line
                    .split('=')
                    .nth(1)
                    .unwrap()
                    .trim()
                    .trim_matches('"');

                println!("cargo:rustc-env=DEP_RESVG_VERSION={version}");
                break;
            }
        }
    }'''
if old in text:
    build.write_text(text.replace(old, new))
lib = root / "src/rust/lib.rs"
text = lib.read_text()
if "#![feature(let_chains)]" not in text:
    lib.write_text("#![feature(let_chains)]\n" + text)
PY
export CARGO_BUILD_TARGET=wasm32-unknown-emscripten
export CARGO_TARGET_WASM32_UNKNOWN_EMSCRIPTEN_LINKER=emcc
export CARGO_TARGET_WASM32_UNKNOWN_EMSCRIPTEN_RUSTFLAGS="-C link-arg=-sSIDE_MODULE=2 -Z link-native-libraries=yes -Z emscripten-wasm-eh"
export PYO3_CROSS=1 PYO3_CROSS_PYTHON_VERSION=3.13 PYO3_CROSS_INCLUDE_DIR="$PYINC"
export RUSTUP_TOOLCHAIN
(
  cd "$RESVG"
  "$WORK_DIR/venv/bin/maturin" build --release --target wasm32-unknown-emscripten --out "$WORK_DIR/dist"
)

# ---------------------------------------------------------------- package ----
python3 - "$WORK_DIR" "$OUT_DIR" "$TAG" <<'PY'
import base64, csv, hashlib, io, shutil, sys, zipfile
from pathlib import Path

work, out, tag = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]


def digest(data: bytes) -> str:
    return "sha256=" + base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()


def write_wheel(name: str, version: str, files: list[tuple[str, bytes]], metadata: bytes) -> Path:
    dist = f"{name}-{version}.dist-info"
    files = list(files)
    files.append((f"{dist}/METADATA", metadata))
    files.append((f"{dist}/WHEEL", f"Wheel-Version: 1.0\nGenerator: lumina vector WASM build\nRoot-Is-Purelib: false\nTag: {tag}\n".encode()))
    rows = [(path, digest(data), str(len(data))) for path, data in files]
    rows.append((f"{dist}/RECORD", "", ""))
    record = io.StringIO()
    csv.writer(record, lineterminator="\n").writerows(rows)
    files.append((f"{dist}/RECORD", record.getvalue().encode()))
    wheel = out / f"{name}-{version}-{tag}.whl"
    with zipfile.ZipFile(wheel, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path, data in files:
            info = zipfile.ZipInfo(path, date_time=(1980, 1, 1, 0, 0, 0))
            info.external_attr = 0o644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, data)
    print(wheel, wheel.stat().st_size, hashlib.sha256(wheel.read_bytes()).hexdigest())
    return wheel


ear = work / "src/mapbox_earcut-2.1.0"
write_wheel("mapbox_earcut", "2.1.0", [
    ("mapbox_earcut/__init__.py", (ear / "mapbox_earcut/__init__.py").read_bytes()),
    ("mapbox_earcut/_core.so", (work / "build/earcut/_core.so").read_bytes()),
    ("mapbox_earcut/py.typed", b""),
    ("mapbox_earcut-2.1.0.dist-info/licenses/LICENSE.md", (ear / "LICENSE.md").read_bytes()),
], b"Metadata-Version: 2.4\nName: mapbox-earcut\nVersion: 2.1.0\nSummary: Python bindings for the mapbox earcut C++ library\nLicense-Expression: ISC\nRequires-Python: >=3.9\nRequires-Dist: numpy\n")

man = work / "src/manifold3d-3.5.5"
write_wheel("manifold3d", "3.5.5", [
    ("manifold3d.so", (work / "build/manifold-python/manifold3d.so").read_bytes()),
    ("manifold3d-3.5.5.dist-info/licenses/LICENSE", (man / "LICENSE").read_bytes()),
    ("manifold3d-3.5.5.dist-info/licenses/AUTHORS", (man / "AUTHORS").read_bytes()),
], b"Metadata-Version: 2.4\nName: manifold3d\nVersion: 3.5.5\nSummary: Library for geometric robustness\nLicense-Expression: Apache-2.0\nRequires-Python: >=3.9\nRequires-Dist: numpy\n")

sha = work / "src/shapely-2.2.0"
stage = work / "build/shapely-stage"
if stage.exists():
    shutil.rmtree(stage)
pkg = stage / "shapely"
pkg.mkdir(parents=True)
for path in (sha / "src/shapely").iterdir():
    if path.is_file() and path.suffix in {".py", ".pxd"}:
        shutil.copy2(path, pkg / path.name)
for name in ("algorithms", "geometry", "tests", "vectorized"):
    source = sha / "src/shapely" / name
    if source.is_dir():
        shutil.copytree(source, pkg / name, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
for name in ("lib.cpython-313-wasm32-emscripten.so", "_geos.cpython-313-wasm32-emscripten.so", "_geometry_helpers.cpython-313-wasm32-emscripten.so"):
    shutil.copy2(work / "build/shapely/out" / name, pkg / name)
shutil.copy2(sha / "_version.py", pkg / "_version.py")
write_wheel("shapely", "2.2.0", [
    (path.relative_to(stage).as_posix(), path.read_bytes())
    for path in sorted(stage.rglob("*")) if path.is_file()
] + [(f"shapely-2.2.0.dist-info/licenses/LICENSE.txt", (sha / "LICENSE.txt").read_bytes())],
    b"Metadata-Version: 2.4\nName: shapely\nVersion: 2.2.0\nSummary: Manipulation and analysis of geometric objects\nLicense-Expression: BSD-3-Clause\nRequires-Python: >=3.11\nRequires-Dist: numpy>=1.26\n")

built = next((work / "dist").glob("resvg_py-0.5.0-*.whl"))
with zipfile.ZipFile(built) as archive:
    contents = {name: archive.read(name) for name in archive.namelist() if not name.endswith("RECORD")}
contents["resvg_py-0.5.0.dist-info/WHEEL"] = f"Wheel-Version: 1.0\nGenerator: maturin (Emscripten side module)\nRoot-Is-Purelib: false\nTag: {tag}\n".encode()
rows = [(path, digest(data), str(len(data))) for path, data in contents.items()]
rows.append(("resvg_py-0.5.0.dist-info/RECORD", "", ""))
record = io.StringIO()
csv.writer(record, lineterminator="\n").writerows(rows)
contents["resvg_py-0.5.0.dist-info/RECORD"] = record.getvalue().encode()
wheel = out / f"resvg_py-0.5.0-{tag}.whl"
with zipfile.ZipFile(wheel, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for path, data in contents.items():
        info = zipfile.ZipInfo(path, date_time=(1980, 1, 1, 0, 0, 0))
        info.external_attr = 0o644 << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        archive.writestr(info, data)
print(wheel, wheel.stat().st_size, hashlib.sha256(wheel.read_bytes()).hexdigest())
PY

if [[ -n "${VENDOR_DIR:-}" ]]; then
  cp "$OUT_DIR"/*.whl "$VENDOR_DIR/"
fi
