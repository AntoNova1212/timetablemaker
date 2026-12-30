"""OS-affinity-enforced hardware benchmark for the Slotify Daily-Master 30x45 school.

Tests true 1-vCPU (w=2, 4, 8), 2-vCPU (w=2, 4), and 4-vCPU (w=4) pinned cores
for Half-Day Saturday (6 working days, 44 period-days/section), Mon-Fri (5 days),
and Over-constrained Partial mode, and exports sample Master Grid & Teacher CSVs.
"""

from __future__ import annotations

import ctypes
import os
import platform
import statistics
from collections import Counter
from pathlib import Path

from app.config import Settings
from app.csv_export import export_shift_master_grid_csv, export_teacher_daily_csv
from app.sample_data import build_30x45_school
from app.schemas import SolveOptions
from app.solver import solve_timetable


def set_cpu_affinity(num_cores: int) -> tuple[bool, str]:
    mask = (1 << num_cores) - 1
    if os.name == "nt":
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.GetCurrentProcess()
        kernel32.SetProcessAffinityMask.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
        kernel32.SetProcessAffinityMask.restype = ctypes.c_int
        ok = bool(kernel32.SetProcessAffinityMask(handle, mask))
        return ok, f"Win32 SetProcessAffinityMask(0x{mask:X})"
    if hasattr(os, "sched_setaffinity"):
        os.sched_setaffinity(0, set(range(num_cores)))
        return True, f"Linux sched_setaffinity({num_cores})"
    return False, "UNENFORCED"


def _ct_p1_count(school, placements) -> tuple[int, int]:
    sec_by_id = {s.id: s for s in school.sections}
    covered = set()
    for pl in placements:
        if pl.requirement_id and pl.period_number == 1:
            sid = pl.section_ids[0]
            if sec_by_id[sid].class_teacher_id in pl.teacher_ids:
                covered.add(sid)
    total = sum(1 for s in school.sections if s.class_teacher_id)
    return len(covered), total


def run_profile(
    label: str,
    pinned_cores: int,
    workers: int,
    half_day_sat: bool = True,
    seeds: list[int] | None = None,
    overconstrain: bool = False,
):
    seed_list = seeds or [100, 101, 102]
    enforced, method = set_cpu_affinity(pinned_cores)
    assert enforced, f"Affinity failed: {method}"

    school = build_30x45_school(half_day_saturday=half_day_sat)
    if overconstrain:
        for t in school.teachers:
            if t.id == "t_m_san_1":
                t.max_periods_per_week = 15

    cfg = Settings(
        allowed_origins=["*"],
        solver_max_workers=workers,
        solver_timeout_sec=20.0,
        solver_rate_limit_per_min=60,
        solver_max_concurrent=2,
        cpu_count=pinned_cores,
    )

    times_ms: list[int] = []
    timeouts = 0
    last_res = None
    for sd in seed_list:
        res = solve_timetable(school, SolveOptions(timeout_sec=20.0, random_seed=sd), settings=cfg)
        times_ms.append(res.metrics.solve_time_ms)
        if res.timed_out:
            timeouts += 1
        last_res = res

    assert last_res is not None
    med_s = statistics.median(times_ms) / 1000.0
    max_s = max(times_ms) / 1000.0
    ct_hits, ct_total = _ct_p1_count(school, last_res.placements)
    wc = Counter(w.code for w in last_res.warnings)

    print(
        f"{label:<36} | cores={pinned_cores} w={workers} seeds={len(seed_list)} | "
        f"med={med_s:>5.2f}s max={max_s:>5.2f}s | "
        f"{last_res.status:<8} (to={timeouts}) | "
        f"blocks={last_res.metrics.total_blocks_placed:>3}/{last_res.metrics.total_blocks_requested:<3} | "
        f"CT_P1={ct_hits}/{ct_total} | free={last_res.metrics.free_slot_day_count} | "
        f"hard={len(last_res.hard_violations)} soft={len(last_res.warnings)} {dict(wc)} | "
        f"vars={last_res.metrics.num_variables}"
    )
    return school, last_res


if __name__ == "__main__":
    print(f"Host: {platform.processor() or platform.machine()} ({os.cpu_count()} logical CPUs)")
    print("CPU Affinity Enforcement: Win32 SetProcessAffinityMask per profile")
    print()

    print("=== 1) True 1-vCPU Affinity (Half-Day Saturday 30x45) — w = 2, 4, 8 ===")
    run_profile("1-vCPU 30x45 Half-Sat (w=2)", pinned_cores=1, workers=2)
    run_profile("1-vCPU 30x45 Half-Sat (w=4)", pinned_cores=1, workers=4)
    run_profile("1-vCPU 30x45 Half-Sat (w=8)", pinned_cores=1, workers=8)
    print()

    print("=== 2) Production Tiers (True 2-vCPU & 4-vCPU Affinity) ===")
    school_sat, res_sat = run_profile("2-vCPU 30x45 Half-Sat (w=2)", pinned_cores=2, workers=2)
    run_profile("4-vCPU 30x45 Half-Sat (w=4)", pinned_cores=4, workers=4)
    run_profile("2-vCPU 30x45 Mon-Fri (w=2)", pinned_cores=2, workers=2, half_day_sat=False)
    run_profile("2-vCPU Over-constrained (w=2)", pinned_cores=2, workers=2, overconstrain=True)
    print()

    # Export sample Master Grids (Morning & Afternoon) + Teacher CSVs
    exports_dir = Path(__file__).resolve().parent / "exports"
    exports_dir.mkdir(exist_ok=True)
    morning_csv = export_shift_master_grid_csv(school_sat, res_sat.placements, "shift_morning")
    afternoon_csv = export_shift_master_grid_csv(school_sat, res_sat.placements, "shift_afternoon")
    t_cross_csv = export_teacher_daily_csv(school_sat, res_sat.placements, "t_pe_1")
    t_sci_csv = export_teacher_daily_csv(school_sat, res_sat.placements, "t_m_sci_1")

    (exports_dir / "master_grid_morning_shift.csv").write_text(morning_csv, encoding="utf-8")
    (exports_dir / "master_grid_afternoon_shift.csv").write_text(afternoon_csv, encoding="utf-8")
    (exports_dir / "teacher_vikram_singh_daily.csv").write_text(t_cross_csv, encoding="utf-8")
    (exports_dir / "teacher_kavita_nair_1_daily.csv").write_text(t_sci_csv, encoding="utf-8")
    print(f"Exported Daily-Master CSVs to: {exports_dir}")
