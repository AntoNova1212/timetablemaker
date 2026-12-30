"""Shared deterministic validator for the Daily-Master Timetable Model.

Mirrored 1:1 in frontend/src/engine/validator.ts and tested against
shared/validation-test-cases.json.

Enforces:
- periodsPerDay % blockSize == 0
- Section no-clash on every active working day (disjoint split days share a cell cleanly)
- Teacher no-clash on every active working day across same shift AND overlapping shifts
- Resource/lab capacity on every active working day across same shift AND overlapping shifts
- Teacher daily limit (every working day, including split days & electives)
- Teacher weekly limit (exact effective periods/week accounting for half-day Saturday)
- Guest teacher availability windows on every active day
- Consecutive block boundaries (2P labs never cross recess/lunch/assembly)
- Half-day Saturday skipped-period detection:
  - SUBJECT_ONLY_IN_SKIPPED_SATURDAY_PERIOD (HARD if 0 effective days remain)
  - HALF_DAY_SATURDAY_SLICE_SKIPPED (SOFT warning if a split/pinned slice loses Saturday)
- Soft warnings: break-aware teacher max consecutive periods & back-to-back theory subjects
- Deterministic free-slot enumeration per class/period/day
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any

from app.schemas import DayOfWeek, FreeSlotInfo, ValidationIssue

DAY_ORDER: dict[str, int] = {"MON": 0, "TUE": 1, "WED": 2, "THU": 3, "FRI": 4, "SAT": 5}


def _get(obj: dict[str, Any], camel: str, snake: str, default: Any = None) -> Any:
    if camel in obj:
        return obj[camel]
    if snake in obj:
        return obj[snake]
    return default


def get_shift_active_periods(shift: dict[str, Any], day: str, working_days: list[str]) -> int:
    if day not in working_days:
        return 0
    if day == "SAT":
        return int(_get(shift, "saturdayPeriods", "saturday_periods", 0))
    return int(_get(shift, "weekdayPeriods", "weekday_periods", 8))


def get_period_slots_by_number(shift: dict[str, Any]) -> dict[int, tuple[int, dict[str, Any]]]:
    result: dict[int, tuple[int, dict[str, Any]]] = {}
    auto_period = 0
    for pos, slot in enumerate(shift.get("slots", [])):
        if slot.get("kind") == "PERIOD":
            auto_period += 1
            pnum = slot.get("periodNumber") or slot.get("period_number") or auto_period
            result[int(pnum)] = (pos, slot)
    return result


def get_block_time_window(
    shift: dict[str, Any],
    start_period: int,
    block_span: int,
) -> tuple[tuple[int, int] | None, str | None]:
    """Validate that start_period..start_period+block_span-1 fits weekdayPeriods and crosses no break."""
    max_p = int(_get(shift, "weekdayPeriods", "weekday_periods", 8))
    if start_period < 1 or start_period + block_span - 1 > max_p:
        return None, "OUT_OF_SHIFT_BOUNDS"

    period_map = get_period_slots_by_number(shift)
    positions: list[int] = []
    start_min = 10**9
    end_min = -1
    for p in range(start_period, start_period + block_span):
        if p not in period_map:
            return None, "MISSING_PERIOD_SLOT"
        pos, slot = period_map[p]
        positions.append(pos)
        s_min = int(slot.get("startMin", slot.get("start_min", 0)))
        e_min = int(slot.get("endMin", slot.get("end_min", 0)))
        start_min = min(start_min, s_min)
        end_min = max(end_min, e_min)

    for i in range(len(positions) - 1):
        if positions[i + 1] != positions[i] + 1:
            return None, "CROSSES_BREAK"

    return (start_min, end_min), None


def get_effective_days(
    shift: dict[str, Any],
    working_days: list[str],
    days: list[str],
    start_period: int,
    block_span: int,
) -> list[str]:
    """Return subset of `days` on which period `start_period..start_period+block_span-1` actually runs."""
    eff: list[str] = []
    for d in days:
        cap = get_shift_active_periods(shift, d, working_days)
        if cap > 0 and start_period + block_span - 1 <= cap:
            eff.append(d)
    return sorted(set(eff), key=lambda x: DAY_ORDER.get(x, 99))


def intervals_overlap(a: tuple[int, int], b: tuple[int, int]) -> bool:
    return a[0] < b[1] and b[0] < a[1]


def is_teacher_available_for_window(
    teacher: dict[str, Any],
    day: str,
    window: tuple[int, int],
) -> bool:
    availability = teacher.get("availability")
    if availability is None:
        return True
    day_windows = availability.get(day)
    if not day_windows:
        return False
    w_start, w_end = window
    for tw in day_windows:
        tw_start = int(tw.get("startMin", tw.get("start_min", 0)))
        tw_end = int(tw.get("endMin", tw.get("end_min", 0)))
        if tw_start <= w_start and tw_end >= w_end:
            return True
    return False


def compute_free_slots(
    raw_input: dict[str, Any],
    raw_placements: list[dict[str, Any]],
) -> list[FreeSlotInfo]:
    """Return every (section, period) that is free on one or more active working days."""
    working_days: list[str] = list(_get(raw_input, "workingDays", "working_days", []))
    shifts = {s["id"]: s for s in _get(raw_input, "shifts", "shifts", [])}
    sections = _get(raw_input, "sections", "sections", [])

    # occupied[(section_id, period)] -> set of days covered
    occupied: dict[tuple[str, int], set[str]] = defaultdict(set)
    for pl in raw_placements:
        sh = shifts.get(str(_get(pl, "shiftId", "shift_id", "")))
        if not sh:
            continue
        p_start = int(_get(pl, "periodNumber", "period_number", 1))
        span = int(_get(pl, "blockSpan", "block_span", 1))
        days = list(_get(pl, "days", "days", working_days))
        eff_days = get_effective_days(sh, working_days, days, p_start, span)
        for sec_id in _get(pl, "sectionIds", "section_ids", []):
            for p in range(p_start, p_start + span):
                occupied[(str(sec_id), p)].update(eff_days)

    free_slots: list[FreeSlotInfo] = []
    for sec in sections:
        sid = str(sec["id"])
        sh_id = str(_get(sec, "shiftId", "shift_id", ""))
        sh = shifts.get(sh_id)
        if not sh:
            continue
        weekday_p = int(_get(sh, "weekdayPeriods", "weekday_periods", 8))
        for p in range(1, weekday_p + 1):
            active_days_for_p = [
                d
                for d in working_days
                if p <= get_shift_active_periods(sh, d, working_days)
            ]
            free_days = [
                d for d in active_days_for_p if d not in occupied.get((sid, p), set())
            ]
            if free_days:
                free_slots.append(
                    FreeSlotInfo(
                        shift_id=sh_id,
                        section_id=sid,
                        section_name=str(sec.get("name", sid)),
                        period_number=p,
                        free_days=sorted(free_days, key=lambda x: DAY_ORDER.get(x, 99)),  # type: ignore[arg-type]
                    )
                )
    return free_slots


def validate_schedule(
    raw_input: dict[str, Any],
    raw_placements: list[dict[str, Any]],
) -> tuple[list[ValidationIssue], list[ValidationIssue]]:
    """Run all hard and soft constraint checks on Daily-Master placements."""
    hard: list[ValidationIssue] = []
    soft: list[ValidationIssue] = []

    working_days: list[str] = list(_get(raw_input, "workingDays", "working_days", []))
    shifts = {s["id"]: s for s in _get(raw_input, "shifts", "shifts", [])}
    resources = {r["id"]: r for r in _get(raw_input, "resources", "resources", [])}
    sections = {s["id"]: s for s in _get(raw_input, "sections", "sections", [])}
    subjects = {s["id"]: s for s in _get(raw_input, "subjects", "subjects", [])}
    teachers = {t["id"]: t for t in _get(raw_input, "teachers", "teachers", [])}
    requirements = _get(raw_input, "requirements", "requirements", [])
    elective_groups = _get(raw_input, "electiveGroups", "elective_groups", [])

    req_by_id = {str(r.get("id")): r for r in requirements}
    eg_by_id = {str(g.get("id")): g for g in elective_groups}

    # 1. Config check: periodsPerDay divisible by blockSize
    for req in requirements:
        ppd = int(_get(req, "periodsPerDay", "periods_per_day", 1))
        bs = int(_get(req, "blockSize", "block_size", 1))
        if bs <= 0 or ppd <= 0 or ppd % bs != 0:
            hard.append(
                ValidationIssue(
                    severity="HARD",
                    code="PERIODS_NOT_DIVISIBLE_BY_BLOCK_SIZE",
                    message=(
                        f"Requirement '{req.get('id')}' has periodsPerDay={ppd} "
                        f"not divisible by blockSize={bs}."
                    ),
                    entity_ids=[str(req.get("id", ""))],
                )
            )
    for grp in elective_groups:
        ppd = int(_get(grp, "periodsPerDay", "periods_per_day", 1))
        bs = int(_get(grp, "blockSize", "block_size", 1))
        if bs <= 0 or ppd <= 0 or ppd % bs != 0:
            hard.append(
                ValidationIssue(
                    severity="HARD",
                    code="PERIODS_NOT_DIVISIBLE_BY_BLOCK_SIZE",
                    message=(
                        f"Elective group '{grp.get('id')}' has periodsPerDay={ppd} "
                        f"not divisible by blockSize={bs}."
                    ),
                    entity_ids=[str(grp.get("id", ""))],
                )
            )

    # Indexed occupancy by day (since split days can share a cell without clashing)
    section_day_period: dict[tuple[str, str, int], list[str]] = defaultdict(list)
    teacher_day_intervals: dict[tuple[str, str], list[tuple[str, int, int, str, int, int]]] = defaultdict(list)
    resource_day_intervals: dict[tuple[str, str], list[tuple[str, int, int]]] = defaultdict(list)
    teacher_day_periods: dict[tuple[str, str], int] = defaultdict(int)
    teacher_week_periods: dict[str, int] = defaultdict(int)
    section_day_subjects: dict[tuple[str, str], list[tuple[int, int, str, str]]] = defaultdict(list)

    for pl in raw_placements:
        pid = str(pl.get("id", ""))
        shift_id = str(_get(pl, "shiftId", "shift_id", ""))
        p_start = int(_get(pl, "periodNumber", "period_number", 1))
        span = int(_get(pl, "blockSpan", "block_span", 1))
        days: list[str] = list(_get(pl, "days", "days", working_days))
        sec_ids: list[str] = list(_get(pl, "sectionIds", "section_ids", []))
        subj_ids: list[str] = list(_get(pl, "subjectIds", "subject_ids", []))
        teacher_ids: list[str] = list(_get(pl, "teacherIds", "teacher_ids", []))
        res_ids: list[str] = list(_get(pl, "resourceIds", "resource_ids", []))
        req_id = _get(pl, "requirementId", "requirement_id", None)
        eg_id = _get(pl, "electiveGroupId", "elective_group_id", None)
        is_elective = bool(eg_id)

        if shift_id not in shifts:
            hard.append(
                ValidationIssue(
                    severity="HARD",
                    code="INVALID_SLOT",
                    message=f"Placement '{pid}' references unknown shift '{shift_id}'.",
                    period_number=p_start,
                    placement_ids=[pid],
                )
            )
            continue

        shift = shifts[shift_id]
        window, block_err = get_block_time_window(shift, p_start, span)
        if block_err == "CROSSES_BREAK":
            hard.append(
                ValidationIssue(
                    severity="HARD",
                    code="BREAK_SPLIT_VIOLATION",
                    message=(
                        f"Placement '{pid}' (span {span}) starting at Period {p_start} "
                        f"crosses a recess/lunch/assembly break."
                    ),
                    period_number=p_start,
                    placement_ids=[pid],
                )
            )
            continue
        if window is None:
            hard.append(
                ValidationIssue(
                    severity="HARD",
                    code="INVALID_SLOT",
                    message=f"Placement '{pid}' at Period {p_start} (span {span}) is out of shift bounds.",
                    period_number=p_start,
                    placement_ids=[pid],
                )
            )
            continue

        # Verify section shift match
        for sec_id in sec_ids:
            sec = sections.get(sec_id)
            if sec is not None and _get(sec, "shiftId", "shift_id") != shift_id:
                hard.append(
                    ValidationIssue(
                        severity="HARD",
                        code="INVALID_SLOT",
                        message=f"Section '{sec_id}' belongs to a different shift than '{shift_id}'.",
                        period_number=p_start,
                        placement_ids=[pid],
                        entity_ids=[sec_id],
                    )
                )

        # Half-day Saturday effective days check
        eff_days = get_effective_days(shift, working_days, days, p_start, span)
        sat_cap = get_shift_active_periods(shift, "SAT", working_days)
        weekday_cap = int(_get(shift, "weekdayPeriods", "weekday_periods", 8))

        if len(eff_days) == 0:
            hard.append(
                ValidationIssue(
                    severity="HARD",
                    code="SUBJECT_ONLY_IN_SKIPPED_SATURDAY_PERIOD",
                    message=(
                        f"Placement '{pid}' at Period {p_start} only runs on skipped half-day "
                        f"Saturday period(s) (Saturday runs P1–P{sat_cap}) and would never execute."
                    ),
                    day="SAT",
                    period_number=p_start,
                    placement_ids=[pid],
                    entity_ids=sec_ids + subj_ids,
                )
            )
            continue

        # Check pinToSaturday or split-subject losing Saturday
        src_obj = req_by_id.get(str(req_id)) if req_id else eg_by_id.get(str(eg_id)) if eg_id else None
        pinned_sat = bool(_get(src_obj, "pinToSaturday", "pin_to_saturday", False)) if src_obj else False
        if pinned_sat and "SAT" in working_days and sat_cap > 0 and "SAT" not in eff_days:
            hard.append(
                ValidationIssue(
                    severity="HARD",
                    code="PINNED_SATURDAY_NOT_MET",
                    message=(
                        f"Placement '{pid}' is pinned to Saturday, so it must be in P1–P{sat_cap} "
                        f"and include SAT."
                    ),
                    day="SAT",
                    period_number=p_start,
                    placement_ids=[pid],
                    entity_ids=sec_ids + subj_ids,
                )
            )
        elif (
            "SAT" in days
            and "SAT" in working_days
            and 0 < sat_cap < weekday_cap
            and "SAT" not in eff_days
            and len(days) < len(working_days)
        ):
            soft.append(
                ValidationIssue(
                    severity="SOFT",
                    code="HALF_DAY_SATURDAY_SLICE_SKIPPED",
                    message=(
                        f"Split placement '{pid}' includes SAT, but Period {p_start} is skipped on "
                        f"half-day Saturday (P1–P{sat_cap}); effective days: {', '.join(eff_days)}."
                    ),
                    day="SAT",
                    period_number=p_start,
                    placement_ids=[pid],
                    entity_ids=sec_ids + subj_ids,
                )
            )

        # Register day-by-day occupancy ONLY on effective active days
        for day in eff_days:
            for sec_id in sec_ids:
                for p in range(p_start, p_start + span):
                    section_day_period[(sec_id, day, p)].append(pid)
                if not is_elective and subj_ids:
                    section_day_subjects[(sec_id, day)].append((p_start, span, subj_ids[0], pid))

            for tid in dict.fromkeys(teacher_ids):
                t = teachers.get(tid)
                if t is not None:
                    allowed = _get(t, "allowedShiftIds", "allowed_shift_ids", [])
                    if allowed and shift_id not in allowed:
                        hard.append(
                            ValidationIssue(
                                severity="HARD",
                                code="TEACHER_SHIFT_NOT_ALLOWED",
                                message=f"Teacher '{t.get('name', tid)}' is not assigned to shift '{shift_id}'.",
                                day=day,  # type: ignore[arg-type]
                                period_number=p_start,
                                placement_ids=[pid],
                                entity_ids=[tid],
                            )
                        )
                    if not is_teacher_available_for_window(t, day, window):
                        hard.append(
                            ValidationIssue(
                                severity="HARD",
                                code="TEACHER_UNAVAILABLE",
                                message=(
                                    f"Teacher '{t.get('name', tid)}' is unavailable on {day} "
                                    f"during Period {p_start} (span {span})."
                                ),
                                day=day,  # type: ignore[arg-type]
                                period_number=p_start,
                                placement_ids=[pid],
                                entity_ids=[tid],
                            )
                        )
                teacher_day_intervals[(tid, day)].append(
                    (pid, window[0], window[1], shift_id, p_start, span)
                )
                teacher_day_periods[(tid, day)] += span
                teacher_week_periods[tid] += span

            for rid in res_ids:
                resource_day_intervals[(rid, day)].append((pid, window[0], window[1]))

    # 2. Section clashes (per active day & period)
    reported_sec_pairs: set[tuple[str, int, tuple[str, ...]]] = set()
    for (sec_id, day, p), pids in section_day_period.items():
        if len(pids) > 1:
            key = (sec_id, p, tuple(sorted(set(pids))))
            if key in reported_sec_pairs:
                continue
            reported_sec_pairs.add(key)
            sec_name = sections.get(sec_id, {}).get("name", sec_id)
            hard.append(
                ValidationIssue(
                    severity="HARD",
                    code="SECTION_CLASH",
                    message=(
                        f"Section '{sec_name}' has overlapping lessons at Period {p} on {day}."
                    ),
                    day=day,  # type: ignore[arg-type]
                    period_number=p,
                    placement_ids=sorted(set(pids)),
                    entity_ids=[sec_id],
                )
            )

    # 3. Teacher clashes (per active day, including split days & cross-shift overlaps)
    reported_t_pairs: set[tuple[str, str, str]] = set()
    for (tid, day), ivs in teacher_day_intervals.items():
        t_name = teachers.get(tid, {}).get("name", tid)
        n = len(ivs)
        for i in range(n):
            for j in range(i + 1, n):
                p1_id, s1, e1, _, per1, _ = ivs[i]
                p2_id, s2, e2, _, _, _ = ivs[j]
                if intervals_overlap((s1, e1), (s2, e2)):
                    pair = (tid, min(p1_id, p2_id), max(p1_id, p2_id))
                    if pair in reported_t_pairs:
                        continue
                    reported_t_pairs.add(pair)
                    hard.append(
                        ValidationIssue(
                            severity="HARD",
                            code="TEACHER_CLASH",
                            message=(
                                f"Teacher '{t_name}' is double-booked on {day} "
                                f"(placements {p1_id} and {p2_id} overlap in time)."
                            ),
                            day=day,  # type: ignore[arg-type]
                            period_number=per1,
                            placement_ids=sorted({p1_id, p2_id}),
                            entity_ids=[tid],
                        )
                    )

    # 4. Resource capacity clashes (per active day, cross-shift safe)
    reported_r_keys: set[tuple[str, tuple[str, ...]]] = set()
    for (rid, day), ivs in resource_day_intervals.items():
        res = resources.get(rid, {"name": rid, "capacity": 1})
        cap = int(res.get("capacity", 1))
        events: list[tuple[int, int, str]] = []
        for pid, s_min, e_min in ivs:
            events.append((s_min, 1, pid))
            events.append((e_min, -1, pid))
        events.sort(key=lambda x: (x[0], x[1]))
        active: list[str] = []
        for _, delta, pid in events:
            if delta == 1:
                active.append(pid)
                if len(active) > cap:
                    rkey = (rid, tuple(sorted(set(active))))
                    if rkey not in reported_r_keys:
                        reported_r_keys.add(rkey)
                        hard.append(
                            ValidationIssue(
                                severity="HARD",
                                code="RESOURCE_CAPACITY_EXCEEDED",
                                message=(
                                    f"Resource '{res.get('name', rid)}' capacity ({cap}) exceeded "
                                    f"on {day} ({len(active)} concurrent bookings)."
                                ),
                                day=day,  # type: ignore[arg-type]
                                placement_ids=sorted(set(active)),
                                entity_ids=[rid],
                            )
                        )
            else:
                if pid in active:
                    active.remove(pid)

    # 5. Teacher DAILY & WEEKLY limits (including split days & electives)
    for (tid, day), total in teacher_day_periods.items():
        t = teachers.get(tid)
        if t is None:
            continue
        max_day = int(_get(t, "maxPeriodsPerDay", "max_periods_per_day", 6))
        if total > max_day:
            hard.append(
                ValidationIssue(
                    severity="HARD",
                    code="TEACHER_DAILY_LIMIT_EXCEEDED",
                    message=(
                        f"Teacher '{t.get('name', tid)}' has {total} periods on {day}, "
                        f"exceeding daily limit of {max_day}."
                    ),
                    day=day,  # type: ignore[arg-type]
                    entity_ids=[tid],
                )
            )

    for tid, total in teacher_week_periods.items():
        t = teachers.get(tid)
        if t is None:
            continue
        max_week = int(_get(t, "maxPeriodsPerWeek", "max_periods_per_week", 34))
        if total > max_week:
            hard.append(
                ValidationIssue(
                    severity="HARD",
                    code="TEACHER_WEEKLY_LIMIT_EXCEEDED",
                    message=(
                        f"Teacher '{t.get('name', tid)}' has {total} effective periods/week, "
                        f"exceeding weekly limit of {max_week}."
                    ),
                    entity_ids=[tid],
                )
            )

    # 6. Soft: Teacher max consecutive periods (break-aware, per shift/day)
    reported_t_consec: set[tuple[str, str]] = set()
    for (tid, day), ivs in teacher_day_intervals.items():
        t = teachers.get(tid)
        if t is None:
            continue
        max_consec = int(_get(t, "maxConsecutivePeriods", "max_consecutive_periods", 3))
        by_shift: dict[str, set[int]] = defaultdict(set)
        for _, _, _, sh_id, p_start, span in ivs:
            for p in range(p_start, p_start + span):
                by_shift[sh_id].add(p)
        for sh_id, pset in by_shift.items():
            sh = shifts.get(sh_id)
            if not sh:
                continue
            pmap = get_period_slots_by_number(sh)
            sorted_p = sorted(pset)
            run = 1
            max_run = 1 if sorted_p else 0
            for i in range(1, len(sorted_p)):
                prev_pos = pmap.get(sorted_p[i - 1], (-99, {}))[0]
                curr_pos = pmap.get(sorted_p[i], (-99, {}))[0]
                if sorted_p[i] == sorted_p[i - 1] + 1 and curr_pos == prev_pos + 1:
                    run += 1
                    max_run = max(max_run, run)
                else:
                    run = 1
            if max_run > max_consec and (tid, day) not in reported_t_consec:
                reported_t_consec.add((tid, day))
                soft.append(
                    ValidationIssue(
                        severity="SOFT",
                        code="TEACHER_MAX_CONSECUTIVE_EXCEEDED",
                        message=(
                            f"Teacher '{t.get('name', tid)}' teaches {max_run} consecutive periods "
                            f"without a break on {day} (recommended max: {max_consec})."
                        ),
                        day=day,  # type: ignore[arg-type]
                        entity_ids=[tid],
                    )
                )

    # 7. Soft: Same non-lab single-period subject back-to-back in a half-day
    reported_sub_consec: set[tuple[str, str, int]] = set()
    for (sec_id, day), items in section_day_subjects.items():
        sec = sections.get(sec_id, {})
        sec_name = sec.get("name", sec_id)
        sh = shifts.get(_get(sec, "shiftId", "shift_id", ""))
        pmap = get_period_slots_by_number(sh) if sh else {}
        by_subj: dict[str, list[tuple[int, int, str]]] = defaultdict(list)
        for p_start, span, subj_id, pid in items:
            by_subj[subj_id].append((p_start, span, pid))
        for subj_id, occs in by_subj.items():
            subj = subjects.get(subj_id, {})
            if subj.get("category") == "LAB" or int(_get(subj, "defaultBlockSize", "default_block_size", 1)) > 1:
                continue
            if len(occs) > 1:
                occs_sorted = sorted(occs, key=lambda x: x[0])
                for i in range(len(occs_sorted) - 1):
                    end_p = occs_sorted[i][0] + occs_sorted[i][1] - 1
                    next_p = occs_sorted[i + 1][0]
                    if next_p == end_p + 1:
                        pos_a = pmap.get(end_p, (-99, {}))[0]
                        pos_b = pmap.get(next_p, (-99, {}))[0]
                        if not pmap or pos_b == pos_a + 1:
                            key = (sec_id, subj_id, occs_sorted[i][0])
                            if key not in reported_sub_consec:
                                reported_sub_consec.add(key)
                                soft.append(
                                    ValidationIssue(
                                        severity="SOFT",
                                        code="SAME_SUBJECT_CONSECUTIVE",
                                        message=(
                                            f"Section '{sec_name}' has back-to-back "
                                            f"'{subj.get('name', subj_id)}' periods (P{end_p}–P{next_p}) on {day}."
                                        ),
                                        day=day,  # type: ignore[arg-type]
                                        period_number=occs_sorted[i][0],
                                        placement_ids=[occs_sorted[i][2], occs_sorted[i + 1][2]],
                                        entity_ids=[sec_id, subj_id],
                                    )
                                )
                            break

    # 8. Hard: Synchronized stream blocks (`streamSyncGroupId`) must run in the same period row
    stream_sync_periods: dict[str, list[tuple[int, str, list[str]]]] = defaultdict(list)
    for pl in raw_placements:
        ssg = _get(pl, "streamSyncGroupId", "stream_sync_group_id")
        if not ssg:
            req_id = _get(pl, "requirementId", "requirement_id")
            if req_id and str(req_id) in req_by_id:
                ssg = _get(req_by_id[str(req_id)], "streamSyncGroupId", "stream_sync_group_id")
        if ssg:
            p_start = int(_get(pl, "periodNumber", "period_number", 0))
            pid = str(_get(pl, "id", "id", ""))
            sec_ids = list(_get(pl, "sectionIds", "section_ids", []))
            stream_sync_periods[str(ssg)].append((p_start, pid, sec_ids))

    for ssg, entries in stream_sync_periods.items():
        distinct_periods = sorted({p for p, _, _ in entries})
        if len(distinct_periods) > 1:
            all_pids = [pid for _, pid, _ in entries]
            all_secs = list(dict.fromkeys(sid for _, _, sids in entries for sid in sids))
            sec_names = [sections.get(sid, {}).get("name", sid) for sid in all_secs]
            hard.append(
                ValidationIssue(
                    severity="HARD",
                    code="STREAM_SYNC_MISALIGNED",
                    message=(
                        f"Synchronized stream block across {', '.join(sec_names)} is split across "
                        f"different periods (P{', P'.join(str(p) for p in distinct_periods)}). "
                        f"Stream-specific subjects in the same block must stay in the same period row."
                    ),
                    period_number=distinct_periods[0],
                    placement_ids=all_pids,
                    entity_ids=all_secs,
                )
            )

    return hard, soft
