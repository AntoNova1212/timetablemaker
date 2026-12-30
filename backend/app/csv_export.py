"""CSV exporters for the Daily-Master Grid (per shift) and Teacher-Wise views."""

from __future__ import annotations

import csv
import io
from collections import defaultdict

from app.schemas import MasterPlacement, TimetableInput
from app.validator import DAY_ORDER, get_effective_days, get_shift_active_periods

DAY_SHORT = {"MON": "Mon", "TUE": "Tue", "WED": "Wed", "THU": "Thu", "FRI": "Fri", "SAT": "Sat"}


def _fmt_min(m: int) -> str:
    h, mn = divmod(m, 60)
    return f"{h:02d}:{mn:02d}"


def format_day_list(days: list[str]) -> str:
    """Compact human-readable day label, e.g. Mon-Wed, Thu-Sat, or Mon/Wed/Fri."""
    ordered = sorted(set(days), key=lambda d: DAY_ORDER.get(d, 99))
    if not ordered:
        return ""
    if len(ordered) == 1:
        return DAY_SHORT.get(ordered[0], ordered[0])
    indices = [DAY_ORDER[d] for d in ordered]
    is_contiguous = all(indices[i + 1] == indices[i] + 1 for i in range(len(indices) - 1))
    if is_contiguous and len(ordered) >= 2:
        return f"{DAY_SHORT[ordered[0]]}-{DAY_SHORT[ordered[-1]]}"
    return "/".join(DAY_SHORT[d] for d in ordered)


def export_shift_master_grid_csv(
    data: TimetableInput,
    placements: list[MasterPlacement],
    shift_id: str,
) -> str:
    """Export one shift's Master Grid: sections as columns, periods (with assembly/lunch) as rows."""
    shift = next(sh for sh in data.shifts if sh.id == shift_id)
    shift_dict = shift.model_dump(by_alias=True)
    sections = [s for s in data.sections if s.shift_id == shift_id]
    subj_by_id = {s.id: s for s in data.subjects}
    t_by_id = {t.id: t for t in data.teachers}
    working_days = list(data.working_days)

    # cell_slices[(section_id, period_number)] -> list[(eff_days, label)]
    cell_slices: dict[tuple[str, int], list[tuple[list[str], str]]] = defaultdict(list)
    for pl in placements:
        if pl.shift_id != shift_id:
            continue
        eff = get_effective_days(shift_dict, working_days, list(pl.days), pl.period_number, pl.block_span)
        if not eff:
            continue
        if pl.elective_group_id:
            eg = next((g for g in data.elective_groups if g.id == pl.elective_group_id), None)
            codes = "/".join(subj_by_id[s].short_code if s in subj_by_id else s for s in pl.subject_ids)
            t_codes = "/".join(t_by_id[t].short_code if t in t_by_id else t for t in pl.teacher_ids)
            if eg and eg.group_kind == "COMMON_STREAM":
                base_label = f"{codes} ({t_codes}) [Combined]"
            else:
                base_label = f"2nd Lang {codes} ({t_codes})"
        else:
            subj = subj_by_id.get(pl.subject_ids[0])
            t = t_by_id.get(pl.teacher_ids[0]) if pl.teacher_ids else None
            base_label = f"{subj.short_code if subj else pl.subject_ids[0]} ({t.short_code if t else '-'})"
            if pl.block_span > 1:
                base_label += " [2P]"
        for sid in pl.section_ids:
            for p in range(pl.period_number, pl.period_number + pl.block_span):
                cell_slices[(sid, p)].append((eff, base_label))

    buf = io.StringIO()
    writer = csv.writer(buf)
    sat_note = (
        f"Half-Day Saturday: Periods 1-{shift.saturday_periods}"
        if 0 < shift.saturday_periods < shift.weekday_periods
        else ("Full Saturday" if shift.saturday_periods == shift.weekday_periods and "SAT" in working_days else "Mon-Fri")
    )
    writer.writerow(["School", data.school_name, "Academic Year", data.academic_year, "Board", data.board_preset])
    writer.writerow(["Shift", shift.name, "Schedule", sat_note, "Sections", len(sections)])
    writer.writerow(
        [
            "Class Teacher (P1)",
            "",
            *[
                t_by_id[sec.class_teacher_id].short_code
                if sec.class_teacher_id and sec.class_teacher_id in t_by_id
                else "-"
                for sec in sections
            ],
        ]
    )
    writer.writerow([])
    writer.writerow(["Slot", "Time", *[sec.name for sec in sections]])

    for slot in shift.slots:
        time_str = f"{_fmt_min(slot.start_min)}-{_fmt_min(slot.end_min)}"
        if slot.kind != "PERIOD":
            writer.writerow([slot.label, time_str, *[slot.label.upper() for _ in sections]])
            continue

        pnum = slot.period_number or slot.index
        active_days_at_p = [
            d for d in working_days if pnum <= get_shift_active_periods(shift_dict, d, working_days)
        ]
        sat_marker = " [Sat]" if ("SAT" in working_days and 0 < shift.saturday_periods < shift.weekday_periods and pnum <= shift.saturday_periods) else ""
        row = [f"{slot.label}{sat_marker}", time_str]

        for sec in sections:
            slices = cell_slices.get((sec.id, pnum), [])
            if not slices:
                row.append("Free")
                continue
            covered_days = {d for eff, _ in slices for d in eff}
            missing_days = [d for d in active_days_at_p if d not in covered_days]

            if len(slices) == 1 and not missing_days:
                row.append(slices[0][1])
            else:
                slices_sorted = sorted(slices, key=lambda x: DAY_ORDER.get(x[0][0], 99))
                parts = [f"{lbl} ({format_day_list(eff)})" for eff, lbl in slices_sorted]
                if missing_days:
                    parts.append(f"Free ({format_day_list(missing_days)})")
                row.append(" / ".join(parts))

        writer.writerow(row)

    return buf.getvalue()


def export_teacher_daily_csv(
    data: TimetableInput,
    placements: list[MasterPlacement],
    teacher_id: str,
) -> str:
    """Export one teacher's Daily-Master timetable across shifts with split-day tags & weekly load."""
    teacher = next(t for t in data.teachers if t.id == teacher_id)
    shifts_used = [
        sh
        for sh in data.shifts
        if not teacher.allowed_shift_ids or sh.id in teacher.allowed_shift_ids
    ]
    sec_by_id = {s.id: s for s in data.sections}
    subj_by_id = {s.id: s for s in data.subjects}
    res_by_id = {r.id: r for r in data.resources}
    eg_by_id = {g.id: g for g in data.elective_groups}
    working_days = list(data.working_days)

    cell_slices: dict[tuple[str, int], list[tuple[list[str], str]]] = defaultdict(list)
    day_totals: dict[str, int] = defaultdict(int)
    weekly_total = 0

    for pl in placements:
        if teacher_id not in pl.teacher_ids:
            continue
        sh = next((s for s in data.shifts if s.id == pl.shift_id), None)
        if not sh:
            continue
        eff = get_effective_days(sh.model_dump(by_alias=True), working_days, list(pl.days), pl.period_number, pl.block_span)
        if not eff:
            continue
        for d in eff:
            day_totals[d] += pl.block_span
            weekly_total += pl.block_span

        if pl.elective_group_id:
            eg = eg_by_id.get(pl.elective_group_id)
            opt = next((o for o in eg.options if o.teacher_id == teacher_id), None) if eg else None
            subj_name = subj_by_id[opt.subject_id].name if opt and opt.subject_id in subj_by_id else "Elective"
            secs = "/".join(sec_by_id[sid].name for sid in pl.section_ids if sid in sec_by_id)
            lbl = f"{secs} - {subj_name} (Elec)"
        else:
            sec_name = sec_by_id[pl.section_ids[0]].name if pl.section_ids[0] in sec_by_id else pl.section_ids[0]
            subj_name = subj_by_id[pl.subject_ids[0]].name if pl.subject_ids[0] in subj_by_id else pl.subject_ids[0]
            res = res_by_id.get(pl.resource_ids[0]) if pl.resource_ids else None
            lbl = f"{sec_name} - {subj_name}{f' [{res.name}]' if res else ''}{' [2P]' if pl.block_span > 1 else ''}"

        for p in range(pl.period_number, pl.period_number + pl.block_span):
            cell_slices[(pl.shift_id, p)].append((eff, lbl))

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["School", data.school_name, "Academic Year", data.academic_year])
    writer.writerow(["Teacher", f"{teacher.name} ({teacher.short_code})", "Type", "Guest" if teacher.is_guest else "Full-Time"])
    writer.writerow(["Weekly Load", f"{weekly_total} / {teacher.max_periods_per_week}", "Max/Day", teacher.max_periods_per_day])
    writer.writerow([])
    writer.writerow(["Shift", "Slot", "Time", *[DAY_SHORT[d] for d in working_days]])

    for sh in shifts_used:
        sh_dict = sh.model_dump(by_alias=True)
        for slot in sh.slots:
            if slot.kind != "PERIOD":
                continue
            pnum = slot.period_number or slot.index
            time_str = f"{_fmt_min(slot.start_min)}-{_fmt_min(slot.end_min)}"
            slices = cell_slices.get((sh.id, pnum), [])
            row = [sh.name, slot.label, time_str]
            for d in working_days:
                if pnum > get_shift_active_periods(sh_dict, d, working_days):
                    row.append("-")
                else:
                    matched = [lbl for eff, lbl in slices if d in eff]
                    row.append(matched[0] if matched else "Free")
            writer.writerow(row)

    writer.writerow([])
    writer.writerow(["Daily Total", "", "", *[day_totals.get(d, 0) for d in working_days]])
    return buf.getvalue()
