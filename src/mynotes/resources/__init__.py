"""Package-owned, distributable MyNotes resources."""

from __future__ import annotations

import json
from importlib.resources import files
from typing import Any


def default_configuration() -> dict[str, Any]:
    """Return a new copy of the distributable, user-neutral configuration."""
    resource = files(__name__).joinpath("defaults.json")
    return json.loads(resource.read_text(encoding="utf-8"))


def feedback_schema() -> dict[str, Any]:
    """What a report to the maintainer may contain: a copy of feedback/lib/schema.json (tests/test_feedback.py)."""
    return json.loads(files(__name__).joinpath("feedback-schema.json").read_text(encoding="utf-8"))
