"""Browser glue for custom 3MF template import.

The parser is the shared ``core.custom_3mf_templates.parse_template`` path used
by the backend importer; this module only loads bytes from the Pyodide file
system and returns the document for IndexedDB storage.
"""

from __future__ import annotations

import json
from pathlib import Path

from core.custom_3mf_templates import parse_template


def import_template(path: str, name: str, slicer_hint: str | None = None) -> str:
    """Return metadata and settings for one uploaded project 3MF."""
    payload = Path(path).read_bytes()
    return json.dumps(
        parse_template(payload, name, slicer_hint=slicer_hint or None),
        ensure_ascii=False,
    )
