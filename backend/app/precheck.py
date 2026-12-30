"""Deterministic pre-solve bottleneck & free-period analyzer for Daily-Master model.

Checks BEFORE CP-SAT runs:
- Locked placement conflicts
- Unassigned teachers
- Section daily/weekly overload AND free periods (highlights any class that will have free slots!)
- Teacher weekly overload & availability shortage (accounting for split days, electives, and half-day Saturday)
- Resource capacity shortage
- Class Teacher Period-1 overlap across sections
- Saturday-pinned capacity vs saturdayPeriods
"""

from __future__ import annotations

from collections import defaultdict

from app.schemas import BottleneckItem, TimetableInput
from app.validator import (
    get_block_time_window,
    get_shift_active_periods,
    intervals_overlap,
    is_teacher_available_for_window,
    validate_schedule,
)


def _max_non_overlapping_count(windows: list[tuple[int, int]]) -> int:
    if not windows:
        return 0
    ordered = sorted(windows, key=lambda w: (w[1], w[0]))
    count = 0
    last_end = -1
    for start, end in ordered:
        if start >= last_end:
            count += 1
            last_end = end
    return count


def _demand_min_and_max_days(
    working_days: list[str],
    days_per_week: int | None,
    fixed_days: list[str] | None,
    pin_to_saturday: bool,
    has_half_day_sat: bool,
) -> tuple[int, int]:
    """Return (min_effective_days, max_effective_days) for a demand."""
    if fixed_days is not None:
        valid = [d for d in fixed_days if d in working_days]
        if has_half_day_sat and "SAT" in valid and not pin_to_saturday:
            return max(0, len(valid) - 1), len(valid)
        return len(valid), len(valid)
    if days_per_week is not None:
        return days_per_week, days_per_week
    # Full week: runs 5 days if placed in P5..P8 on half-day Sat, or 6 days if in P1..P4
    full = len(working_days)
    if has_half_day_sat and not pin_to_saturday:
        return max(1, full - 1), full
    return full, full


def run_precheck(data: TimetableInput) -> list[BottleneckItem]:
    bottlenecks: list[BottleneckItem] = []
    raw_dict = data.model_dump(by_alias=True)
    shifts_dict = {s["id"]: s for s in raw_dict["shifts"]}
    teachers_dict = {t["id"]: t for t in raw_dict["teachers"]}
    sections_by_id = {s.id: s for s in data.sections}
    resources_by_id = {r.id: r for r in data.resources}
    subjects_by_id = {s.id: s for s in data.subjects}
    working_days = list(data.working_days)

    # 1. Locked placement conflicts
    if data.locked_placements:
        lock_hard, _ = validate_schedule(
            raw_dict,
            [p.model_dump(by_alias=True) for p in data.locked_placements],
        )
        for issue in lock_hard:
            bottlenecks.append(
                BottleneckItem(
                    code=f"LOCK_{issue.code}",
                    severity="HARD",
                    message=f"Locked placement conflict: {issue.message}",
                    entity_ids=issue.entity_ids,
                )
            )

    # 2. Missing teachers
    unassigned = [r for r in data.requirements if not r.teacher_id]
    if unassigned:
        bottlenecks.append(
            BottleneckItem(
                code="UNASSIGNED_TEACHERS",
                severity="HARD",
                message=(
                    f"{len(unassigned)} curriculum requirement(s) have no teacher assigned. "
                    f"Assign teachers or run Auto-Assign first."
                ),
                entity_ids=[r.id for r in unassigned[:10]],
            )
        )

    # 3. Section capacity vs demand (BOTH overload AND free-period highlight!)
    section_min_day_periods: dict[str, int] = defaultdict(int)
    section_max_day_periods: dict[str, int] = defaultdict(int)
    section_sat_pinned_periods: dict[str, int] = defaultdict(int)
    section_fixed_day_load: dict[tuple[str, str], int] = defaultdict(int)

    for req in data.requirements:
        sec = sections_by_id.get(req.section_id)
        if not sec:
            continue
        sh = shifts_dict.get(sec.shift_id)
        if not sh:
            continue
        sat_p = get_shift_active_periods(sh, "SAT", working_days)
        wk_p = int(sh["weekdayPeriods"])
        has_half_sat = 0 < sat_p < wk_p
        lo_d, hi_d = _demand_min_and_max_days(
            working_days, req.days_per_week, req.fixed_days, req.pin_to_saturday, has_half_sat
        )
        section_min_day_periods[sec.id] += lo_d * req.periods_per_day
        section_max_day_periods[sec.id] += hi_d * req.periods_per_day
        if req.pin_to_saturday:
            section_sat_pinned_periods[sec.id] += req.periods_per_day
        if req.fixed_days:
            for d in req.fixed_days:
                if d in working_days:
                    section_fixed_day_load[(sec.id, d)] += req.periods_per_day
        elif req.days_per_week is None:
            for d in working_days:
                if d != "SAT":
                    section_fixed_day_load[(sec.id, d)] += req.periods_per_day

    for grp in data.elective_groups:
        sh = shifts_dict.get(grp.shift_id)
        if not sh:
            continue
        sat_p = get_shift_active_periods(sh, "SAT", working_days)
        wk_p = int(sh["weekdayPeriods"])
        has_half_sat = 0 < sat_p < wk_p
        lo_d, hi_d = _demand_min_and_max_days(
            working_days, grp.days_per_week, grp.fixed_days, grp.pin_to_saturday, has_half_sat
        )
        for sid in grp.section_ids:
            section_min_day_periods[sid] += lo_d * grp.periods_per_day
            section_max_day_periods[sid] += hi_d * grp.periods_per_day
            if grp.pin_to_saturday:
                section_sat_pinned_periods[sid] += grp.periods_per_day
            if grp.fixed_days:
                for d in grp.fixed_days:
                    if d in working_days:
                        section_fixed_day_load[(sid, d)] += grp.periods_per_day
            elif grp.days_per_week is None:
                for d in working_days:
                    if d != "SAT":
                        section_fixed_day_load[(sid, d)] += grp.periods_per_day

    for sec in data.sections:
        sh = shifts_dict.get(sec.shift_id)
        if not sh:
            continue
        avail_total = sum(get_shift_active_periods(sh, d, working_days) for d in working_days)
        sat_p = get_shift_active_periods(sh, "SAT", working_days)
        wk_p = int(sh["weekdayPeriods"])

        if section_min_day_periods[sec.id] > avail_total:
            bottlenecks.append(
                BottleneckItem(
                    code="SECTION_SLOT_SHORTAGE",
                    severity="HARD",
                    message=(
                        f"Section '{sec.name}' requests at least {section_min_day_periods[sec.id]} "
                        f"period-days/week, exceeding shift capacity of {avail_total}."
                    ),
                    entity_ids=[sec.id],
                )
            )
        elif section_max_day_periods[sec.id] < avail_total:
            free_cnt = avail_total - section_max_day_periods[sec.id]
            bottlenecks.append(
                BottleneckItem(
                    code="FREE_PERIOD_DETECTED",
                    severity="INFO",
                    message=(
                        f"Section '{sec.name}' has {section_max_day_periods[sec.id]}/{avail_total} "
                        f"period-days scheduled — {free_cnt} free period(s) will show as 'Free' in the grid."
                    ),
                    entity_ids=[sec.id],
                )
            )

        if "SAT" in working_days and sat_p > 0 and section_sat_pinned_periods[sec.id] > sat_p:
            bottlenecks.append(
                BottleneckItem(
                    code="SATURDAY_PIN_OVERLOAD",
                    severity="HARD",
                    message=(
                        f"Section '{sec.name}' pins {section_sat_pinned_periods[sec.id]} periods/day "
                        f"to Saturday, exceeding half-day Saturday capacity ({sat_p} periods)."
                    ),
                    entity_ids=[sec.id],
                )
            )

        # Check weekday fixed overload
        for d in working_days:
            cap_d = get_shift_active_periods(sh, d, working_days)
            if section_fixed_day_load.get((sec.id, d), 0) > cap_d:
                bottlenecks.append(
                    BottleneckItem(
                        code="SECTION_DAY_OVERLOAD",
                        severity="HARD",
                        message=(
                            f"Section '{sec.name}' has {section_fixed_day_load[(sec.id, d)]} periods "
                            f"on {d}, exceeding shift limit of {cap_d}."
                        ),
                        entity_ids=[sec.id],
                    )
                )
                break

        # Check Saturday-only demand when Saturday has 0 periods
        if sat_p == 0:
            for req in data.requirements:
                if req.section_id == sec.id and req.fixed_days == ["SAT"]:
                    bottlenecks.append(
                        BottleneckItem(
                            code="SUBJECT_ONLY_IN_SKIPPED_SATURDAY_PERIOD",
                            severity="HARD",
                            message=(
                                f"Requirement '{req.id}' in '{sec.name}' runs only on SAT, "
                                f"but shift '{sh['name']}' has 0 Saturday periods."
                            ),
                            entity_ids=[sec.id, req.id],
                        )
                    )

    # 4. Teacher weekly load & availability checks (including split days & electives)
    teacher_min_load: dict[str, int] = defaultdict(int)
    teacher_shifts_used: dict[str, set[str]] = defaultdict(set)
    teacher_sat_pinned_by_shift: dict[tuple[str, str], int] = defaultdict(int)

    for req in data.requirements:
        if not req.teacher_id:
            continue
        sec = sections_by_id.get(req.section_id)
        if not sec:
            continue
        sh = shifts_dict.get(sec.shift_id)
        if not sh:
            continue
        sat_p = get_shift_active_periods(sh, "SAT", working_days)
        wk_p = int(sh["weekdayPeriods"])
        lo_d, _ = _demand_min_and_max_days(
            working_days, req.days_per_week, req.fixed_days, req.pin_to_saturday, 0 < sat_p < wk_p
        )
        teacher_min_load[req.teacher_id] += lo_d * req.periods_per_day
        teacher_shifts_used[req.teacher_id].add(sec.shift_id)
        if req.pin_to_saturday:
            teacher_sat_pinned_by_shift[(req.teacher_id, sec.shift_id)] += req.periods_per_day

    for grp in data.elective_groups:
        sh = shifts_dict.get(grp.shift_id)
        if not sh:
            continue
        sat_p = get_shift_active_periods(sh, "SAT", working_days)
        wk_p = int(sh["weekdayPeriods"])
        lo_d, _ = _demand_min_and_max_days(
            working_days, grp.days_per_week, grp.fixed_days, grp.pin_to_saturday, 0 < sat_p < wk_p
        )
        for opt in grp.options:
            teacher_min_load[opt.teacher_id] += lo_d * grp.periods_per_day
            teacher_shifts_used[opt.teacher_id].add(grp.shift_id)
            if grp.pin_to_saturday:
                teacher_sat_pinned_by_shift[(opt.teacher_id, grp.shift_id)] += grp.periods_per_day

    if "SAT" in working_days:
        for (tid, sh_id), pinned_cnt in teacher_sat_pinned_by_shift.items():
            sh = shifts_dict.get(sh_id)
            sat_p = get_shift_active_periods(sh, "SAT", working_days) if sh else 0
            if sat_p > 0 and pinned_cnt > sat_p:
                t_name = teachers_dict.get(tid, {}).get("name", tid)
                bottlenecks.append(
                    BottleneckItem(
                        code="TEACHER_SATURDAY_PIN_OVERLOAD",
                        severity="HARD",
                        message=(
                            f"Teacher '{t_name}' has {pinned_cnt} periods/day pinned to Saturday "
                            f"in shift '{sh['name']}', exceeding Saturday capacity ({sat_p} periods)."
                        ),
                        entity_ids=[tid, sh_id],
                    )
                )

    for t in data.teachers:
        min_load = teacher_min_load.get(t.id, 0)
        if min_load == 0:
            continue
        if min_load > t.max_periods_per_week:
            over_by = min_load - t.max_periods_per_week
            bottlenecks.append(
                BottleneckItem(
                    code="TEACHER_WEEKLY_OVERLOAD",
                    severity="HARD",
                    message=(
                        f"{t.name} is assigned {min_load} periods a week, but their limit is "
                        f"{t.max_periods_per_week}. Give {over_by} periods to another teacher "
                        f"or raise their weekly limit."
                    ),
                    entity_ids=[t.id],
                )
            )

        if t.allowed_shift_ids:
            disallowed = teacher_shifts_used[t.id] - set(t.allowed_shift_ids)
            if disallowed:
                bottlenecks.append(
                    BottleneckItem(
                        code="TEACHER_SHIFT_MISMATCH",
                        severity="HARD",
                        message=(
                            f"Teacher '{t.name}' is assigned to shift(s) {sorted(disallowed)}, "
                            f"outside allowed shifts."
                        ),
                        entity_ids=[t.id],
                    )
                )

        # Compute max non-overlapping available slots per week within daily caps
        t_dict = teachers_dict[t.id]
        usable_shifts = (
            [s for s in t.allowed_shift_ids if s in shifts_dict]
            if t.allowed_shift_ids
            else list(shifts_dict.keys())
        )
        weekly_avail_cap = 0
        for d in working_days:
            day_wins: list[tuple[int, int]] = []
            for sh_id in usable_shifts:
                sh = shifts_dict[sh_id]
                cap_d = get_shift_active_periods(sh, d, working_days)
                for p in range(1, cap_d + 1):
                    win, err = get_block_time_window(sh, p, 1)
                    if win and not err and is_teacher_available_for_window(t_dict, d, win):
                        day_wins.append(win)
            weekly_avail_cap += min(t.max_periods_per_day, _max_non_overlapping_count(day_wins))

        if min_load > weekly_avail_cap:
            over_by = min_load - weekly_avail_cap
            # Identify specific unavailable days if teacher has custom availability
            unavail_note = ""
            if t.availability is not None:
                day_names = {"MON": "Monday", "TUE": "Tuesday", "WED": "Wednesday", "THU": "Thursday", "FRI": "Friday", "SAT": "Saturday"}
                missing_days = [day_names[d] for d in working_days if not t.availability.get(d)]
                if missing_days:
                    unavail_note = f" They are not free on {', '.join(missing_days)}."
            bottlenecks.append(
                BottleneckItem(
                    code="TEACHER_AVAILABILITY_SHORTAGE",
                    severity="HARD",
                    message=(
                        f"{t.name} ({t.short_code}) needs {min_load} periods a week, but only "
                        f"{weekly_avail_cap} fit in their free hours and daily limit ({t.max_periods_per_day}/day).{unavail_note} "
                        f"Give {over_by} periods to another teacher or open more free hours."
                    ),
                    entity_ids=[t.id],
                )
            )

    # 5. Shared resource capacity
    res_min_load: dict[str, int] = defaultdict(int)
    for req in data.requirements:
        sec = sections_by_id.get(req.section_id)
        subj = subjects_by_id.get(req.subject_id)
        rid = req.resource_id or (subj.required_resource_id if subj else None)
        if not rid or not sec or sec.shift_id not in shifts_dict:
            continue
        sh = shifts_dict[sec.shift_id]
        sat_p = get_shift_active_periods(sh, "SAT", working_days)
        lo_d, _ = _demand_min_and_max_days(
            working_days, req.days_per_week, req.fixed_days, req.pin_to_saturday, 0 < sat_p < int(sh["weekdayPeriods"])
        )
        res_min_load[rid] += lo_d * req.periods_per_day

    for grp in data.elective_groups:
        sh = shifts_dict.get(grp.shift_id)
        if not sh:
            continue
        sat_p = get_shift_active_periods(sh, "SAT", working_days)
        lo_d, _ = _demand_min_and_max_days(
            working_days, grp.days_per_week, grp.fixed_days, grp.pin_to_saturday, 0 < sat_p < int(sh["weekdayPeriods"])
        )
        for opt in grp.options:
            subj = subjects_by_id.get(opt.subject_id)
            rid = opt.resource_id or (subj.required_resource_id if subj else None)
            if rid:
                res_min_load[rid] += lo_d * grp.periods_per_day

    for rid, demand in res_min_load.items():
        res = resources_by_id.get(rid)
        if not res:
            continue
        cap_total = 0
        for d in working_days:
            day_wins: list[tuple[int, int]] = []
            for sh in shifts_dict.values():
                for p in range(1, get_shift_active_periods(sh, d, working_days) + 1):
                    win, err = get_block_time_window(sh, p, 1)
                    if win and not err:
                        day_wins.append(win)
            cap_total += _max_non_overlapping_count(day_wins) * res.capacity
        if demand > cap_total:
            bottlenecks.append(
                BottleneckItem(
                    code="RESOURCE_CAPACITY_SHORTAGE",
                    severity="HARD",
                    message=(
                        f"Resource '{res.name}' (capacity {res.capacity}) needs at least {demand} "
                        f"period-days/week, but only {cap_total} non-overlapping slot-units exist."
                    ),
                    entity_ids=[rid],
                )
            )

    # 6. Class Teacher overlapping Period-1 conflicts
    ct_sections: dict[str, list[tuple[str, str, int]]] = defaultdict(list)
    for sec in data.sections:
        if sec.class_teacher_id:
            ct_sections[sec.class_teacher_id].append(
                (sec.id, sec.shift_id, sec.class_teacher_period)
            )
    for tid, entries in ct_sections.items():
        if len(entries) < 2:
            continue
        t_name = teachers_dict.get(tid, {}).get("name", tid)
        for i in range(len(entries)):
            for j in range(i + 1, len(entries)):
                s1_id, sh1_id, p1 = entries[i]
                s2_id, sh2_id, p2 = entries[j]
                w1, _ = get_block_time_window(shifts_dict[sh1_id], p1, 1)
                w2, _ = get_block_time_window(shifts_dict[sh2_id], p2, 1)
                if w1 and w2 and intervals_overlap(w1, w2):
                    bottlenecks.append(
                        BottleneckItem(
                            code="CLASS_TEACHER_OVERLAP",
                            severity="HARD",
                            message=(
                                f"Teacher '{t_name}' is Class Teacher for both "
                                f"'{sections_by_id[s1_id].name}' and '{sections_by_id[s2_id].name}' "
                                f"in overlapping Period 1 slots."
                            ),
                            entity_ids=[tid, s1_id, s2_id],
                        )
                    )

    # 7. Stream balance check (Classes 11 & 12 streams sharing a streamGroupId)
    streams_by_group: dict[str, list] = defaultdict(list)
    for sec in data.sections:
        if sec.stream_group_id:
            streams_by_group[sec.stream_group_id].append(sec)

    for grp_id, grp_secs in streams_by_group.items():
        if len(grp_secs) < 2:
            continue
        loads = {s.id: section_max_day_periods.get(s.id, 0) for s in grp_secs}
        max_load = max(loads.values())
        min_load = min(loads.values())
        if max_load > min_load:
            lighter = [s for s in grp_secs if loads[s.id] < max_load]
            heavier = [s for s in grp_secs if loads[s.id] == max_load]
            light_names = ", ".join(s.stream_name or s.name for s in lighter)
            heavy_names = ", ".join(s.stream_name or s.name for s in heavier)
            diff = max_load - min_load
            grade = grp_secs[0].grade
            bottlenecks.append(
                BottleneckItem(
                    code="STREAM_UNEQUAL_SUBJECT_COUNT",
                    severity="INFO",
                    message=(
                        f"Class {grade} streams have unequal subject loads: {light_names} "
                        f"has {diff} fewer period-days per week than {heavy_names}. "
                        f"Extra synchronized stream slots will show as Free unless you add an optional subject."
                    ),
                    entity_ids=[s.id for s in lighter],
                )
            )

    return bottlenecks
