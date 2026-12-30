"""Runs the shared Daily-Master JSON validation test suite against the Python validator."""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest

from app.validator import validate_schedule

SHARED_SUITE_PATH = Path(__file__).resolve().parents[2] / "shared" / "validation-test-cases.json"
SUITE = json.loads(SHARED_SUITE_PATH.read_text(encoding="utf-8"))


@pytest.mark.parametrize(
    "case",
    SUITE["cases"],
    ids=[c["name"] for c in SUITE["cases"]],
)
def test_shared_validation_case(case: dict) -> None:
    payload = copy.deepcopy(SUITE["baseInput"])
    payload.update(case.get("inputOverrides", {}))
    placements = case.get("placements", [])

    hard, soft = validate_schedule(payload, placements)
    got_hard = sorted({i.code for i in hard})
    got_soft = sorted({i.code for i in soft})

    expected_hard = sorted(case["expectedHardCodes"])
    expected_soft = sorted(case["expectedSoftCodes"])

    assert got_hard == expected_hard, f"{case['name']} hard mismatch: got {got_hard}, expected {expected_hard}"
    assert got_soft == expected_soft, f"{case['name']} soft mismatch: got {got_soft}, expected {expected_soft}"
