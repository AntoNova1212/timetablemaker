"""Google OR-Tools CP-SAT Solver for the Daily-Master Timetable Model (Slotify).

One Master Grid per shift:
- Columns = Classes/Sections; Rows = Periods (with Assembly/Recess/Lunch).
- Full-week subjects occupy a single period across all active working days.
- Split-day subjects specify either `daysPerWeek` (solver picks the exact days!)
  or optional `fixedDays`, and automatically share periods on disjoint days.
- Half-day Saturdays use periods 1..saturdayPeriods of the same grid; subjects
  can be pinned to Saturday (`pinToSaturday=True`), and Saturday-only subjects
  are never placed in skipped periods.
- Enforces day-aware teacher & room no-clash across same shift AND overlapping
  shifts, plus exact daily AND weekly teacher limits (accounting for splits,
  electives, and half-day Saturday skips).
- Includes unplaced-period slack variables from the start, reports pre-check
  bottlenecks + free slots + actual periods/week, and distinguishes timeouts
  ("timed out, retry") from constraint conflicts.
"""

from __future__ import annotations

import time
from collections import defaultdict
from dataclasses import dataclass
from typing import Any

from ortools.sat.python import cp_model

from app.config import Settings, get_settings
from app.precheck import run_precheck
from app.schemas import (
    BottleneckItem,
    DayOfWeek,
    GradeParityDiscrepancy,
    MasterPlacement,
    SolveMetrics,
    SolveOptions,
    SolveResponse,
    SolveStatus,
    SubjectWeeklySummary,
    TimetableInput,
    UnplacedItem,
    ValidationIssue,
)
from app.validator import (
    DAY_ORDER,
    compute_free_slots,
    get_block_time_window,
    get_effective_days,
    get_period_slots_by_number,
    get_shift_active_periods,
    intervals_overlap,
    is_teacher_available_for_window,
    validate_schedule,
)

OPEN_SLACK_UNPLACED_WEIGHT = 1_000
OPEN_SLACK_CT_MISS_WEIGHT = 50
GRADE_PARITY_WEIGHT = 500
SPLIT_SCATTER_WEIGHT = 150
TEACHER_CONSEC_WEIGHT = 40
SAME_SUBJ_CONSEC_WEIGHT = 80
HALF_DAY_SAT_SKIP_WEIGHT = 25
DAY_CONTIGUITY_WEIGHT = 6
PACK_SPLIT_PERIOD_WEIGHT = 5


class _ZeroOrPlateauCallback(cp_model.CpSolverSolutionCallback):
    def __init__(self, plateau_seconds: float = 1.0) -> None:
        super().__init__()
        self._plateau_seconds = plateau_seconds
        self._best_obj: float | None = None
        self._last_improve_wall: float = 0.0

    def on_solution_callback(self) -> None:
        obj = self.ObjectiveValue()
        now = self.WallTime()
        if obj <= 0:
            self.StopSearch()
            return
        if self._best_obj is None or obj < self._best_obj:
            self._best_obj = obj
            self._last_improve_wall = now
        elif now - self._last_improve_wall >= self._plateau_seconds:
            self.StopSearch()


@dataclass(frozen=True)
class DemandUnit:
    demand_id: str
    kind: str  # "REQUIREMENT" | "ELECTIVE_GROUP"
    label: str
    shift_id: str
    block_size: int
    num_blocks: int
    days_per_week: int  # target active days per week when flexible
    fixed_days: tuple[DayOfWeek, ...] | None  # None -> full-week if is_full_week else flexible
    is_full_week: bool
    pin_to_saturday: bool
    split_group_id: str | None
    stream_sync_group_id: str | None
    section_ids: tuple[str, ...]
    subject_ids: tuple[str, ...]
    teacher_ids: tuple[str, ...]
    resource_ids: tuple[str, ...]
    is_lab: bool


def _maximal_interval_cliques(items: list[tuple[Any, int, int]]) -> list[list[Any]]:
    if not items:
        return []
    unique_starts = sorted({s for _, s, _ in items})
    raw_cliques: list[set[int]] = []
    for t in unique_starts:
        active = {idx for idx, (_, s, e) in enumerate(items) if s <= t < e}
        if active:
            raw_cliques.append(active)
    maximal: list[set[int]] = []
    for c in sorted(raw_cliques, key=len, reverse=True):
        if not any(c <= existing for existing in maximal):
            maximal.append(c)
    return [[items[idx][0] for idx in sorted(c)] for c in maximal]


def _sanitize_locked_placements(
    data: TimetableInput,
    raw_dict: dict[str, Any],
) -> tuple[list[MasterPlacement], list[BottleneckItem]]:
    accepted: list[MasterPlacement] = []
    accepted_dicts: list[dict[str, Any]] = []
    extra_notes: list[BottleneckItem] = []

    for lock in data.locked_placements:
        cand = lock.model_dump(by_alias=True)
        hard_issues, _ = validate_schedule(raw_dict, accepted_dicts + [cand])
        lock_issues = [
            i for i in hard_issues if i.code != "PERIODS_NOT_DIVISIBLE_BY_BLOCK_SIZE"
        ]
        if not lock_issues:
            accepted.append(lock)
            accepted_dicts.append(cand)
        else:
            extra_notes.append(
                BottleneckItem(
                    code="IGNORED_CONFLICTING_LOCK",
                    severity="HARD",
                    message=(
                        f"Ignored locked placement '{lock.id}' because it conflicts "
                        f"with hard constraints: {lock_issues[0].message}"
                    ),
                    entity_ids=lock_issues[0].entity_ids,
                )
            )
    return accepted, extra_notes


def _build_demands(data: TimetableInput) -> list[DemandUnit]:
    sections_by_id = {s.id: s for s in data.sections}
    subjects_by_id = {s.id: s for s in data.subjects}
    working_days = list(data.working_days)
    demands: list[DemandUnit] = []

    for req in data.requirements:
        sec = sections_by_id.get(req.section_id)
        subj = subjects_by_id.get(req.subject_id)
        if sec is None or subj is None:
            continue
        rid = req.resource_id or subj.required_resource_id
        teacher_ids = (req.teacher_id,) if req.teacher_id else ()
        resource_ids = (rid,) if rid else ()

        fixed = tuple(d for d in req.fixed_days if d in working_days) if req.fixed_days else None
        is_full = fixed is None and (
            req.days_per_week is None or req.days_per_week >= len(working_days)
        )
        dpw = (
            len(fixed)
            if fixed is not None
            else (len(working_days) if is_full else int(req.days_per_week or len(working_days)))
        )

        demands.append(
            DemandUnit(
                demand_id=req.id,
                kind="REQUIREMENT",
                label=f"{sec.name} - {subj.name}",
                shift_id=sec.shift_id,
                block_size=req.block_size,
                num_blocks=req.periods_per_day // req.block_size,
                days_per_week=dpw,
                fixed_days=fixed,
                is_full_week=is_full,
                pin_to_saturday=req.pin_to_saturday,
                split_group_id=req.split_group_id,
                stream_sync_group_id=req.stream_sync_group_id,
                section_ids=(sec.id,),
                subject_ids=(subj.id,),
                teacher_ids=teacher_ids,
                resource_ids=resource_ids,
                is_lab=(subj.category == "LAB" or req.block_size > 1),
            )
        )

    for grp in data.elective_groups:
        subj_ids: list[str] = []
        teacher_ids_list: list[str] = []
        res_ids_list: list[str] = []
        for opt in grp.options:
            subj_ids.append(opt.subject_id)
            teacher_ids_list.append(opt.teacher_id)
            subj = subjects_by_id.get(opt.subject_id)
            rid = opt.resource_id or (subj.required_resource_id if subj else None)
            if rid:
                res_ids_list.append(rid)

        fixed = tuple(d for d in grp.fixed_days if d in working_days) if grp.fixed_days else None
        is_full = fixed is None and (
            grp.days_per_week is None or grp.days_per_week >= len(working_days)
        )
        dpw = (
            len(fixed)
            if fixed is not None
            else (len(working_days) if is_full else int(grp.days_per_week or len(working_days)))
        )

        demands.append(
            DemandUnit(
                demand_id=grp.id,
                kind="ELECTIVE_GROUP",
                label=f"Elective: {grp.name}",
                shift_id=grp.shift_id,
                block_size=grp.block_size,
                num_blocks=grp.periods_per_day // grp.block_size,
                days_per_week=dpw,
                fixed_days=fixed,
                is_full_week=is_full,
                pin_to_saturday=grp.pin_to_saturday,
                split_group_id=None,
                stream_sync_group_id=None,
                section_ids=tuple(grp.section_ids),
                subject_ids=tuple(subj_ids),
                teacher_ids=tuple(dict.fromkeys(teacher_ids_list)),
                resource_ids=tuple(res_ids_list),
                is_lab=(grp.block_size > 1),
            )
        )

    return demands


DAY_FULL_NAME = {
    "MON": "Monday",
    "TUE": "Tuesday",
    "WED": "Wednesday",
    "THU": "Thursday",
    "FRI": "Friday",
    "SAT": "Saturday",
}


def _join_natural(items: list[str]) -> str:
    if not items:
        return ""
    if len(items) == 1:
        return items[0]
    if len(items) == 2:
        return f"{items[0]} and {items[1]}"
    return f"{', '.join(items[:-1])} and {items[-1]}"


def _diagnose_unplaced_best_effort(
    demand: DemandUnit,
    valid_periods_count: int,
    placed: list[MasterPlacement],
    data: TimetableInput,
    shifts_dict: dict[str, dict[str, Any]],
    timed_out_without_shortage: bool,
) -> list[str]:
    if timed_out_without_shortage:
        return [
            "The timetable generator ran out of time before placing this subject. Click Regenerate to try again."
        ]
    reasons: list[str] = []
    teachers_by_id = {t.id: t for t in data.teachers}
    teachers_dict = {t.id: t.model_dump(by_alias=True) for t in data.teachers}
    resources_by_id = {r.id: r for r in data.resources}
    working_days = list(data.working_days)
    sh = shifts_dict.get(demand.shift_id)

    if not demand.teacher_ids:
        return ["No teacher is assigned. Pick a teacher or use Auto-Assign."]

    # 1. Check real teacher-level blockers (shift mismatch, unavailable days, weekly cap)
    for tid in demand.teacher_ids:
        t = teachers_by_id.get(tid)
        t_dict = teachers_dict.get(tid)
        if not t or not t_dict:
            continue
        t_label = t.short_code or t.name

        if t.allowed_shift_ids and demand.shift_id not in t.allowed_shift_ids:
            sh_name = sh["name"] if sh else "this shift"
            reasons.append(
                f"Teacher {t_label} is not set to teach in {sh_name}. Enable this shift for {t_label} or choose another teacher."
            )
            continue

        # Check which working days this teacher actually has at least one free period in this shift
        if sh:
            wk_p = int(sh["weekdayPeriods"])
            sat_p = get_shift_active_periods(sh, "SAT", working_days)
            has_sat = "SAT" in working_days and sat_p > 0
            max_start = (
                min(wk_p, sat_p) - demand.block_size + 1
                if (demand.pin_to_saturday and has_sat)
                else wk_p - demand.block_size + 1
            )
            # First verify whether any period of this length exists without crossing lunch
            any_period_exists = any(
                get_block_time_window(sh, p, demand.block_size)[0] is not None
                for p in range(1, max(1, max_start + 1))
            )
            if not any_period_exists and demand.block_size > 1:
                reasons.append(
                    f"No {demand.block_size} back-to-back periods fit without crossing the lunch break. Adjust the lunch timing or switch to single periods."
                )
                continue

            avail_days: list[str] = []
            for dy in working_days:
                cap_d = get_shift_active_periods(sh, dy, working_days)
                day_ok = False
                for p in range(1, min(max_start, cap_d - demand.block_size + 1) + 1):
                    win, err = get_block_time_window(sh, p, demand.block_size)
                    if win and not err and is_teacher_available_for_window(t_dict, dy, win):
                        day_ok = True
                        break
                if day_ok:
                    avail_days.append(dy)

            # Check exact missing required days
            if demand.pin_to_saturday and has_sat and "SAT" not in avail_days:
                reasons.append(
                    f"Teacher {t_label} is not free on Saturday. Make {t_label} free on Saturday or choose another teacher."
                )
                continue
            if demand.fixed_days:
                missing_fixed = [DAY_FULL_NAME[d] for d in demand.fixed_days if d not in avail_days]
                if missing_fixed:
                    missing_str = _join_natural(missing_fixed)
                    reasons.append(
                        f"Teacher {t_label} is not free on {missing_str}. Make {t_label} free on {missing_str} or choose another teacher."
                    )
                    continue
            if demand.is_full_week:
                # If teacher misses Saturday AND only P1..sat_p are open, or misses any weekday
                missing_wk = [DAY_FULL_NAME[d] for d in working_days if d != "SAT" and d not in avail_days]
                if missing_wk:
                    missing_str = _join_natural(missing_wk)
                    reasons.append(
                        f"Teacher {t_label} is not free on {missing_str}. Make {t_label} free on {missing_str} or choose another teacher."
                    )
                    continue
                if has_sat and "SAT" not in avail_days and (demand.pin_to_saturday or sat_p == wk_p):
                    reasons.append(
                        f"Teacher {t_label} is not free on Saturday. Make {t_label} free on Saturday or choose another teacher."
                    )
                    continue
            elif len(avail_days) < demand.days_per_week:
                reasons.append(
                    f"Teacher {t_label} is only free on {len(avail_days)} day(s), but this subject needs {demand.days_per_week} days. Add more free days for {t_label} or choose another teacher."
                )
                continue

        # Check weekly period limit
        used_wk = 0
        for pl in placed:
            if tid in pl.teacher_ids:
                psh = shifts_dict.get(pl.shift_id)
                eff = (
                    get_effective_days(psh, working_days, list(pl.days), pl.period_number, pl.block_span)
                    if psh
                    else list(pl.days)
                )
                used_wk += len(eff) * pl.block_span
        needed_wk = demand.days_per_week * demand.block_size
        if used_wk + needed_wk > t.max_periods_per_week:
            over_by = used_wk + needed_wk - t.max_periods_per_week
            reasons.append(
                f"{t.name} ({t_label}) is already at {used_wk} of their {t.max_periods_per_week} weekly periods. Give {over_by} periods to another teacher or raise their weekly limit."
            )

    # 2. Check shared room/lab pressure only if no clearer teacher cause was found
    if not reasons:
        for rid in set(demand.resource_ids):
            res = resources_by_id.get(rid)
            if res and valid_periods_count < demand.num_blocks:
                reasons.append(
                    f"{res.name} does not have enough free rooms at the same time. Raise its room count or move another class."
                )

    # 3. Honest fallback when the exact single cause is unknown
    if not reasons:
        reasons.append(
            "We could not pinpoint one single cause — several class and teacher schedules clashed together. Try unlocking a period, freeing up a teacher, or clicking Regenerate."
        )
    return reasons


def _analyze_grade_parity(
    data: TimetableInput,
    placements: list[MasterPlacement],
    shifts_dict: dict[str, dict[str, Any]],
    working_days: list[str],
) -> tuple[list[GradeParityDiscrepancy], list[ValidationIssue]]:
    """Verify same-grade sections get equal weekly periods per subject (counting half-day Sat)."""
    sections_by_id = {s.id: s for s in data.sections}
    subjects_by_id = {s.id: s for s in data.subjects}

    # Group sections per (shift_id, grade, subject_id) that request the same curriculum signature
    # sig = (periods_per_day, block_size, days_per_week, tuple(fixed_days or ()))
    req_sig_groups: dict[tuple[str, str, str], dict[str, tuple[int, int, int | None, tuple[str, ...]]]] = defaultdict(dict)
    for req in data.requirements:
        sec = sections_by_id.get(req.section_id)
        if not sec:
            continue
        req_sig_groups[(sec.shift_id, sec.grade, req.subject_id)][sec.id] = (
            req.periods_per_day,
            req.block_size,
            req.days_per_week,
            tuple(req.fixed_days) if req.fixed_days else (),
        )

    # Actual placed weekly periods per (section_id, subject_id)
    actual_ppw: dict[tuple[str, str], int] = defaultdict(int)
    for pl in placements:
        sh = shifts_dict.get(pl.shift_id)
        eff = (
            get_effective_days(sh, working_days, list(pl.days), pl.period_number, pl.block_span)
            if sh
            else list(pl.days)
        )
        weight = len(eff) * pl.block_span
        if pl.elective_group_id:
            for sid in pl.section_ids:
                for subj_id in pl.subject_ids:
                    actual_ppw[(sid, subj_id)] += weight
        else:
            for sid in pl.section_ids:
                for subj_id in pl.subject_ids:
                    actual_ppw[(sid, subj_id)] += weight

    discrepancies: list[GradeParityDiscrepancy] = []
    warnings: list[ValidationIssue] = []

    for (sh_id, grade, subj_id), sec_sigs in sorted(req_sig_groups.items()):
        if len(sec_sigs) < 2:
            continue
        # Only compare sections that have the same requested signature (standard same-grade curriculum)
        if len(set(sec_sigs.values())) > 1:
            continue
        counts_by_name: dict[str, int] = {}
        sec_ids = sorted(sec_sigs.keys(), key=lambda x: sections_by_id[x].name)
        for sid in sec_ids:
            counts_by_name[sections_by_id[sid].name] = actual_ppw.get((sid, subj_id), 0)
        if len(set(counts_by_name.values())) > 1:
            subj_name = subjects_by_id[subj_id].name if subj_id in subjects_by_id else subj_id
            detail = ", ".join(f"{name}: {cnt}p/wk" for name, cnt in counts_by_name.items())
            msg = (
                f"Grade {grade} '{subj_name}' has unequal weekly periods across sections "
                f"(counting half-day Saturday): {detail}."
            )
            discrepancies.append(
                GradeParityDiscrepancy(
                    shift_id=sh_id,
                    grade=grade,
                    subject_id=subj_id,
                    subject_name=subj_name,
                    section_counts=counts_by_name,
                    message=msg,
                )
            )
            warnings.append(
                ValidationIssue(
                    severity="SOFT",
                    code="GRADE_WEEKLY_PARITY_MISMATCH",
                    message=msg,
                    entity_ids=[subj_id, *sec_ids],
                )
            )

    return discrepancies, warnings


def _build_subject_summaries(
    demands: list[DemandUnit],
    placements: list[MasterPlacement],
    shifts_dict: dict[str, dict[str, Any]],
    working_days: list[str],
) -> list[SubjectWeeklySummary]:
    by_demand: dict[str, list[MasterPlacement]] = defaultdict(list)
    for pl in placements:
        ref = pl.requirement_id or pl.elective_group_id
        if ref:
            by_demand[ref].append(pl)

    summaries: list[SubjectWeeklySummary] = []
    for d in demands:
        pls = by_demand.get(d.demand_id, [])
        sh = shifts_dict.get(d.shift_id)
        period_nums = sorted({pl.period_number for pl in pls})
        all_eff_days: set[str] = set()
        actual_ppw = 0
        sat_skipped = False
        sat_cap = get_shift_active_periods(sh, "SAT", working_days) if sh else 0

        for pl in pls:
            eff = (
                get_effective_days(sh, working_days, list(pl.days), pl.period_number, pl.block_span)
                if sh
                else list(pl.days)
            )
            all_eff_days.update(eff)
            actual_ppw += len(eff) * pl.block_span
            if (
                "SAT" in working_days
                and sat_cap > 0
                and pl.period_number + pl.block_span - 1 > sat_cap
                and (d.is_full_week or (d.fixed_days is not None and "SAT" in d.fixed_days))
            ):
                sat_skipped = True

        summaries.append(
            SubjectWeeklySummary(
                demand_id=d.demand_id,
                kind=d.kind,  # type: ignore[arg-type]
                section_ids=list(d.section_ids),
                subject_ids=list(d.subject_ids),
                period_numbers=period_nums,
                scheduled_days=sorted(all_eff_days, key=lambda x: DAY_ORDER.get(x, 99)),  # type: ignore[arg-type]
                actual_periods_per_week=actual_ppw,
                saturday_skipped=sat_skipped,
                pinned_to_saturday=d.pin_to_saturday,
            )
        )
    return summaries


def solve_timetable(
    data: TimetableInput,
    options: SolveOptions | None = None,
    settings: Settings | None = None,
) -> SolveResponse:
    t0 = time.perf_counter()
    cfg = settings or get_settings()
    opts = options or SolveOptions()
    timeout_sec = opts.timeout_sec if opts.timeout_sec is not None else cfg.solver_timeout_sec
    workers = cfg.solver_max_workers

    raw_dict = data.model_dump(by_alias=True)
    shifts_dict = {s["id"]: s for s in raw_dict["shifts"]}
    teachers_dict = {t["id"]: t for t in raw_dict["teachers"]}
    teachers_by_id = {t.id: t for t in data.teachers}
    resources_by_id = {r.id: r for r in data.resources}
    sections_by_id = {s.id: s for s in data.sections}
    working_days: list[DayOfWeek] = list(data.working_days)

    # 1. Pre-check bottlenecks & free-period analysis FIRST
    precheck_bottlenecks = run_precheck(data)
    safe_locks, lock_notes = _sanitize_locked_placements(data, raw_dict)
    if lock_notes:
        precheck_bottlenecks.extend(lock_notes)

    demands = _build_demands(data)
    demand_ids = {d.demand_id for d in demands}

    # Map locked placements to demand_id -> list[(period_number, set[days])]
    locked_by_demand: dict[str, list[tuple[int, tuple[DayOfWeek, ...]]]] = defaultdict(list)
    orphan_locks: list[MasterPlacement] = []
    for lk in safe_locks:
        ref = lk.requirement_id or lk.elective_group_id
        if ref and ref in demand_ids:
            locked_by_demand[ref].append((lk.period_number, tuple(lk.days)))
        else:
            orphan_locks.append(lk)

    # Pre-index orphan locks
    orphan_sec_busy: set[tuple[str, DayOfWeek, int]] = set()
    orphan_teacher_iv: dict[tuple[str, DayOfWeek], list[tuple[int, int]]] = defaultdict(list)
    orphan_res_iv: dict[tuple[str, DayOfWeek], list[tuple[int, int]]] = defaultdict(list)
    orphan_teacher_day_load: dict[tuple[str, DayOfWeek], int] = defaultdict(int)
    orphan_teacher_week_load: dict[str, int] = defaultdict(int)

    for ol in orphan_locks:
        sh = shifts_dict.get(ol.shift_id)
        if not sh:
            continue
        win, _ = get_block_time_window(sh, ol.period_number, ol.block_span)
        if not win:
            continue
        eff = get_effective_days(sh, working_days, list(ol.days), ol.period_number, ol.block_span)
        for d in eff:
            for sid in ol.section_ids:
                for p in range(ol.period_number, ol.period_number + ol.block_span):
                    orphan_sec_busy.add((sid, d, p))  # type: ignore[arg-type]
            for tid in ol.teacher_ids:
                orphan_teacher_iv[(tid, d)].append(win)  # type: ignore[index]
                orphan_teacher_day_load[(tid, d)] += ol.block_span  # type: ignore[index]
                orphan_teacher_week_load[tid] += ol.block_span
            for rid in ol.resource_ids:
                orphan_res_iv[(rid, d)].append(win)  # type: ignore[index]

    # Precompute valid candidate periods & eligible days per (demand_idx, p)
    # candidate_slots[d_idx] -> list[(p, win, valid_days_list)]
    candidate_slots: dict[int, list[tuple[int, tuple[int, int], list[DayOfWeek]]]] = defaultdict(list)

    for d_idx, demand in enumerate(demands):
        sh = shifts_dict.get(demand.shift_id)
        if sh is None or not demand.teacher_ids:
            continue
        wk_p = int(sh["weekdayPeriods"])
        sat_p = get_shift_active_periods(sh, "SAT", working_days)
        has_sat = "SAT" in working_days and sat_p > 0

        max_start = (
            min(wk_p, sat_p) - demand.block_size + 1
            if (demand.pin_to_saturday and has_sat)
            else wk_p - demand.block_size + 1
        )

        for p in range(1, max_start + 1):
            win, err = get_block_time_window(sh, p, demand.block_size)
            if win is None or err is not None:
                continue

            # Determine active days at period p (respecting half-day Saturday)
            active_days_at_p: list[DayOfWeek] = [
                d
                for d in working_days
                if p + demand.block_size - 1 <= get_shift_active_periods(sh, d, working_days)
            ]

            def _day_ok(day: DayOfWeek) -> bool:
                if any(
                    (sid, day, pp) in orphan_sec_busy
                    for sid in demand.section_ids
                    for pp in range(p, p + demand.block_size)
                ):
                    return False
                for tid in demand.teacher_ids:
                    t_dict = teachers_dict.get(tid)
                    if not t_dict:
                        return False
                    allowed = t_dict.get("allowedShiftIds", [])
                    if allowed and demand.shift_id not in allowed:
                        return False
                    if not is_teacher_available_for_window(t_dict, day, win):
                        return False
                    if any(
                        intervals_overlap(win, oiv)
                        for oiv in orphan_teacher_iv.get((tid, day), [])
                    ):
                        return False
                for rid in set(demand.resource_ids):
                    res = resources_by_id.get(rid)
                    cap = res.capacity if res else 1
                    used = sum(
                        1
                        for oiv in orphan_res_iv.get((rid, day), [])
                        if intervals_overlap(win, oiv)
                    )
                    if used + demand.resource_ids.count(rid) > cap:
                        return False
                return True

            if demand.is_full_week:
                # Must be valid on EVERY active day at period p
                if not active_days_at_p:
                    continue
                if demand.pin_to_saturday and has_sat and "SAT" not in active_days_at_p:
                    continue
                if all(_day_ok(d) for d in active_days_at_p):
                    candidate_slots[d_idx].append((p, win, active_days_at_p))
            elif demand.fixed_days is not None:
                eff = [d for d in demand.fixed_days if d in active_days_at_p]
                if not eff:
                    # Prevents Saturday-only subject from landing in skipped half-day Sat periods
                    continue
                if demand.pin_to_saturday and has_sat and "SAT" not in eff:
                    continue
                if all(_day_ok(d) for d in eff):
                    candidate_slots[d_idx].append((p, win, eff))
            else:
                # Flexible split: solver picks `days_per_week` days from eligible days at period p
                elig_days = [d for d in active_days_at_p if _day_ok(d)]
                if len(elig_days) < demand.days_per_week:
                    continue
                if demand.pin_to_saturday and has_sat and "SAT" not in elig_days:
                    continue
                candidate_slots[d_idx].append((p, win, elig_days))

    # Precompute sections that have enough total demand to achieve 0 free slots
    full_coverage_sections: set[str] = set()
    sec_max_period_days: dict[str, int] = defaultdict(int)
    for d in demands:
        for sid in d.section_ids:
            sec_max_period_days[sid] += d.days_per_week * d.num_blocks * d.block_size
    for sec in data.sections:
        sh = shifts_dict.get(sec.shift_id)
        if not sh:
            continue
        avail_total = sum(get_shift_active_periods(sh, dy, working_days) for dy in working_days)
        if sec_max_period_days.get(sec.id, 0) >= avail_total:
            full_coverage_sections.add(sec.id)

    # Precompute flexible demands whose teacher availability supports at least one contiguous day window
    ordered_working_days: list[DayOfWeek] = sorted(working_days, key=lambda x: DAY_ORDER.get(x, 99))
    contiguous_capable_demands: set[int] = set()
    for d_idx, demand in enumerate(demands):
        if demand.is_full_week or demand.fixed_days is not None or demand.days_per_week <= 1:
            continue
        sh = shifts_dict.get(demand.shift_id)
        sat_p = get_shift_active_periods(sh, "SAT", working_days) if sh else 0
        has_sat = "SAT" in working_days and sat_p > 0
        k = demand.days_per_week
        has_contig = False
        for _, _, elig_days in candidate_slots.get(d_idx, []):
            elig_set = set(elig_days)
            for start_i in range(0, len(ordered_working_days) - k + 1):
                win_days = ordered_working_days[start_i : start_i + k]
                if all(wd in elig_set for wd in win_days):
                    if (not demand.pin_to_saturday) or (not has_sat) or ("SAT" in win_days):
                        has_contig = True
                        break
            if has_contig:
                break
        if has_contig:
            contiguous_capable_demands.add(d_idx)

    # Precompute same-grade parity groups: (shift_id, grade, subject_id) -> list[demand_idx]
    # Only groups whose sections have identical requested curriculum signature AND where weekly count
    # can actually vary by period placement (half-day Saturday shifts for full-week/SAT-fixed demands).
    raw_grade_groups: dict[tuple[str, str, str], list[int]] = defaultdict(list)
    for d_idx, demand in enumerate(demands):
        if demand.kind != "REQUIREMENT":
            continue
        sec = sections_by_id.get(demand.section_ids[0])
        if not sec:
            continue
        raw_grade_groups[(demand.shift_id, sec.grade, demand.subject_ids[0])].append(d_idx)

    grade_parity_groups: list[tuple[str, str, str, list[int]]] = []
    for (sh_id, grade, subj_id), d_indices in raw_grade_groups.items():
        if len(d_indices) < 2:
            continue
        # Ensure one demand per section and identical signature
        sec_ids_in_grp = [demands[i].section_ids[0] for i in d_indices]
        if len(set(sec_ids_in_grp)) != len(d_indices):
            continue
        sigs = {
            (demands[i].num_blocks, demands[i].block_size, demands[i].days_per_week, demands[i].fixed_days)
            for i in d_indices
        }
        if len(sigs) != 1:
            continue
        sh = shifts_dict.get(sh_id)
        if not sh:
            continue
        sat_p = get_shift_active_periods(sh, "SAT", working_days)
        wk_p = int(sh["weekdayPeriods"])
        sample_d = demands[d_indices[0]]
        if 0 < sat_p < wk_p and (sample_d.is_full_week or (sample_d.fixed_days and "SAT" in sample_d.fixed_days)):
            grade_parity_groups.append((sh_id, grade, subj_id, d_indices))

    def build_model(
        zero_slack: bool = False,
        fixed_unplaced: dict[int, int] | None = None,
        open_slack_indices: set[int] | None = None,
        enforce_hard_ct: bool = False,
        enforce_quality_clean: bool = False,
        enforce_zero_free: bool = False,
        enforce_grade_parity: bool = False,
        enforce_contiguous_splits: bool = False,
        add_cutting_planes: bool = False,
    ) -> tuple[
        cp_model.CpModel,
        dict[tuple[int, int], cp_model.IntVar],
        dict[tuple[int, int, DayOfWeek], cp_model.IntVar],
        dict[tuple[int, DayOfWeek], cp_model.IntVar],
        dict[int, cp_model.IntVar],
        list[cp_model.IntVar],
        dict[tuple[str, str, DayOfWeek, int], list[cp_model.IntVar]],
        dict[tuple[str, str, DayOfWeek], list[tuple[int, cp_model.IntVar]]],
        int,
        int,
    ]:
        model = cp_model.CpModel()
        n_vars = 0
        n_cons = 0

        x_vars: dict[tuple[int, int], cp_model.IntVar] = {}
        y_vars: dict[tuple[int, int, DayOfWeek], cp_model.IntVar] = {}
        z_vars: dict[tuple[int, DayOfWeek], cp_model.IntVar] = {}
        unplaced_vars: dict[int, cp_model.IntVar] = {}

        # Per-day occupancy maps
        sec_day_p: dict[tuple[str, DayOfWeek, int], list[cp_model.IntVar]] = defaultdict(list)
        t_day_iv: dict[tuple[str, DayOfWeek], list[tuple[cp_model.IntVar, int, int]]] = defaultdict(list)
        t_day_load: dict[tuple[str, DayOfWeek], list[tuple[cp_model.IntVar, int]]] = defaultdict(list)
        t_week_load: dict[str, list[tuple[cp_model.IntVar, int]]] = defaultdict(list)
        t_shift_day_p: dict[tuple[str, str, DayOfWeek, int], list[cp_model.IntVar]] = defaultdict(list)
        r_day_iv: dict[tuple[str, DayOfWeek], list[tuple[cp_model.IntVar, int, int]]] = defaultdict(list)
        sec_subj_day: dict[tuple[str, str, DayOfWeek], list[tuple[int, cp_model.IntVar]]] = defaultdict(list)
        ct_day_vars: dict[tuple[str, DayOfWeek], list[cp_model.IntVar]] = defaultdict(list)
        split_groups: dict[str, list[int]] = defaultdict(list)
        stream_sync_groups: dict[str, list[int]] = defaultdict(list)
        teacher_demands_idx: dict[str, list[int]] = defaultdict(list)

        for d_idx, demand in enumerate(demands):
            if zero_slack:
                u_var = model.NewConstant(0)
            elif fixed_unplaced is not None:
                u_var = model.NewConstant(fixed_unplaced.get(d_idx, 0))
            elif open_slack_indices is not None and d_idx not in open_slack_indices:
                u_var = model.NewConstant(0)
            else:
                u_var = model.NewIntVar(0, demand.num_blocks, f"unp_{d_idx}")
                n_vars += 1
            unplaced_vars[d_idx] = u_var

            if demand.split_group_id:
                split_groups[demand.split_group_id].append(d_idx)
            if demand.stream_sync_group_id:
                stream_sync_groups[demand.stream_sync_group_id].append(d_idx)
            for tid in demand.teacher_ids:
                teacher_demands_idx[tid].append(d_idx)

            p_vars_list: list[cp_model.IntVar] = []
            locked_entries = locked_by_demand.get(demand.demand_id, [])
            locked_periods = {lp: ldays for lp, ldays in locked_entries}

            is_flexible = (not demand.is_full_week) and (demand.fixed_days is None)
            sh = shifts_dict.get(demand.shift_id)
            sat_p = get_shift_active_periods(sh, "SAT", working_days) if sh else 0
            has_sat = "SAT" in working_days and sat_p > 0

            # Track y_by_day for flexible splits to build compact z[d_idx, day]
            flex_y_by_day: dict[DayOfWeek, list[cp_model.IntVar]] = defaultdict(list)

            for p, win, elig_days in candidate_slots.get(d_idx, []):
                xv = model.NewBoolVar(f"x_{d_idx}_{p}")
                n_vars += 1
                x_vars[(d_idx, p)] = xv
                p_vars_list.append(xv)

                if p in locked_periods:
                    model.Add(xv == 1)
                    n_cons += 1

                day_var_map: dict[DayOfWeek, cp_model.IntVar] = {}
                if not is_flexible:
                    # Full-week or fixed-days: zero extra variables! y[d] == x[p]
                    for d in elig_days:
                        day_var_map[d] = xv
                        y_vars[(d_idx, p, d)] = xv
                else:
                    # Flexible split: solver chooses `days_per_week` days from `elig_days`
                    y_list: list[cp_model.IntVar] = []
                    locked_days_set = set(locked_periods[p]) if p in locked_periods else None
                    for d in elig_days:
                        yv = model.NewBoolVar(f"y_{d_idx}_{p}_{d}")
                        n_vars += 1
                        model.Add(yv <= xv)
                        n_cons += 1
                        if locked_days_set is not None:
                            model.Add(yv == (1 if d in locked_days_set else 0))
                            n_cons += 1
                        day_var_map[d] = yv
                        y_vars[(d_idx, p, d)] = yv
                        y_list.append(yv)
                        flex_y_by_day[d].append(yv)

                    model.Add(sum(y_list) == demand.days_per_week * xv)
                    n_cons += 1
                    if demand.pin_to_saturday and has_sat and "SAT" in day_var_map:
                        model.Add(day_var_map["SAT"] == xv)
                        n_cons += 1

                # Register per-day coverage using day_var_map[d]
                for d, dv in day_var_map.items():
                    for sid in demand.section_ids:
                        for pp in range(p, p + demand.block_size):
                            sec_day_p[(sid, d, pp)].append(dv)

                    for tid in demand.teacher_ids:
                        t_day_iv[(tid, d)].append((dv, win[0], win[1]))
                        if not is_flexible:
                            t_day_load[(tid, d)].append((dv, demand.block_size))
                            t_week_load[tid].append((dv, demand.block_size))
                        for pp in range(p, p + demand.block_size):
                            t_shift_day_p[(tid, demand.shift_id, d, pp)].append(dv)

                    for rid in demand.resource_ids:
                        r_day_iv[(rid, d)].append((dv, win[0], win[1]))

                    if demand.kind == "REQUIREMENT" and not demand.is_lab:
                        sec_subj_day[(demand.section_ids[0], demand.subject_ids[0], d)].append((p, dv))

                    if demand.kind == "REQUIREMENT":
                        sec = sections_by_id.get(demand.section_ids[0])
                        if (
                            sec
                            and sec.class_teacher_id
                            and sec.class_teacher_id in demand.teacher_ids
                            and p <= sec.class_teacher_period < p + demand.block_size
                        ):
                            ct_day_vars[(sec.id, d)].append(dv)

            # Compact z[d_idx, d] = sum_p y[d_idx, p, d] for flexible splits (cuts daily/weekly/contiguity size 8x!)
            if is_flexible and demand.num_blocks == 1:
                for d, ylist in flex_y_by_day.items():
                    zv = model.NewBoolVar(f"z_{d_idx}_{d}")
                    n_vars += 1
                    model.Add(zv == sum(ylist))
                    n_cons += 1
                    z_vars[(d_idx, d)] = zv
                    for tid in demand.teacher_ids:
                        t_day_load[(tid, d)].append((zv, demand.block_size))
                        t_week_load[tid].append((zv, demand.block_size))
            elif is_flexible:
                for d, ylist in flex_y_by_day.items():
                    for yv in ylist:
                        for tid in demand.teacher_ids:
                            t_day_load[(tid, d)].append((yv, demand.block_size))
                            t_week_load[tid].append((yv, demand.block_size))

            # Demand conservation with slack from the start
            model.Add(sum(p_vars_list) + u_var == demand.num_blocks)
            n_cons += 1

        # Explicit splitGroupId coupling (if user explicitly paired two splits)
        for grp_indices in split_groups.values():
            if len(grp_indices) < 2:
                continue
            base = grp_indices[0]
            for other in grp_indices[1:]:
                all_p = {p for (di, p) in x_vars if di in (base, other)}
                for p in all_p:
                    v1 = x_vars.get((base, p))
                    v2 = x_vars.get((other, p))
                    if v1 is not None and v2 is not None:
                        model.Add(v1 == v2)
                        n_cons += 1

        # Synchronized Stream Blocks (Classes 11 & 12): stream-specific subjects in the same
        # `streamSyncGroupId` ALWAYS occupy the exact same period row across sibling streams.
        for grp_indices in stream_sync_groups.values():
            if len(grp_indices) < 2:
                continue
            base = grp_indices[0]
            for other in grp_indices[1:]:
                all_p = {p for (di, p) in x_vars if di in (base, other)}
                for p in all_p:
                    v1 = x_vars.get((base, p))
                    v2 = x_vars.get((other, p))
                    if v1 is not None and v2 is not None:
                        model.Add(v1 == v2)
                        n_cons += 1
                    elif v1 is not None and v2 is None and zero_slack:
                        model.Add(v1 == 0)
                        n_cons += 1
                    elif v2 is not None and v1 is None and zero_slack:
                        model.Add(v2 == 0)
                        n_cons += 1
                # If both are flexible splits with identical daysPerWeek, also synchronize active days
                if (
                    not demands[base].is_full_week
                    and not demands[other].is_full_week
                    and demands[base].fixed_days is None
                    and demands[other].fixed_days is None
                    and demands[base].days_per_week == demands[other].days_per_week
                ):
                    for dy in ordered_working_days:
                        z1 = z_vars.get((base, dy))
                        z2 = z_vars.get((other, dy))
                        if z1 is not None and z2 is not None:
                            model.Add(z1 == z2)
                            n_cons += 1

        # Hard 1: Section no-clash per (section, day, period)
        # When enforce_zero_free=True on full-coverage sections, AddExactlyOne gives huge propagation
        # AND guarantees 0 unintended free periods (e.g., placing 5d splits in P5-P8 and 6d splits in P1-P4)!
        for (sid, d, pp), vlist in sec_day_p.items():
            if enforce_zero_free and sid in full_coverage_sections and (sid, d, pp) not in orphan_sec_busy:
                if len(vlist) >= 1:
                    model.AddExactlyOne(vlist)
                    n_cons += 1
            elif len(vlist) > 1:
                model.AddAtMostOne(vlist)
                n_cons += 1

        # Hard 2: Teacher no-clash per (teacher, day, overlapping interval clique across shifts)
        for iv_list in t_day_iv.values():
            if len(iv_list) <= 1:
                continue
            for clique in _maximal_interval_cliques(iv_list):
                if len(clique) > 1:
                    model.AddAtMostOne(clique)
                    n_cons += 1

        # Hard 3: Resource capacity per (resource, day, overlapping interval clique across shifts)
        for (rid, _), iv_list in r_day_iv.items():
            res = resources_by_id.get(rid)
            cap = res.capacity if res else 1
            for clique in _maximal_interval_cliques(iv_list):
                if len(clique) > cap:
                    model.Add(sum(clique) <= cap)
                    n_cons += 1

        # Hard 4: Teacher DAILY limit (every working day, including split days & electives)
        for (tid, day), wv in t_day_load.items():
            t = teachers_by_id.get(tid)
            if not t:
                continue
            rem = max(0, t.max_periods_per_day - orphan_teacher_day_load.get((tid, day), 0))
            model.Add(sum(v * w for v, w in wv) <= rem)
            n_cons += 1

        # Hard 5: Teacher WEEKLY limit (exact effective periods/week including splits, electives, half-day Sat)
        for tid, wv in t_week_load.items():
            t = teachers_by_id.get(tid)
            if not t:
                continue
            rem = max(0, t.max_periods_per_week - orphan_teacher_week_load.get(tid, 0))
            model.Add(sum(v * w for v, w in wv) <= rem)
            n_cons += 1

        # Optional capacity cutting planes for open-slack partial solving
        if add_cutting_planes and not zero_slack and fixed_unplaced is None:
            for tid, d_indices in teacher_demands_idx.items():
                t = teachers_by_id.get(tid)
                if not t:
                    continue
                min_req_wk = 0
                for i in d_indices:
                    d = demands[i]
                    sh = shifts_dict.get(d.shift_id)
                    sat_p = get_shift_active_periods(sh, "SAT", working_days) if sh else 0
                    wk_p = int(sh["weekdayPeriods"]) if sh else 8
                    eff_d = (
                        d.days_per_week - 1
                        if (d.is_full_week and 0 < sat_p < wk_p and not d.pin_to_saturday)
                        else d.days_per_week
                    )
                    min_req_wk += max(1, eff_d) * d.num_blocks * d.block_size
                eff_cap = max(0, t.max_periods_per_week - orphan_teacher_week_load.get(tid, 0))
                if min_req_wk > eff_cap:
                    # Conservative lower bound on unplaced blocks
                    max_block_wk = max(
                        demands[i].days_per_week * demands[i].block_size for i in d_indices
                    )
                    min_blocks_unp = (min_req_wk - eff_cap + max_block_wk - 1) // max(1, max_block_wk)
                    model.Add(sum(unplaced_vars[i] for i in d_indices) >= min_blocks_unp)
                    n_cons += 1

        # Hard/Optional: Contiguous split days (`sum(0->1 rises) <= 1`) when teacher availability allows
        if enforce_contiguous_splits:
            for d_idx in contiguous_capable_demands:
                if demands[d_idx].num_blocks != 1:
                    continue
                rises: list[Any] = []
                for j, dy in enumerate(ordered_working_days):
                    curr = z_vars.get((d_idx, dy))
                    if curr is None:
                        continue
                    prev = z_vars.get((d_idx, ordered_working_days[j - 1])) if j > 0 else None
                    if prev is None:
                        rises.append(curr)
                    else:
                        rv = model.NewBoolVar(f"rise_{d_idx}_{j}")
                        n_vars += 1
                        model.Add(rv >= curr - prev)
                        n_cons += 1
                        rises.append(rv)
                if len(rises) > 1:
                    model.Add(sum(rises) <= 1)
                    n_cons += 1

        # Hard/Optional: Same-grade equal weekly periods per subject (counting half-day Saturday)
        if enforce_grade_parity:
            for sh_id, _, _, d_indices in grade_parity_groups:
                sh = shifts_dict.get(sh_id)
                sat_p = get_shift_active_periods(sh, "SAT", working_days) if sh else 0
                if sat_p <= 0:
                    continue
                sat_exprs: list[Any] = []
                for di in d_indices:
                    sat_vs = [
                        x_vars[(di, p)]
                        for p, _, _ in candidate_slots.get(di, [])
                        if p + demands[di].block_size - 1 <= sat_p and (di, p) in x_vars
                    ]
                    sat_exprs.append(sum(sat_vs) if sat_vs else 0)
                base_e = sat_exprs[0]
                for other_e in sat_exprs[1:]:
                    model.Add(base_e == other_e)
                    n_cons += 1

        # Hard/Top-Priority 6: Class Teacher Period 1 (every active day CT can cover P1)
        ct_miss_vars: list[cp_model.IntVar] = []
        for sec in data.sections:
            if not sec.class_teacher_id:
                continue
            sh = shifts_dict.get(sec.shift_id)
            if not sh:
                continue
            for day in working_days:
                if sec.class_teacher_period > get_shift_active_periods(sh, day, working_days):
                    continue
                vlist = ct_day_vars.get((sec.id, day), [])
                if not vlist:
                    continue
                if enforce_hard_ct:
                    model.Add(sum(vlist) >= 1)
                    n_cons += 1
                else:
                    miss = model.NewBoolVar(f"ctm_{sec.id}_{day}")
                    n_vars += 1
                    model.Add(sum(vlist) + miss >= 1)
                    n_cons += 1
                    ct_miss_vars.append(miss)

        # Quality-Clean zero-auxiliary-variable bounds (Stage A0)
        if enforce_quality_clean:
            # No back-to-back periods of same non-lab theory subject within a half-day
            for (sid, _, day), p_vars in sec_subj_day.items():
                if len(p_vars) < 2:
                    continue
                sec = sections_by_id.get(sid)
                sh = shifts_dict.get(sec.shift_id) if sec else None
                pmap = get_period_slots_by_number(sh) if sh else {}
                by_p = {p: v for p, v in p_vars}
                for p, v1 in by_p.items():
                    v2 = by_p.get(p + 1)
                    if v2 is not None and (
                        not pmap or pmap.get(p + 1, (-99, {}))[0] == pmap.get(p, (-99, {}))[0] + 1
                    ):
                        model.Add(v1 + v2 <= 1)
                        n_cons += 1

            # Teacher max consecutive periods per break-free half-day
            t_shift_days = {(t, sh_id, d) for (t, sh_id, d, _) in t_shift_day_p}
            for tid, sh_id, day in t_shift_days:
                t = teachers_by_id.get(tid)
                sh = shifts_dict.get(sh_id)
                if not t or not sh:
                    continue
                max_c = t.max_consecutive_periods
                cap_d = get_shift_active_periods(sh, day, working_days)
                if cap_d <= max_c:
                    continue
                pmap = get_period_slots_by_number(sh)
                runs: list[list[int]] = []
                cur: list[int] = []
                for p in range(1, cap_d + 1):
                    if not cur:
                        cur = [p]
                    elif pmap.get(p, (-99, {}))[0] == pmap.get(cur[-1], (-99, {}))[0] + 1:
                        cur.append(p)
                    else:
                        runs.append(cur)
                        cur = [p]
                if cur:
                    runs.append(cur)
                for run in runs:
                    if len(run) <= max_c:
                        continue
                    exprs = [
                        sum(t_shift_day_p[(tid, sh_id, day, p)])
                        if (tid, sh_id, day, p) in t_shift_day_p
                        else 0
                        for p in run
                    ]
                    for start_i in range(0, len(run) - max_c):
                        win_e = exprs[start_i : start_i + max_c + 1]
                        if all(not isinstance(e, int) for e in win_e):
                            model.Add(sum(win_e) <= max_c)
                            n_cons += 1

        return (
            model,
            x_vars,
            y_vars,
            z_vars,
            unplaced_vars,
            ct_miss_vars,
            t_shift_day_p,
            sec_subj_day,
            n_vars,
            n_cons,
        )

    shortage_codes = {
        "UNASSIGNED_TEACHERS",
        "SECTION_SLOT_SHORTAGE",
        "SECTION_DAY_OVERLOAD",
        "SATURDAY_PIN_OVERLOAD",
        "TEACHER_SATURDAY_PIN_OVERLOAD",
        "SUBJECT_ONLY_IN_SKIPPED_SATURDAY_PERIOD",
        "TEACHER_WEEKLY_OVERLOAD",
        "TEACHER_SHIFT_MISMATCH",
        "TEACHER_AVAILABILITY_SHORTAGE",
        "RESOURCE_CAPACITY_SHORTAGE",
    }
    hard_shortages = [b for b in precheck_bottlenecks if b.code in shortage_codes]
    has_hard_shortage = len(hard_shortages) > 0
    bottleneck_eids = {eid for b in hard_shortages for eid in b.entity_ids}

    sol_x: dict[tuple[int, int], int] | None = None
    sol_y: dict[tuple[int, int, DayOfWeek], int] | None = None
    sol_unp: dict[int, int] | None = None
    sol_ct_miss = 0
    raw_code = cp_model.UNKNOWN
    raw_status = "UNKNOWN"
    num_vars = 0
    num_cons = 0
    solved_clean = False
    solved_zero_free = False
    solved_grade_parity = False
    solved_contiguous = False
    timed_out = False

    def _run_solver(
        model: cp_model.CpModel,
        time_limit: float,
        plateau: float | None = None,
        pure_sat: bool = False,
    ) -> tuple[cp_model.CpSolver, int]:
        s = cp_model.CpSolver()
        s.parameters.num_search_workers = workers
        s.parameters.max_time_in_seconds = max(0.5, float(time_limit))
        if pure_sat or workers == 1:
            s.parameters.linearization_level = 0
        if workers == 2:
            # OR-Tools 9.15 default 2-worker portfolio omits `no_lp`; explicitly
            # pairing `no_lp` with `quick_restart_no_lp` (SAT) or `default_lp` (opt)
            # matches 4-worker speed on 1-2 vCPU deployments.
            s.parameters.subsolvers.extend(
                ["no_lp", "quick_restart_no_lp"] if pure_sat else ["no_lp", "default_lp"]
            )
        if opts.random_seed is not None:
            s.parameters.random_seed = opts.random_seed
        code = s.Solve(model, _ZeroOrPlateauCallback(plateau)) if plateau else s.Solve(model)
        return s, code

    # ---------------- STAGE A0: Pure SAT Hard CT + Zero-Free + Grade Parity + Contiguous + Clean ----------------
    if not has_hard_shortage:
        m0, x0, y0, _, _, _, _, _, nv0, nc0 = build_model(
            zero_slack=True,
            enforce_hard_ct=True,
            enforce_quality_clean=True,
            enforce_zero_free=True,
            enforce_grade_parity=True,
            enforce_contiguous_splits=True,
        )
        s0, c0 = _run_solver(m0, min(2.0, timeout_sec * 0.16), pure_sat=True)
        if c0 in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            raw_code, raw_status = c0, s0.StatusName(c0)
            sol_x = {k: int(s0.Value(v)) for k, v in x0.items()}
            sol_y = {k: int(s0.Value(v)) for k, v in y0.items()}
            sol_unp = {i: 0 for i in range(len(demands))}
            sol_ct_miss = 0
            num_vars, num_cons = nv0, nc0
            solved_clean = True
            solved_zero_free = True
            solved_grade_parity = True
            solved_contiguous = True

    # ---------------- STAGE A0b: Pure SAT Hard CT + Zero-Free + Grade Parity + Contiguous ----------------
    if sol_x is None and not has_hard_shortage:
        rem = max(1.0, min(4.5, (timeout_sec - (time.perf_counter() - t0)) * 0.32))
        m0b, x0b, y0b, _, _, _, _, _, nv0b, nc0b = build_model(
            zero_slack=True,
            enforce_hard_ct=True,
            enforce_quality_clean=False,
            enforce_zero_free=True,
            enforce_grade_parity=True,
            enforce_contiguous_splits=True,
        )
        s0b, c0b = _run_solver(m0b, rem, pure_sat=True)
        if c0b in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            raw_code, raw_status = c0b, s0b.StatusName(c0b)
            sol_x = {k: int(s0b.Value(v)) for k, v in x0b.items()}
            sol_y = {k: int(s0b.Value(v)) for k, v in y0b.items()}
            sol_unp = {i: 0 for i in range(len(demands))}
            sol_ct_miss = 0
            num_vars, num_cons = nv0b, nc0b
            solved_zero_free = True
            solved_grade_parity = True
            solved_contiguous = True

    # ---------------- STAGE A0c: Pure SAT Hard CT + Zero-Free + Grade Parity (relaxed contiguity) ----------------
    if sol_x is None and not has_hard_shortage:
        rem = max(1.0, min(3.5, (timeout_sec - (time.perf_counter() - t0)) * 0.30))
        m0c, x0c, y0c, _, _, _, _, _, nv0c, nc0c = build_model(
            zero_slack=True,
            enforce_hard_ct=True,
            enforce_quality_clean=False,
            enforce_zero_free=True,
            enforce_grade_parity=True,
            enforce_contiguous_splits=False,
        )
        s0c, c0c = _run_solver(m0c, rem, pure_sat=True)
        if c0c in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            raw_code, raw_status = c0c, s0c.StatusName(c0c)
            sol_x = {k: int(s0c.Value(v)) for k, v in x0c.items()}
            sol_y = {k: int(s0c.Value(v)) for k, v in y0c.items()}
            sol_unp = {i: 0 for i in range(len(demands))}
            sol_ct_miss = 0
            num_vars, num_cons = nv0c, nc0c
            solved_zero_free = True
            solved_grade_parity = True

    # ---------------- STAGE A0d: Pure SAT Hard CT (relaxed grade parity & zero-free) ----------------
    if sol_x is None and not has_hard_shortage:
        rem = max(1.0, min(3.5, (timeout_sec - (time.perf_counter() - t0)) * 0.35))
        m0d, x0d, y0d, _, _, _, _, _, nv0d, nc0d = build_model(
            zero_slack=True,
            enforce_hard_ct=True,
            enforce_quality_clean=False,
            enforce_zero_free=False,
            enforce_grade_parity=False,
            enforce_contiguous_splits=False,
        )
        s0d, c0d = _run_solver(m0d, rem, pure_sat=True)
        if c0d in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            raw_code, raw_status = c0d, s0d.StatusName(c0d)
            sol_x = {k: int(s0d.Value(v)) for k, v in x0d.items()}
            sol_y = {k: int(s0d.Value(v)) for k, v in y0d.items()}
            sol_unp = {i: 0 for i in range(len(demands))}
            sol_ct_miss = 0
            num_vars, num_cons = nv0d, nc0d

    # ---------------- STAGE A1: Soft CT Zero-Slack ----------------
    if sol_x is None and not has_hard_shortage:
        rem = max(1.0, min(5.0, (timeout_sec - (time.perf_counter() - t0)) * 0.45))
        m1, x1, y1, _, _, ct1, _, _, nv1, nc1 = build_model(
            zero_slack=True,
            enforce_hard_ct=False,
            enforce_quality_clean=False,
            enforce_zero_free=False,
        )
        if ct1:
            m1.Minimize(sum(ct1))
        s1, c1 = _run_solver(m1, rem, plateau=0.8)
        if c1 in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            raw_code, raw_status = c1, s1.StatusName(c1)
            sol_x = {k: int(s1.Value(v)) for k, v in x1.items()}
            sol_y = {k: int(s1.Value(v)) for k, v in y1.items()}
            sol_unp = {i: 0 for i in range(len(demands))}
            sol_ct_miss = sum(int(s1.Value(v)) for v in ct1)
            num_vars, num_cons = nv1, nc1
        elif c1 == cp_model.UNKNOWN:
            timed_out = True

    # ---------------- STAGE B1: Targeted-Slack for Known Pre-Check Bottlenecks ----------------
    if sol_x is None and bottleneck_eids:
        targeted = {
            i
            for i, d in enumerate(demands)
            if (
                d.demand_id in bottleneck_eids
                or not d.teacher_ids
                or any(tid in bottleneck_eids for tid in d.teacher_ids)
                or any(sid in bottleneck_eids for sid in d.section_ids)
                or any(rid in bottleneck_eids for rid in d.resource_ids)
            )
        }
        if 0 < len(targeted) < len(demands):
            rem = max(1.0, min(7.0, (timeout_sec - (time.perf_counter() - t0)) * 0.6))
            mb1, xb1, yb1, _, unpb1, ctb1, _, _, nvb1, ncb1 = build_model(
                zero_slack=False,
                open_slack_indices=targeted,
                enforce_hard_ct=False,
                add_cutting_planes=True,
            )
            obj_b1 = [
                unpb1[i] * (OPEN_SLACK_UNPLACED_WEIGHT * demands[i].block_size * demands[i].days_per_week)
                for i in targeted
            ]
            obj_b1.extend(v * OPEN_SLACK_CT_MISS_WEIGHT for v in ctb1)
            mb1.Minimize(sum(obj_b1))
            sb1, cb1 = _run_solver(mb1, rem)
            if cb1 in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                raw_code, raw_status = cb1, sb1.StatusName(cb1)
                sol_x = {k: int(sb1.Value(v)) for k, v in xb1.items()}
                sol_y = {k: int(sb1.Value(v)) for k, v in yb1.items()}
                sol_unp = {
                    i: (int(sb1.Value(unpb1[i])) if i in targeted else 0)
                    for i in range(len(demands))
                }
                sol_ct_miss = sum(int(sb1.Value(v)) for v in ctb1)
                num_vars, num_cons = nvb1, ncb1

    # ---------------- STAGE B2: Full Open-Slack Max-Placement Fallback ----------------
    if sol_x is None:
        rem = max(1.0, (timeout_sec - (time.perf_counter() - t0)) * 0.85)
        mb2, xb2, yb2, _, unpb2, ctb2, _, _, nvb2, ncb2 = build_model(
            zero_slack=False, enforce_hard_ct=False, add_cutting_planes=True
        )
        obj_b2 = [
            unpb2[i] * (OPEN_SLACK_UNPLACED_WEIGHT * demands[i].block_size * demands[i].days_per_week)
            for i in range(len(demands))
        ]
        obj_b2.extend(v * OPEN_SLACK_CT_MISS_WEIGHT for v in ctb2)
        mb2.Minimize(sum(obj_b2))
        sb2, cb2 = _run_solver(mb2, rem, plateau=1.5)
        raw_code, raw_status = cb2, sb2.StatusName(cb2)
        num_vars, num_cons = nvb2, ncb2
        if cb2 == cp_model.UNKNOWN:
            timed_out = True
        elif cb2 in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            sol_x = {k: int(sb2.Value(v)) for k, v in xb2.items()}
            sol_y = {k: int(sb2.Value(v)) for k, v in yb2.items()}
            sol_unp = {i: int(sb2.Value(v)) for i, v in unpb2.items()}
            sol_ct_miss = sum(int(sb2.Value(v)) for v in ctb2)
            if cb2 == cp_model.FEASIBLE and sum(sol_unp.values()) > 0 and not has_hard_shortage:
                timed_out = True

    # ---------------- STAGE C: Fast Warm-Started Contiguity & Soft Polish ----------------
    soft_penalty_val = 0
    if sol_x is not None and sol_y is not None and sol_unp is not None:
        rem_c = min(2.2, max(0.0, timeout_sec - (time.perf_counter() - t0)))
        if rem_c >= 0.4 and len(demands) > 0:
            mc, xc, yc, zc, _, ctc, t_sdp, s_sd, nvc, ncc = build_model(
                zero_slack=False,
                fixed_unplaced=sol_unp,
                enforce_hard_ct=(sol_ct_miss == 0),
                enforce_quality_clean=solved_clean,
                enforce_zero_free=solved_zero_free,
                enforce_grade_parity=solved_grade_parity,
                enforce_contiguous_splits=solved_contiguous,
            )
            if ctc:
                mc.Add(sum(ctc) <= sol_ct_miss)
                ncc += 1
            hinted_var_ids: set[int] = set()
            for k, val in sol_x.items():
                if k in xc:
                    v = xc[k]
                    vid = v.Index()
                    if vid not in hinted_var_ids:
                        mc.AddHint(v, val)
                        hinted_var_ids.add(vid)
            for k, val in sol_y.items():
                if k in yc:
                    v = yc[k]
                    vid = v.Index()
                    if vid not in hinted_var_ids:
                        mc.AddHint(v, val)
                        hinted_var_ids.add(vid)

            soft_terms: list[Any] = []
            # 0. Minimize grade-parity discrepancy if hard grade parity was infeasible
            if not solved_grade_parity:
                for grp_idx, (sh_id, _, _, d_indices) in enumerate(grade_parity_groups):
                    sh = shifts_dict.get(sh_id)
                    sat_p = get_shift_active_periods(sh, "SAT", working_days) if sh else 0
                    if sat_p <= 0:
                        continue
                    sat_exprs_c: list[Any] = []
                    for di in d_indices:
                        sat_vs = [
                            xc[(di, p)]
                            for p, _, _ in candidate_slots.get(di, [])
                            if p + demands[di].block_size - 1 <= sat_p and (di, p) in xc
                        ]
                        sat_exprs_c.append(sum(sat_vs) if sat_vs else 0)
                    g_min = mc.NewIntVar(0, 6, f"gmin_{grp_idx}")
                    g_max = mc.NewIntVar(0, 6, f"gmax_{grp_idx}")
                    nvc += 2
                    for se in sat_exprs_c:
                        mc.Add(g_min <= se)
                        mc.Add(g_max >= se)
                        ncc += 2
                    soft_terms.append((g_max - g_min) * GRADE_PARITY_WEIGHT)

            # 1. Strongly penalize non-contiguous split days (`sum(rises) > 1`) when not already hard-contiguous
            if not solved_contiguous:
                for d_idx, d in enumerate(demands):
                    if (not d.is_full_week) and (d.fixed_days is None) and d.num_blocks == 1:
                        rises_c: list[Any] = []
                        for j, dy in enumerate(ordered_working_days):
                            curr = zc.get((d_idx, dy))
                            if curr is None:
                                continue
                            prev = zc.get((d_idx, ordered_working_days[j - 1])) if j > 0 else None
                            if prev is None:
                                rises_c.append(curr)
                            else:
                                rv = mc.NewBoolVar(f"rc_{d_idx}_{j}")
                                nvc += 1
                                mc.Add(rv >= curr - prev)
                                ncc += 1
                                rises_c.append(rv)
                        if len(rises_c) > 1:
                            extra = mc.NewIntVar(0, len(rises_c), f"sc_{d_idx}")
                            nvc += 1
                            mc.Add(extra >= sum(rises_c) - 1)
                            ncc += 1
                            weight = SPLIT_SCATTER_WEIGHT if d_idx in contiguous_capable_demands else DAY_CONTIGUITY_WEIGHT
                            soft_terms.append(extra * weight)

            # 2. Penalize split-day fixed slices losing Saturday on half-day Sat
            for d_idx, d in enumerate(demands):
                if d.fixed_days and "SAT" in d.fixed_days and not d.is_full_week:
                    sh = shifts_dict.get(d.shift_id)
                    sat_p = get_shift_active_periods(sh, "SAT", working_days) if sh else 0
                    wk_p = int(sh["weekdayPeriods"]) if sh else 8
                    if 0 < sat_p < wk_p:
                        for p, _, _ in candidate_slots.get(d_idx, []):
                            if p + d.block_size - 1 > sat_p:
                                soft_terms.append(xc[(d_idx, p)] * HALF_DAY_SAT_SKIP_WEIGHT)

            # 3. If Stage A0 didn't run clean, also polish teacher & subject consecutive warnings
            if not solved_clean:
                for (sid, subj_id, day), p_vars in s_sd.items():
                    if len(p_vars) < 2:
                        continue
                    sec = sections_by_id.get(sid)
                    sh = shifts_dict.get(sec.shift_id) if sec else None
                    pmap = get_period_slots_by_number(sh) if sh else {}
                    by_p = {p: v for p, v in p_vars}
                    for p, v1 in by_p.items():
                        v2 = by_p.get(p + 1)
                        if v2 is not None and (
                            not pmap or pmap.get(p + 1, (-99, {}))[0] == pmap.get(p, (-99, {}))[0] + 1
                        ):
                            adj = mc.NewBoolVar(f"adj_{sid}_{subj_id}_{day}_{p}")
                            nvc += 1
                            mc.Add(adj >= v1 + v2 - 1)
                            ncc += 1
                            soft_terms.append(adj * SAME_SUBJ_CONSEC_WEIGHT)

                for tid, sh_id, day in {(t, sh_i, dd) for (t, sh_i, dd, _) in t_sdp}:
                    t = teachers_by_id.get(tid)
                    sh = shifts_dict.get(sh_id)
                    if not t or not sh:
                        continue
                    max_c = t.max_consecutive_periods
                    cap_d = get_shift_active_periods(sh, day, working_days)
                    if cap_d <= max_c:
                        continue
                    pmap = get_period_slots_by_number(sh)
                    runs: list[list[int]] = []
                    cur: list[int] = []
                    for p in range(1, cap_d + 1):
                        if not cur:
                            cur = [p]
                        elif pmap.get(p, (-99, {}))[0] == pmap.get(cur[-1], (-99, {}))[0] + 1:
                            cur.append(p)
                        else:
                            runs.append(cur)
                            cur = [p]
                    if cur:
                        runs.append(cur)
                    for run in runs:
                        if len(run) <= max_c:
                            continue
                        exprs = [
                            sum(t_sdp[(tid, sh_id, day, p)])
                            if (tid, sh_id, day, p) in t_sdp
                            else 0
                            for p in run
                        ]
                        for si in range(0, len(run) - max_c):
                            we = exprs[si : si + max_c + 1]
                            if all(not isinstance(e, int) for e in we):
                                exc = mc.NewBoolVar(f"tc_{tid}_{sh_id}_{day}_{run[si]}")
                                nvc += 1
                                mc.Add(exc >= sum(we) - max_c)
                                ncc += 1
                                soft_terms.append(exc * TEACHER_CONSEC_WEIGHT)

            if soft_terms:
                mc.Minimize(sum(soft_terms))
                sc, cc = _run_solver(mc, rem_c, plateau=0.6)
                if cc in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                    sol_x = {k: int(sc.Value(v)) for k, v in xc.items()}
                    sol_y = {k: int(sc.Value(v)) for k, v in yc.items()}
                    soft_penalty_val = int(round(sc.ObjectiveValue()))
                    num_vars, num_cons = nvc, ncc

    # Extract final MasterPlacements & UnplacedItems
    placements: list[MasterPlacement] = list(orphan_locks)
    unplaced_items: list[UnplacedItem] = []

    if sol_x is not None and sol_y is not None and sol_unp is not None:
        for d_idx, demand in enumerate(demands):
            locked_periods = {lp for lp, _ in locked_by_demand.get(demand.demand_id, [])}
            for p, _, elig_days in candidate_slots.get(d_idx, []):
                if sol_x.get((d_idx, p), 0) == 1:
                    chosen_days = sorted(
                        [d for d in elig_days if sol_y.get((d_idx, p, d), 0) == 1],
                        key=lambda x: DAY_ORDER.get(x, 99),
                    )
                    if not chosen_days:
                        chosen_days = list(elig_days)
                    placements.append(
                        MasterPlacement(
                            id=f"pl_{demand.demand_id}_p{p}",
                            shift_id=demand.shift_id,
                            period_number=p,
                            block_span=demand.block_size,
                            days=chosen_days,
                            section_ids=list(demand.section_ids),
                            subject_ids=list(demand.subject_ids),
                            teacher_ids=list(demand.teacher_ids),
                            resource_ids=list(demand.resource_ids),
                            requirement_id=demand.demand_id if demand.kind == "REQUIREMENT" else None,
                            elective_group_id=demand.demand_id if demand.kind == "ELECTIVE_GROUP" else None,
                            stream_sync_group_id=demand.stream_sync_group_id,
                            is_locked=(p in locked_periods),
                        )
                    )

        placements.sort(key=lambda pl: (pl.shift_id, pl.period_number, pl.id))
        timed_out_no_shortage = timed_out and not has_hard_shortage

        for d_idx, demand in enumerate(demands):
            ub = sol_unp.get(d_idx, 0)
            if ub > 0:
                reasons = _diagnose_unplaced_best_effort(
                    demand=demand,
                    valid_periods_count=len(candidate_slots.get(d_idx, [])),
                    placed=placements,
                    data=data,
                    shifts_dict=shifts_dict,
                    timed_out_without_shortage=timed_out_no_shortage,
                )
                unplaced_items.append(
                    UnplacedItem(
                        demand_id=demand.demand_id,
                        kind=demand.kind,  # type: ignore[arg-type]
                        label=demand.label,
                        block_size=demand.block_size,
                        blocks_unplaced=ub,
                        days_per_week=demand.days_per_week,
                        section_ids=list(demand.section_ids),
                        teacher_ids=list(demand.teacher_ids),
                        resource_ids=list(demand.resource_ids),
                        possible_reasons=reasons,
                    )
                )
    else:
        reason = (
            "Solver timed out before finding a solution — please retry (not a proven constraint conflict)."
            if (raw_code == cp_model.UNKNOWN or timed_out)
            else f"Solver exited with {raw_status}; see pre-check bottlenecks."
        )
        for demand in demands:
            unplaced_items.append(
                UnplacedItem(
                    demand_id=demand.demand_id,
                    kind=demand.kind,  # type: ignore[arg-type]
                    label=demand.label,
                    block_size=demand.block_size,
                    blocks_unplaced=demand.num_blocks,
                    days_per_week=demand.days_per_week,
                    section_ids=list(demand.section_ids),
                    teacher_ids=list(demand.teacher_ids),
                    resource_ids=list(demand.resource_ids),
                    possible_reasons=[reason],
                )
            )

    total_blocks_req = sum(d.num_blocks for d in demands)
    total_blocks_unp = sum(u.blocks_unplaced for u in unplaced_items)
    total_blocks_placed = max(0, total_blocks_req - total_blocks_unp)
    placement_pct = (
        round((total_blocks_placed / total_blocks_req) * 100.0, 2)
        if total_blocks_req > 0
        else 100.0
    )

    diagnostic_message: str | None = None
    if raw_code == cp_model.UNKNOWN and not placements:
        status: SolveStatus = "UNKNOWN"
        timed_out = True
        diagnostic_message = "Timed out before finding a solution — please retry (no constraint conflict detected)."
        precheck_bottlenecks.append(
            BottleneckItem(code="SOLVER_TIMED_OUT_RETRY", severity="SOFT", message=diagnostic_message)
        )
    elif raw_code == cp_model.INFEASIBLE and not placements:
        status = "INFEASIBLE"
        diagnostic_message = "No valid timetable exists under the current hard constraints. Review pre-check bottlenecks."
        precheck_bottlenecks.append(
            BottleneckItem(code="SOLVER_INFEASIBLE", severity="HARD", message=diagnostic_message)
        )
    elif total_blocks_unp > 0:
        status = "PARTIAL"
        if timed_out and not has_hard_shortage:
            diagnostic_message = "Solver timed out before placing all periods on a feasible input — please retry."
            precheck_bottlenecks.append(
                BottleneckItem(code="SOLVER_TIMED_OUT_RETRY", severity="SOFT", message=diagnostic_message)
            )
        else:
            diagnostic_message = (
                f"Placed {total_blocks_placed}/{total_blocks_req} daily subject blocks; "
                f"{total_blocks_unp} remain unplaced due to capacity/constraint bottlenecks."
            )
    elif raw_code == cp_model.OPTIMAL:
        status = "OPTIMAL"
        diagnostic_message = "All daily blocks placed cleanly with zero hard clashes."
    else:
        status = "FEASIBLE"
        diagnostic_message = "All daily blocks placed cleanly with zero hard clashes."

    placement_dicts = [p.model_dump(by_alias=True) for p in placements]
    hard_violations, soft_warnings = validate_schedule(raw_dict, placement_dicts)
    free_slots = compute_free_slots(raw_dict, placement_dicts)
    subject_summaries = _build_subject_summaries(demands, placements, shifts_dict, working_days)
    grade_parity_discrepancies, parity_warnings = _analyze_grade_parity(
        data, placements, shifts_dict, working_days
    )
    soft_warnings.extend(parity_warnings)
    free_slot_day_count = sum(len(fs.free_days) for fs in free_slots)
    solve_time_ms = int((time.perf_counter() - t0) * 1000)

    return SolveResponse(
        status=status,
        raw_solver_status=raw_status,
        timed_out=timed_out,
        diagnostic_message=diagnostic_message,
        placements=placements,
        free_slots=free_slots,
        subject_summaries=subject_summaries,
        grade_parity_discrepancies=grade_parity_discrepancies,
        precheck_bottlenecks=precheck_bottlenecks,
        unplaced_items=unplaced_items,
        warnings=soft_warnings,
        hard_violations=hard_violations,
        metrics=SolveMetrics(
            solve_time_ms=solve_time_ms,
            workers_used=workers,
            cpu_count=cfg.cpu_count,
            total_blocks_requested=total_blocks_req,
            total_blocks_placed=total_blocks_placed,
            total_blocks_unplaced=total_blocks_unp,
            placement_rate_pct=placement_pct,
            free_slot_day_count=free_slot_day_count,
            soft_penalty=soft_penalty_val,
            num_variables=num_vars,
            num_constraints=num_cons,
        ),
    )
