"""Auto-assign eligible teachers to unassigned Daily-Master curriculum requirements."""

from __future__ import annotations

from collections import defaultdict

from app.schemas import AutoAssignResponse, TimetableInput


def _est_weekly_periods(
    working_days_count: int,
    periods_per_day: int,
    days_per_week: int | None,
    fixed_days: list[str] | None,
) -> int:
    if fixed_days:
        return len(fixed_days) * periods_per_day
    if days_per_week is not None:
        return days_per_week * periods_per_day
    return working_days_count * periods_per_day


def auto_assign_teachers(data: TimetableInput) -> AutoAssignResponse:
    sections_by_id = {s.id: s for s in data.sections}
    teacher_load: dict[str, int] = defaultdict(int)
    wd_count = len(data.working_days)

    for req in data.requirements:
        if req.teacher_id:
            teacher_load[req.teacher_id] += _est_weekly_periods(
                wd_count, req.periods_per_day, req.days_per_week, req.fixed_days
            )
    for grp in data.elective_groups:
        est = _est_weekly_periods(
            wd_count, grp.periods_per_day, grp.days_per_week, grp.fixed_days
        )
        for opt in grp.options:
            teacher_load[opt.teacher_id] += est

    reqs_copy = [r.model_copy(deep=True) for r in data.requirements]
    indices = sorted(
        [i for i, r in enumerate(reqs_copy) if not r.teacher_id],
        key=lambda i: _est_weekly_periods(
            wd_count,
            reqs_copy[i].periods_per_day,
            reqs_copy[i].days_per_week,
            reqs_copy[i].fixed_days,
        ),
        reverse=True,
    )

    assigned_count = 0
    unassigned_ids: list[str] = []
    notes: list[str] = []

    for idx in indices:
        req = reqs_copy[idx]
        sec = sections_by_id.get(req.section_id)
        if not sec:
            unassigned_ids.append(req.id)
            continue

        est = _est_weekly_periods(
            wd_count, req.periods_per_day, req.days_per_week, req.fixed_days
        )
        candidates = []
        for t in data.teachers:
            if t.subject_ids and req.subject_id not in t.subject_ids:
                continue
            if t.eligible_grades and sec.grade not in t.eligible_grades:
                continue
            if t.allowed_shift_ids and sec.shift_id not in t.allowed_shift_ids:
                continue
            if teacher_load[t.id] + est > t.max_periods_per_week:
                continue
            ct_bonus = 0 if sec.class_teacher_id == t.id else 1
            ratio = teacher_load[t.id] / max(1, t.max_periods_per_week)
            candidates.append((ct_bonus, ratio, teacher_load[t.id], t.id))

        if candidates:
            candidates.sort()
            chosen = candidates[0][3]
            req.teacher_id = chosen
            teacher_load[chosen] += est
            assigned_count += 1
        else:
            unassigned_ids.append(req.id)
            notes.append(
                f"No eligible teacher with remaining capacity for {sec.name} ({req.subject_id})."
            )

    return AutoAssignResponse(
        requirements=reqs_copy,
        assigned_count=assigned_count,
        unassigned_requirement_ids=unassigned_ids,
        notes=notes,
    )
