"""Unit & integration tests for the Daily-Master CP-SAT solver, pre-checker, CSV export, and API."""

from __future__ import annotations

import os
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.config import Settings
from app.csv_export import export_shift_master_grid_csv, export_teacher_daily_csv
from app.main import create_app
from app.sample_data import build_30x45_school
from app.schemas import (
    CurriculumRequirement,
    ElectiveGroup,
    ElectiveOption,
    Section,
    Shift,
    ShiftSlot,
    SolveOptions,
    Subject,
    Teacher,
    TimeWindow,
    TimetableInput,
)
from app.solver import solve_timetable
from app.validator import DAY_ORDER


def _is_contiguous_days(days: list[str]) -> bool:
    if len(days) <= 1:
        return True
    idxs = sorted(DAY_ORDER[d] for d in days)
    return all(idxs[i + 1] == idxs[i] + 1 for i in range(len(idxs) - 1))


def test_reject_periods_per_day_not_divisible_by_block_size() -> None:
    with pytest.raises(ValidationError, match="divisible by blockSize"):
        CurriculumRequirement(
            id="r1",
            section_id="sec_1",
            subject_id="sub_lab",
            periods_per_day=3,
            block_size=2,
            teacher_id="t_1",
        )

    with pytest.raises(ValidationError, match="divisible by blockSize"):
        ElectiveGroup(
            id="eg1",
            name="Bad Elective",
            shift_id="shift_1",
            section_ids=["sec_1"],
            periods_per_day=3,
            block_size=2,
            options=[ElectiveOption(subject_id="sub_1", teacher_id="t_1")],
        )


def test_30x45_daily_master_half_day_saturday_100_percent() -> None:
    school = build_30x45_school(half_day_saturday=True)
    assert len(school.sections) == 30
    assert len(school.teachers) == 45

    cfg = Settings(
        allowed_origins=["*"],
        solver_max_workers=2,
        solver_timeout_sec=20.0,
        solver_rate_limit_per_min=20,
        solver_max_concurrent=2,
        cpu_count=os.cpu_count() or 2,
    )
    res = solve_timetable(school, SolveOptions(timeout_sec=20.0, random_seed=42), settings=cfg)

    assert res.status in ("OPTIMAL", "FEASIBLE")
    assert res.metrics.total_blocks_unplaced == 0
    assert res.metrics.placement_rate_pct == 100.0
    assert res.hard_violations == []
    assert res.unplaced_items == []
    assert res.metrics.free_slot_day_count == 0
    assert res.metrics.solve_time_ms < 30_000

    # Verify 30/30 Class Teachers in Period 1 across all active days
    sec_by_id = {s.id: s for s in school.sections}
    ct_sections_in_p1 = set()
    for pl in res.placements:
        if pl.requirement_id and pl.period_number == 1:
            sid = pl.section_ids[0]
            if sec_by_id[sid].class_teacher_id in pl.teacher_ids:
                ct_sections_in_p1.add(sid)
    assert len(ct_sections_in_p1) == 30

    # Verify all pinToSaturday requirements landed in P1..4 and include SAT
    req_by_id = {r.id: r for r in school.requirements}
    for ssum in res.subject_summaries:
        if ssum.pinned_to_saturday:
            assert all(p <= 4 for p in ssum.period_numbers)
            assert "SAT" in ssum.scheduled_days
            req = req_by_id[ssum.demand_id]
            if req.days_per_week is not None:
                assert ssum.actual_periods_per_week == req.days_per_week
            else:
                assert ssum.actual_periods_per_week == 6

    # Verify Master Grid CSV and Teacher CSV export cleanly
    master_csv = export_shift_master_grid_csv(school, res.placements, "shift_morning")
    assert "Morning Assembly" in master_csv
    assert "Lunch Break" in master_csv
    assert "10-A" in master_csv
    assert "[2P]" in master_csv
    assert res.grade_parity_discrepancies == []
    teacher_csv = export_teacher_daily_csv(school, res.placements, "t_pe_1")
    assert "Coach Vikram Singh" in teacher_csv
    assert "Daily Total" in teacher_csv


def test_double_period_split_labs_consecutive_and_never_cross_lunch() -> None:
    school = build_30x45_school(half_day_saturday=True)
    cfg = Settings(
        allowed_origins=["*"],
        solver_max_workers=2,
        solver_timeout_sec=20.0,
        solver_rate_limit_per_min=20,
        solver_max_concurrent=2,
        cpu_count=os.cpu_count() or 2,
    )
    res = solve_timetable(school, SolveOptions(timeout_sec=20.0, random_seed=42), settings=cfg)
    assert res.status in ("OPTIMAL", "FEASIBLE")
    assert res.hard_violations == []

    morning = next(sh for sh in school.shifts if sh.id == "shift_morning")
    slot_idx_by_p = {s.period_number: s.index for s in morning.slots if s.kind == "PERIOD" and s.period_number}

    senior_secs = {"sec_9a", "sec_9b", "sec_9c", "sec_10a", "sec_10b", "sec_10c"}
    double_labs = [
        pl
        for pl in res.placements
        if pl.block_span == 2 and pl.section_ids and pl.section_ids[0] in senior_secs
    ]
    # 6 senior sections x 2 double-period split labs (Sci Lab 2d + Comp Lab 3d) = 12 placements
    assert len(double_labs) == 12
    for pl in double_labs:
        p1, p2 = pl.period_number, pl.period_number + 1
        # Must occupy adjacent slot indices (never crossing Lunch between P4 and P5!)
        assert slot_idx_by_p[p2] == slot_idx_by_p[p1] + 1
        assert p1 != 4
        assert _is_contiguous_days(list(pl.days))


def test_same_grade_equal_weekly_periods_and_mismatch_reporting() -> None:
    # Part A: Feasible 30x45 Half-Day Saturday school achieves 0 grade parity discrepancies
    school = build_30x45_school(half_day_saturday=True)
    cfg = Settings(
        allowed_origins=["*"],
        solver_max_workers=2,
        solver_timeout_sec=20.0,
        solver_rate_limit_per_min=20,
        solver_max_concurrent=2,
        cpu_count=os.cpu_count() or 2,
    )
    res_ok = solve_timetable(school, SolveOptions(timeout_sec=20.0, random_seed=7), settings=cfg)
    assert res_ok.status in ("OPTIMAL", "FEASIBLE")
    assert res_ok.grade_parity_discrepancies == []
    assert not any(w.code == "GRADE_WEEKLY_PARITY_MISMATCH" for w in res_ok.warnings)

    # Part B: Impossible grade parity (9-A English pinned to Sat via CT P1 = 6p/wk,
    # while 9-B English teacher is unavailable on Saturday -> forced to P3-P4 = 5p/wk).
    slots = [
        ShiftSlot(index=1, period_number=1, kind="PERIOD", label="Period 1", start_min=480, end_min=520),
        ShiftSlot(index=2, period_number=2, kind="PERIOD", label="Period 2", start_min=520, end_min=560),
        ShiftSlot(index=3, kind="LUNCH", label="Lunch", start_min=560, end_min=590),
        ShiftSlot(index=4, period_number=3, kind="PERIOD", label="Period 3", start_min=590, end_min=630),
        ShiftSlot(index=5, period_number=4, kind="PERIOD", label="Period 4", start_min=630, end_min=670),
    ]
    weekday_only = {
        d: [TimeWindow(start_min=480, end_min=670)]
        for d in ("MON", "TUE", "WED", "THU", "FRI")
    }
    mini = TimetableInput(
        school_name="Parity Test School",
        working_days=["MON", "TUE", "WED", "THU", "FRI", "SAT"],
        shifts=[
            Shift(
                id="sh1",
                name="Morning",
                start_min=480,
                end_min=670,
                weekday_periods=4,
                saturday_periods=2,
                slots=slots,
            )
        ],
        sections=[
            Section(id="s9a", shift_id="sh1", grade="9", name="9-A", class_teacher_id="t_eng_a", class_teacher_period=1),
            Section(id="s9b", shift_id="sh1", grade="9", name="9-B", class_teacher_id="t_mat_b", class_teacher_period=1),
        ],
        subjects=[
            Subject(id="eng", name="English", short_code="ENG"),
            Subject(id="mat", name="Mathematics", short_code="MAT"),
            Subject(id="sci", name="Science", short_code="SCI"),
            Subject(id="sst", name="Social Science", short_code="SST"),
        ],
        teachers=[
            Teacher(id="t_eng_a", name="Eng A", short_code="EA", subject_ids=["eng"], allowed_shift_ids=["sh1"]),
            Teacher(
                id="t_eng_b",
                name="Eng B (No Sat)",
                short_code="EB",
                subject_ids=["eng"],
                allowed_shift_ids=["sh1"],
                availability=weekday_only,  # Cannot teach Saturday -> forced into P3-P4 (5p/wk)!
            ),
            Teacher(id="t_mat_a", name="Mat A", short_code="MA", subject_ids=["mat"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_mat_b", name="Mat B", short_code="MB", subject_ids=["mat"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_sci", name="Sci", short_code="SC", subject_ids=["sci"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_sst", name="Sst", short_code="SS", subject_ids=["sst"], allowed_shift_ids=["sh1"]),
        ],
        requirements=[
            CurriculumRequirement(id="r1", section_id="s9a", subject_id="eng", periods_per_day=1, teacher_id="t_eng_a", pin_to_saturday=True),
            CurriculumRequirement(id="r2", section_id="s9a", subject_id="mat", periods_per_day=1, teacher_id="t_mat_a"),
            CurriculumRequirement(id="r3", section_id="s9a", subject_id="sci", periods_per_day=1, teacher_id="t_sci"),
            CurriculumRequirement(id="r4", section_id="s9a", subject_id="sst", periods_per_day=1, teacher_id="t_sst"),
            CurriculumRequirement(id="r5", section_id="s9b", subject_id="eng", periods_per_day=1, teacher_id="t_eng_b"),
            CurriculumRequirement(id="r6", section_id="s9b", subject_id="mat", periods_per_day=1, teacher_id="t_mat_b"),
            CurriculumRequirement(id="r7", section_id="s9b", subject_id="sci", periods_per_day=1, teacher_id="t_sci"),
            CurriculumRequirement(id="r8", section_id="s9b", subject_id="sst", periods_per_day=1, teacher_id="t_sst"),
        ],
    )
    res_diff = solve_timetable(mini, SolveOptions(timeout_sec=10.0, random_seed=1), settings=cfg)
    assert res_diff.status in ("OPTIMAL", "FEASIBLE")
    assert res_diff.hard_violations == []
    eng_disc = [d for d in res_diff.grade_parity_discrepancies if d.subject_id == "eng"]
    assert len(eng_disc) == 1
    assert eng_disc[0].grade == "9"
    assert eng_disc[0].section_counts == {"9-A": 6, "9-B": 5}
    assert any(w.code == "GRADE_WEEKLY_PARITY_MISMATCH" and "English" in w.message for w in res_diff.warnings)


def test_contiguous_split_days_and_scattered_only_when_availability_requires() -> None:
    cfg = Settings(
        allowed_origins=["*"],
        solver_max_workers=2,
        solver_timeout_sec=15.0,
        solver_rate_limit_per_min=20,
        solver_max_concurrent=2,
        cpu_count=os.cpu_count() or 2,
    )
    # Part A: Full 30x45 Half-Day Saturday school -> ALL flexible splits are 100% contiguous!
    school = build_30x45_school(half_day_saturday=True)
    res = solve_timetable(school, SolveOptions(timeout_sec=15.0, random_seed=42), settings=cfg)
    assert res.status in ("OPTIMAL", "FEASIBLE")
    req_by_id = {r.id: r for r in school.requirements}
    split_pls = [
        pl for pl in res.placements
        if pl.requirement_id and req_by_id[pl.requirement_id].days_per_week is not None
    ]
    assert len(split_pls) > 0
    non_contig = [pl for pl in split_pls if not _is_contiguous_days(list(pl.days))]
    assert non_contig == []

    # Part B: Guest teacher only available MON/WED/FRI (scattered) with daysPerWeek=3
    # -> scattered is used for that guest teacher, while contiguous-capable splits stay contiguous!
    slots = [
        ShiftSlot(index=1, period_number=1, kind="PERIOD", label="Period 1", start_min=480, end_min=520),
        ShiftSlot(index=2, period_number=2, kind="PERIOD", label="Period 2", start_min=520, end_min=560),
    ]
    mwf_only = {
        d: [TimeWindow(start_min=480, end_min=560)]
        for d in ("MON", "WED", "FRI")
    }
    mini = TimetableInput(
        school_name="Split Contiguity Test",
        working_days=["MON", "TUE", "WED", "THU", "FRI", "SAT"],
        shifts=[
            Shift(
                id="sh1",
                name="Morning",
                start_min=480,
                end_min=560,
                weekday_periods=2,
                saturday_periods=2,
                slots=slots,
            )
        ],
        sections=[
            Section(id="s1", shift_id="sh1", grade="6", name="6-A"),
            Section(id="s2", shift_id="sh1", grade="6", name="6-B"),
        ],
        subjects=[
            Subject(id="art", name="Art", short_code="ART"),
            Subject(id="pe", name="PE", short_code="PE"),
            Subject(id="mus", name="Music", short_code="MUS"),
            Subject(id="lib", name="Library", short_code="LIB"),
        ],
        teachers=[
            Teacher(
                id="t_art_guest",
                name="Guest Art (MWF)",
                short_code="AG",
                subject_ids=["art"],
                allowed_shift_ids=["sh1"],
                is_guest=True,
                availability=mwf_only,
            ),
            Teacher(id="t_pe", name="PE", short_code="PE", subject_ids=["pe"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_mus", name="Music", short_code="MU", subject_ids=["mus"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_lib", name="Library", short_code="LI", subject_ids=["lib"], allowed_shift_ids=["sh1"]),
        ],
        requirements=[
            # s1: Art (MWF guest, forced scattered) paired with PE (full-time, must take TUE/THU/SAT to pair!)
            CurriculumRequirement(id="r_art_1", section_id="s1", subject_id="art", periods_per_day=1, days_per_week=3, teacher_id="t_art_guest"),
            CurriculumRequirement(id="r_pe_1", section_id="s1", subject_id="pe", periods_per_day=1, days_per_week=3, teacher_id="t_pe"),
            # s1 P2: Music (3d) + Library (3d) -> both full-time -> MUST be contiguous (Mon-Wed / Thu-Sat)!
            CurriculumRequirement(id="r_mus_1", section_id="s1", subject_id="mus", periods_per_day=1, days_per_week=3, teacher_id="t_mus"),
            CurriculumRequirement(id="r_lib_1", section_id="s1", subject_id="lib", periods_per_day=1, days_per_week=3, teacher_id="t_lib"),
            # s2: Music (3d) + Library (3d) -> MUST be contiguous!
            CurriculumRequirement(id="r_mus_2", section_id="s2", subject_id="mus", periods_per_day=1, days_per_week=3, teacher_id="t_mus"),
            CurriculumRequirement(id="r_lib_2", section_id="s2", subject_id="lib", periods_per_day=1, days_per_week=3, teacher_id="t_lib"),
        ],
    )
    res_mini = solve_timetable(mini, SolveOptions(timeout_sec=10.0, random_seed=1), settings=cfg)
    assert res_mini.status in ("OPTIMAL", "FEASIBLE")
    assert res_mini.hard_violations == []
    by_req = {pl.requirement_id: pl for pl in res_mini.placements}
    assert by_req["r_art_1"].days == ["MON", "WED", "FRI"]
    # Only r_art_1 (MWF guest) and whichever 1 subject pairs in its period must be scattered;
    # the other 2 splits in s1's second period AND both splits in s2 must be 100% contiguous!
    art_period = by_req["r_art_1"].period_number
    s1_other_period = [
        by_req[rid] for rid in ("r_pe_1", "r_mus_1", "r_lib_1") if by_req[rid].period_number != art_period
    ]
    assert len(s1_other_period) == 2
    assert all(_is_contiguous_days(list(pl.days)) for pl in s1_other_period)
    assert _is_contiguous_days(list(by_req["r_mus_2"].days))
    assert _is_contiguous_days(list(by_req["r_lib_2"].days))


def test_free_periods_detected_in_precheck_and_grid() -> None:
    school = build_30x45_school(half_day_saturday=True)
    # Remove one full-week subject from 10-A so 10-A gets free periods
    reqs = [r for r in school.requirements if not (r.section_id == "sec_10a" and r.subject_id == "sub_sst")]
    modified = school.model_copy(update={"requirements": reqs})

    res = solve_timetable(modified, SolveOptions(timeout_sec=15.0, random_seed=7))
    assert res.status in ("OPTIMAL", "FEASIBLE")
    assert res.hard_violations == []
    assert any(b.code == "FREE_PERIOD_DETECTED" and "sec_10a" in b.entity_ids for b in res.precheck_bottlenecks)
    assert any(fs.section_id == "sec_10a" for fs in res.free_slots)

    csv_out = export_shift_master_grid_csv(modified, res.placements, "shift_morning")
    assert "Free" in csv_out


def test_overconstrained_returns_partial_with_bottlenecks_and_unplaced() -> None:
    school = build_30x45_school(half_day_saturday=True)
    # Cap Sanskrit teacher (5 elective groups x 5-6 days = 25-30p) down to 15p/week
    for t in school.teachers:
        if t.id == "t_m_san_1":
            t.max_periods_per_week = 15

    res = solve_timetable(school, SolveOptions(timeout_sec=10.0, random_seed=42))
    assert res.status == "PARTIAL"
    assert res.hard_violations == []
    assert any(b.code == "TEACHER_WEEKLY_OVERLOAD" for b in res.precheck_bottlenecks)
    assert len(res.unplaced_items) > 0


def test_lock_and_regenerate_preserves_locked_placements() -> None:
    school = build_30x45_school(half_day_saturday=True)
    first = solve_timetable(school, SolveOptions(timeout_sec=15.0, random_seed=1))
    assert first.status in ("OPTIMAL", "FEASIBLE")

    locked = [p.model_copy(update={"is_locked": True}) for p in first.placements[:15]]
    second = solve_timetable(
        school.model_copy(update={"locked_placements": locked}),
        SolveOptions(timeout_sec=15.0, random_seed=99),
    )
    assert second.status in ("OPTIMAL", "FEASIBLE")
    assert second.hard_violations == []
    second_map = {(p.requirement_id or p.elective_group_id, p.period_number) for p in second.placements}
    for lk in locked:
        assert (lk.requirement_id or lk.elective_group_id, lk.period_number) in second_map


def test_unknown_timeout_reports_retry_not_conflict(monkeypatch: pytest.MonkeyPatch) -> None:
    from ortools.sat.python import cp_model

    monkeypatch.setattr(
        cp_model.CpSolver,
        "Solve",
        lambda self, model, solution_callback=None: cp_model.UNKNOWN,
    )
    monkeypatch.setattr(cp_model.CpSolver, "StatusName", lambda self, code: "UNKNOWN")

    school = build_30x45_school(half_day_saturday=True)
    res = solve_timetable(school, SolveOptions(timeout_sec=2.0))
    assert res.status == "UNKNOWN"
    assert res.timed_out is True
    assert res.diagnostic_message and "retry" in res.diagnostic_message.lower()
    assert any(b.code == "SOLVER_TIMED_OUT_RETRY" for b in res.precheck_bottlenecks)
    assert not any(b.code == "SOLVER_INFEASIBLE" for b in res.precheck_bottlenecks)


def test_api_health_sample_and_rate_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SOLVER_RATE_LIMIT_PER_MIN", "2")
    monkeypatch.setenv("SOLVER_MAX_WORKERS", "2")
    client = TestClient(create_app())

    h = client.get("/api/v1/health")
    assert h.status_code == 200
    assert h.json()["model"] == "daily-master"

    sample = client.get("/api/v1/sample/30x45?halfDaySaturday=true").json()
    tiny = dict(sample)
    tiny["sections"] = sample["sections"][:1]
    tiny["requirements"] = [r for r in sample["requirements"] if r["sectionId"] == sample["sections"][0]["id"]][:3]
    tiny["electiveGroups"] = []

    r1 = client.post("/api/v1/solve", json={"input": tiny, "options": {"timeoutSec": 5}})
    r2 = client.post("/api/v1/solve", json={"input": tiny, "options": {"timeoutSec": 5}})
    r3 = client.post("/api/v1/solve", json={"input": tiny, "options": {"timeoutSec": 5}})
    assert r1.status_code == 200
    assert r2.status_code == 200
    assert r3.status_code == 429
    assert "Retry-After" in r3.headers


def test_class_11_streams_synchronized_and_unequal_stream_free_slots() -> None:
    """Verify Class 11 Science (PCM), Science (PCB), and Commerce streams:
    - Stream-specific subjects sharing `streamSyncGroupId` always run in the exact same period row.
    - Common subjects (English, PE) run together as one combined group with 1 teacher.
    - Unequal stream subject counts (Commerce has 1 fewer stream subject) flag
      STREAM_UNEQUAL_SUBJECT_COUNT and show Free in the extra synchronized slot.
    - Moving a single stream out of a synced block triggers STREAM_SYNC_MISALIGNED.
    """
    from app.validator import validate_schedule

    slots = [
        ShiftSlot(index=1, period_number=1, kind="PERIOD", label="Period 1", start_min=480, end_min=520),
        ShiftSlot(index=2, period_number=2, kind="PERIOD", label="Period 2", start_min=520, end_min=560),
        ShiftSlot(index=3, period_number=3, kind="PERIOD", label="Period 3", start_min=560, end_min=600),
        ShiftSlot(index=4, kind="LUNCH", label="Lunch Break", start_min=600, end_min=630),
        ShiftSlot(index=5, period_number=4, kind="PERIOD", label="Period 4", start_min=630, end_min=670),
        ShiftSlot(index=6, period_number=5, kind="PERIOD", label="Period 5", start_min=670, end_min=710),
        ShiftSlot(index=7, period_number=6, kind="PERIOD", label="Period 6", start_min=710, end_min=750),
    ]
    school = TimetableInput(
        school_name="Senior Secondary Stream Test",
        working_days=["MON", "TUE", "WED", "THU", "FRI"],
        shifts=[
            Shift(
                id="sh1",
                name="Morning",
                start_min=480,
                end_min=750,
                weekday_periods=6,
                saturday_periods=0,
                slots=slots,
            )
        ],
        sections=[
            Section(id="sec_11_pcm", shift_id="sh1", grade="11", name="11-PCM", stream_name="Science (PCM)", stream_group_id="stream_grp_11"),
            Section(id="sec_11_pcb", shift_id="sh1", grade="11", name="11-PCB", stream_name="Science (PCB)", stream_group_id="stream_grp_11"),
            Section(id="sec_11_com", shift_id="sh1", grade="11", name="11-COM", stream_name="Commerce", stream_group_id="stream_grp_11"),
        ],
        subjects=[
            Subject(id="eng", name="English", short_code="ENG"),
            Subject(id="pe", name="Physical Education", short_code="PE"),
            Subject(id="phy", name="Physics", short_code="PHY"),
            Subject(id="chm", name="Chemistry", short_code="CHM"),
            Subject(id="mat", name="Mathematics", short_code="MAT"),
            Subject(id="bio", name="Biology", short_code="BIO"),
            Subject(id="cmp", name="Computer Science", short_code="CMP"),
            Subject(id="psy", name="Psychology", short_code="PSY"),
            Subject(id="acc", name="Accountancy", short_code="ACC"),
            Subject(id="bst", name="Business Studies", short_code="BST"),
            Subject(id="eco", name="Economics", short_code="ECO"),
        ],
        teachers=[
            Teacher(id="t_eng", name="Ms. English", short_code="EN", subject_ids=["eng"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_pe", name="Coach PE", short_code="PE", subject_ids=["pe"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_phy1", name="Mr. Physics 1", short_code="P1", subject_ids=["phy"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_phy2", name="Ms. Physics 2", short_code="P2", subject_ids=["phy"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_chm1", name="Dr. Chem 1", short_code="C1", subject_ids=["chm"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_chm2", name="Dr. Chem 2", short_code="C2", subject_ids=["chm"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_mat", name="Mr. Math", short_code="MA", subject_ids=["mat"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_bio", name="Dr. Bio", short_code="BI", subject_ids=["bio"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_cmp", name="Mr. CS", short_code="CS", subject_ids=["cmp"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_psy", name="Ms. Psych", short_code="PS", subject_ids=["psy"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_acc", name="Mr. Accounts", short_code="AC", subject_ids=["acc"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_bst", name="Ms. Business", short_code="BS", subject_ids=["bst"], allowed_shift_ids=["sh1"]),
            Teacher(id="t_eco", name="Mr. Econ", short_code="EC", subject_ids=["eco"], allowed_shift_ids=["sh1"]),
        ],
        requirements=[
            # Stream Block 1: PCM Physics + PCB Physics + Commerce Accountancy (synchronized!)
            CurriculumRequirement(id="r1", section_id="sec_11_pcm", subject_id="phy", periods_per_day=1, teacher_id="t_phy1", stream_sync_group_id="ssync_11_1"),
            CurriculumRequirement(id="r2", section_id="sec_11_pcb", subject_id="phy", periods_per_day=1, teacher_id="t_phy2", stream_sync_group_id="ssync_11_1"),
            CurriculumRequirement(id="r3", section_id="sec_11_com", subject_id="acc", periods_per_day=1, teacher_id="t_acc", stream_sync_group_id="ssync_11_1"),
            # Stream Block 2: PCM Chem + PCB Chem + Commerce Business Studies (synchronized!)
            CurriculumRequirement(id="r4", section_id="sec_11_pcm", subject_id="chm", periods_per_day=1, teacher_id="t_chm1", stream_sync_group_id="ssync_11_2"),
            CurriculumRequirement(id="r5", section_id="sec_11_pcb", subject_id="chm", periods_per_day=1, teacher_id="t_chm2", stream_sync_group_id="ssync_11_2"),
            CurriculumRequirement(id="r6", section_id="sec_11_com", subject_id="bst", periods_per_day=1, teacher_id="t_bst", stream_sync_group_id="ssync_11_2"),
            # Stream Block 3: PCM Math + PCB Bio + Commerce Economics (synchronized!)
            CurriculumRequirement(id="r7", section_id="sec_11_pcm", subject_id="mat", periods_per_day=1, teacher_id="t_mat", stream_sync_group_id="ssync_11_3"),
            CurriculumRequirement(id="r8", section_id="sec_11_pcb", subject_id="bio", periods_per_day=1, teacher_id="t_bio", stream_sync_group_id="ssync_11_3"),
            CurriculumRequirement(id="r9", section_id="sec_11_com", subject_id="eco", periods_per_day=1, teacher_id="t_eco", stream_sync_group_id="ssync_11_3"),
            # Stream Block 4 (UNEQUAL): PCM CS + PCB Psych (Commerce has Free in this row!)
            CurriculumRequirement(id="r10", section_id="sec_11_pcm", subject_id="cmp", periods_per_day=1, teacher_id="t_cmp", stream_sync_group_id="ssync_11_4"),
            CurriculumRequirement(id="r11", section_id="sec_11_pcb", subject_id="psy", periods_per_day=1, teacher_id="t_psy", stream_sync_group_id="ssync_11_4"),
        ],
        elective_groups=[
            # Common subjects scheduled together with 1 teacher across all 3 streams!
            ElectiveGroup(
                id="common_11_eng",
                name="Class 11 Common English",
                shift_id="sh1",
                group_kind="COMMON_STREAM",
                section_ids=["sec_11_pcm", "sec_11_pcb", "sec_11_com"],
                periods_per_day=1,
                block_size=1,
                options=[ElectiveOption(subject_id="eng", teacher_id="t_eng")],
            ),
            ElectiveGroup(
                id="common_11_pe",
                name="Class 11 Common Physical Education",
                shift_id="sh1",
                group_kind="COMMON_STREAM",
                section_ids=["sec_11_pcm", "sec_11_pcb", "sec_11_com"],
                periods_per_day=1,
                block_size=1,
                options=[ElectiveOption(subject_id="pe", teacher_id="t_pe")],
            ),
        ],
    )

    cfg = Settings(
        allowed_origins=["*"],
        solver_max_workers=2,
        solver_timeout_sec=10.0,
        solver_rate_limit_per_min=20,
        solver_max_concurrent=2,
        cpu_count=os.cpu_count() or 2,
    )
    res = solve_timetable(school, SolveOptions(timeout_sec=10.0, random_seed=42), settings=cfg)
    assert res.status in ("OPTIMAL", "FEASIBLE")
    assert res.hard_violations == []

    # 1. Verify every streamSyncGroupId lands in the EXACT same period row across streams
    for grp_id in ("ssync_11_1", "ssync_11_2", "ssync_11_3", "ssync_11_4"):
        grp_pls = [p for p in res.placements if p.stream_sync_group_id == grp_id]
        assert len(grp_pls) >= 2
        assert len({p.period_number for p in grp_pls}) == 1

    # 2. Verify common subjects cover all 3 streams together with 1 teacher
    eng_pl = next(p for p in res.placements if p.elective_group_id == "common_11_eng")
    assert set(eng_pl.section_ids) == {"sec_11_pcm", "sec_11_pcb", "sec_11_com"}
    assert eng_pl.teacher_ids == ["t_eng"]

    # 3. Verify unequal stream subject count is detected & Commerce gets Free in ssync_11_4's row
    assert any(b.code == "STREAM_UNEQUAL_SUBJECT_COUNT" for b in res.precheck_bottlenecks)
    slot4_period = next(p.period_number for p in res.placements if p.stream_sync_group_id == "ssync_11_4")
    com_free = [fs for fs in res.free_slots if fs.section_id == "sec_11_com" and fs.period_number == slot4_period]
    assert len(com_free) == 1
    assert len(com_free[0].free_days) == 5

    csv_out = export_shift_master_grid_csv(school, res.placements, "sh1")
    assert "Free" in csv_out
    assert "[Combined]" in csv_out

    # 4. Verify breaking a synchronized stream block is rejected as STREAM_SYNC_MISALIGNED
    broken = [p.model_dump(by_alias=True) for p in res.placements]
    for b in broken:
        if b.get("requirementId") == "r1":
            b["periodNumber"] = (b["periodNumber"] % 6) + 1
            break
    hard, _ = validate_schedule(school.model_dump(by_alias=True), broken)
    assert any(i.code == "STREAM_SYNC_MISALIGNED" for i in hard)
