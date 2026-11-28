#!/usr/bin/env python3
"""Slice a browser-local Production 3MF and verify filament usage.

The 3MF writer can carry a part for every selected material while the slicer
still produces no toolpath for one of them. This validator checks the sliced
output, not only the package metadata:

* every configured filament appears in the G-code ``; filament:`` header;
* every configured filament has positive ``main_used_g`` in ``result.json``;
* the first-layer height can be pinned to the color-layer height.

Usage:
    python scripts/validate_local_wasm_slice.py path/to/local.3mf \
        --expect-materials 6 --expect-initial-layer-height 0.08
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import Any


DEPENDENCY_UNAVAILABLE_EXIT = 20
_FILAMENT_HEADER_RE = re.compile(r"^;\s*filament:\s*(.+)$", re.MULTILINE)
_INITIAL_LAYER_RE = re.compile(
    r"^;\s*initial_layer_print_height\s*=\s*(\S+)\s*$", re.MULTILINE
)
_TOTAL_LAYER_RE = re.compile(r"^;\s*total layer number:\s*(\d+)\s*$", re.MULTILINE)


def _configured_filaments(path: Path) -> dict[str, Any]:
    with zipfile.ZipFile(path) as package:
        names = set(package.namelist())
        if "Metadata/project_settings.config" not in names:
            raise ValueError("3MF has no Metadata/project_settings.config")
        settings = json.loads(package.read("Metadata/project_settings.config"))
    colours = settings.get("filament_colour") or []
    if not isinstance(colours, list):
        raise ValueError("filament_colour is not a list")
    return {
        "count": len(colours),
        "colours": colours,
        "layer_height": settings.get("layer_height"),
        "initial_layer_print_height": settings.get("initial_layer_print_height"),
    }


def _run_slicer(
    slicer: Path,
    model: Path,
    output_dir: Path,
    timeout_s: float,
) -> subprocess.CompletedProcess[str]:
    command = [
        str(slicer),
        "--debug",
        "1",
        "--allow-newer-file",
        "--slice",
        "0",
        "--outputdir",
        str(output_dir),
        str(model),
    ]
    return subprocess.run(
        command,
        check=False,
        capture_output=True,
        text=True,
        timeout=timeout_s,
    )


def _read_slice(output_dir: Path) -> dict[str, Any]:
    gcode_path = output_dir / "plate_1.gcode"
    result_path = output_dir / "result.json"
    if not gcode_path.is_file():
        raise ValueError("slicer produced no plate_1.gcode")
    if not result_path.is_file():
        raise ValueError("slicer produced no result.json")

    gcode = gcode_path.read_text(encoding="utf-8", errors="replace")
    filament_header = _FILAMENT_HEADER_RE.search(gcode)
    if filament_header is None:
        raise ValueError("G-code has no '; filament:' header")
    used = sorted(
        {
            int(token.strip())
            for token in filament_header.group(1).split(",")
            if token.strip().isdigit()
        }
    )
    initial_layer = _INITIAL_LAYER_RE.search(gcode)
    total_layers = _TOTAL_LAYER_RE.search(gcode)

    result = json.loads(result_path.read_text(encoding="utf-8"))
    plates = result.get("sliced_plates") or []
    if not plates:
        raise ValueError("result.json has no sliced_plates")
    plate = plates[0]
    filaments = {
        int(item["id"]): {
            "main_used_g": float(item.get("main_used_g") or 0.0),
            "total_used_g": float(item.get("total_used_g") or 0.0),
        }
        for item in plate.get("filaments") or []
        if "id" in item
    }
    return {
        "gcode": str(gcode_path),
        "result": str(result_path),
        "used_in_header": used,
        "filaments": filaments,
        "initial_layer_print_height": (
            float(initial_layer.group(1)) if initial_layer else None
        ),
        "total_layers": int(total_layers.group(1)) if total_layers else None,
        "filament_change_times": plate.get("filament_change_times"),
    }


def _validate(
    configured: dict[str, Any],
    slice_data: dict[str, Any],
    *,
    expect_materials: int | None,
    expect_initial_layer: float | None,
) -> list[str]:
    errors: list[str] = []
    count = int(configured["count"])
    if expect_materials is not None and count != expect_materials:
        errors.append(
            f"3MF configures {count} filaments, expected {expect_materials}"
        )
    expected_slots = list(range(1, count + 1))
    missing_header = [
        slot for slot in expected_slots if slot not in slice_data["used_in_header"]
    ]
    if missing_header:
        errors.append(
            "sliced G-code has no toolpath for filament(s) "
            + ", ".join(str(slot) for slot in missing_header)
        )
    missing_usage = [
        slot
        for slot in expected_slots
        if slice_data["filaments"].get(slot, {}).get("main_used_g", 0.0) <= 0.0
    ]
    if missing_usage:
        errors.append(
            "result.json reports no main material usage for filament(s) "
            + ", ".join(str(slot) for slot in missing_usage)
        )
    if expect_initial_layer is not None:
        actual = slice_data["initial_layer_print_height"]
        if actual is None:
            errors.append("G-code has no initial_layer_print_height")
        elif abs(actual - expect_initial_layer) > 1e-6:
            errors.append(
                "sliced initial_layer_print_height is "
                f"{actual:g}, expected {expect_initial_layer:g}"
            )
    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path, help="Production 3MF to slice")
    parser.add_argument(
        "--expect-materials",
        type=int,
        help="Require this many configured filaments (usually 4 or 6)",
    )
    parser.add_argument(
        "--expect-initial-layer-height",
        type=float,
        help="Require this sliced first-layer height in mm",
    )
    parser.add_argument(
        "--slicer",
        default=os.environ.get("BAMBU_STUDIO_CLI")
        or shutil.which("bambu-studio")
        or "/usr/bin/bambu-studio",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        help="Keep the sliced output in this directory instead of a temp dir",
    )
    parser.add_argument("--timeout", type=float, default=600.0)
    parser.add_argument("--json-out", type=Path)
    args = parser.parse_args()

    model = args.path.resolve()
    if not model.is_file():
        print(f"error: 3MF not found: {model}", file=sys.stderr)
        return 2
    slicer = Path(args.slicer)
    if not slicer.is_file():
        print(
            f"error: BambuStudio CLI not found: {slicer} "
            "(set --slicer or BAMBU_STUDIO_CLI)",
            file=sys.stderr,
        )
        return DEPENDENCY_UNAVAILABLE_EXIT

    configured = _configured_filaments(model)

    output_dir = args.output_dir
    temporary = output_dir is None
    if output_dir is None:
        output_dir = Path(tempfile.mkdtemp(prefix="lumina-local-slice-"))
    else:
        output_dir.mkdir(parents=True, exist_ok=True)

    try:
        completed = _run_slicer(
            slicer, model, output_dir, timeout_s=args.timeout
        )
        if completed.returncode != 0:
            print(
                f"error: slicer exited {completed.returncode}\n"
                f"{completed.stderr[-4000:]}",
                file=sys.stderr,
            )
            return 2
        try:
            slice_data = _read_slice(output_dir)
        except (ValueError, json.JSONDecodeError, KeyError) as error:
            print(f"error: {error}", file=sys.stderr)
            print(completed.stdout[-2000:], file=sys.stderr)
            return 2
        errors = _validate(
            configured,
            slice_data,
            expect_materials=args.expect_materials,
            expect_initial_layer=args.expect_initial_layer_height,
        )
        report = {
            "ok": not errors,
            "path": str(model),
            "configured_materials": configured["count"],
            "configured_colours": configured["colours"],
            "configured_layer_height": configured["layer_height"],
            "configured_initial_layer_print_height": configured[
                "initial_layer_print_height"
            ],
            "sliced_initial_layer_print_height": slice_data[
                "initial_layer_print_height"
            ],
            "sliced_total_layers": slice_data["total_layers"],
            "filament_change_times": slice_data["filament_change_times"],
            "used_in_header": slice_data["used_in_header"],
            "filaments": slice_data["filaments"],
            "errors": errors,
            "gcode": slice_data["gcode"],
            "result": slice_data["result"],
        }
        if args.json_out:
            args.json_out.parent.mkdir(parents=True, exist_ok=True)
            args.json_out.write_text(
                json.dumps(report, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if not errors else 1
    finally:
        if temporary:
            shutil.rmtree(output_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
