"""Realistic, mathematically verified 30-section x 45-teacher Daily-Master Indian CBSE school.

Features exercised simultaneously:
- 2 overlapping shifts (Morning P8 13:10-13:50 overlaps Afternoon P1 13:25-14:00)
- 8 weekday periods + Half-Day Saturday (first 4 periods of the same master grid)
- 30 sections: 18 Morning (Grades 5-10 x A/B/C) + 12 Afternoon (Grades 1-4 x A/B/C)
- 45 teachers: 24 Morning Core + 14 Afternoon Core + 4 Cross-Shift Full-Time + 3 Guest Teachers
- 30/30 unique Class Teachers in Period 1
- Flexible solver-chosen split days (`daysPerWeek` without `fixedDays`):
  - Art & Music (3 days/wk) + PE (3 days/wk, with Saturday-pinned sections)
  - Science Practical (3 days/wk) + Computer Lab (2 days/wk)
- Fixed-day Guest Teachers with limited availability windows
- 5 parallel 2nd Language Elective Groups (Hindi / Sanskrit / French across A, B, C)
- 4 shared limited resources (Science Lab, Computer Lab, Sports Ground, Art Studio)
- Zero unintended free periods (44/44 period-days filled for every section!)
"""

from __future__ import annotations

from app.schemas import (
    CurriculumRequirement,
    ElectiveGroup,
    ElectiveOption,
    Resource,
    Section,
    Shift,
    ShiftSlot,
    Subject,
    Teacher,
    TimeWindow,
    TimetableInput,
)


def build_30x45_school(half_day_saturday: bool = True) -> TimetableInput:
    morning_slots = [
        ShiftSlot(index=0, kind="ASSEMBLY", label="Morning Assembly", start_min=465, end_min=480),
        ShiftSlot(index=1, period_number=1, kind="PERIOD", label="Period 1", start_min=480, end_min=520),
        ShiftSlot(index=2, period_number=2, kind="PERIOD", label="Period 2", start_min=520, end_min=560),
        ShiftSlot(index=3, period_number=3, kind="PERIOD", label="Period 3", start_min=560, end_min=600),
        ShiftSlot(index=4, period_number=4, kind="PERIOD", label="Period 4", start_min=600, end_min=640),
        ShiftSlot(index=5, kind="LUNCH", label="Lunch Break", start_min=640, end_min=670),
        ShiftSlot(index=6, period_number=5, kind="PERIOD", label="Period 5", start_min=670, end_min=710),
        ShiftSlot(index=7, period_number=6, kind="PERIOD", label="Period 6", start_min=710, end_min=750),
        ShiftSlot(index=8, period_number=7, kind="PERIOD", label="Period 7", start_min=750, end_min=790),
        ShiftSlot(index=9, period_number=8, kind="PERIOD", label="Period 8", start_min=790, end_min=830),
    ]

    afternoon_slots = [
        ShiftSlot(index=0, kind="ASSEMBLY", label="Afternoon Assembly", start_min=795, end_min=805),
        ShiftSlot(index=1, period_number=1, kind="PERIOD", label="Period 1", start_min=805, end_min=840),
        ShiftSlot(index=2, period_number=2, kind="PERIOD", label="Period 2", start_min=840, end_min=875),
        ShiftSlot(index=3, period_number=3, kind="PERIOD", label="Period 3", start_min=875, end_min=910),
        ShiftSlot(index=4, period_number=4, kind="PERIOD", label="Period 4", start_min=910, end_min=945),
        ShiftSlot(index=5, kind="LUNCH", label="Lunch Break", start_min=945, end_min=970),
        ShiftSlot(index=6, period_number=5, kind="PERIOD", label="Period 5", start_min=970, end_min=1005),
        ShiftSlot(index=7, period_number=6, kind="PERIOD", label="Period 6", start_min=1005, end_min=1040),
        ShiftSlot(index=8, period_number=7, kind="PERIOD", label="Period 7", start_min=1040, end_min=1075),
        ShiftSlot(index=9, period_number=8, kind="PERIOD", label="Period 8", start_min=1075, end_min=1110),
    ]

    working_days = (
        ["MON", "TUE", "WED", "THU", "FRI", "SAT"]
        if half_day_saturday
        else ["MON", "TUE", "WED", "THU", "FRI"]
    )
    sat_periods = 4 if half_day_saturday else 0

    shifts = [
        Shift(
            id="shift_morning",
            name="Morning Shift (Classes 5-10)",
            start_min=465,
            end_min=830,
            weekday_periods=8,
            saturday_periods=sat_periods,
            slots=morning_slots,
        ),
        Shift(
            id="shift_afternoon",
            name="Afternoon Shift (Classes 1-4)",
            start_min=795,
            end_min=1110,
            weekday_periods=8,
            saturday_periods=sat_periods,
            slots=afternoon_slots,
        ),
    ]

    resources = [
        Resource(id="res_sci_lab", name="Composite Science Lab", type="LAB", capacity=3),
        Resource(id="res_comp_lab", name="Computer Lab", type="LAB", capacity=3),
        Resource(id="res_playground", name="Sports Ground", type="PLAYGROUND", capacity=4),
        Resource(id="res_art_room", name="Art & Music Studio", type="HALL", capacity=4),
    ]

    subjects = [
        Subject(id="sub_eng", name="English", short_code="ENG", color="#dbeafe", category="CORE"),
        Subject(id="sub_math", name="Mathematics", short_code="MAT", color="#e0e7ff", category="CORE"),
        Subject(id="sub_sci", name="Science", short_code="SCI", color="#dcfce7", category="CORE"),
        Subject(id="sub_sst", name="Social Science", short_code="SST", color="#fef3c7", category="CORE"),
        Subject(id="sub_hin", name="Hindi", short_code="HIN", color="#fce7f3", category="LANGUAGE"),
        Subject(id="sub_san", name="Sanskrit", short_code="SAN", color="#ede9fe", category="LANGUAGE"),
        Subject(id="sub_fre", name="French", short_code="FRE", color="#f3e8ff", category="LANGUAGE"),
        Subject(id="sub_comp", name="Computer Science", short_code="CMP", color="#cffafe", category="CORE"),
        Subject(id="sub_gk", name="GK & Reading", short_code="GKR", color="#f1f5f9", category="CORE"),
        Subject(
            id="sub_sci_lab",
            name="Science Practical",
            short_code="SLAB",
            color="#bbf7d0",
            category="LAB",
            required_resource_id="res_sci_lab",
        ),
        Subject(
            id="sub_comp_lab",
            name="Computer Lab",
            short_code="CLAB",
            color="#a5f3fc",
            category="LAB",
            required_resource_id="res_comp_lab",
        ),
        Subject(
            id="sub_pe",
            name="Physical Education",
            short_code="PE",
            color="#ffedd5",
            category="ACTIVITY",
            required_resource_id="res_playground",
        ),
        Subject(
            id="sub_art",
            name="Art & Music",
            short_code="ART",
            color="#fee2e2",
            category="ACTIVITY",
            required_resource_id="res_art_room",
        ),
    ]

    morning_grades = ["5", "6", "7", "8", "9", "10"]
    afternoon_grades = ["1", "2", "3", "4"]
    sec_letters = ["A", "B", "C"]

    morning_sections = [
        Section(id=f"sec_{g}{l.lower()}", shift_id="shift_morning", grade=g, name=f"{g}-{l}", class_teacher_period=1)
        for g in morning_grades
        for l in sec_letters
    ]
    afternoon_sections = [
        Section(id=f"sec_{g}{l.lower()}", shift_id="shift_afternoon", grade=g, name=f"{g}-{l}", class_teacher_period=1)
        for g in afternoon_grades
        for l in sec_letters
    ]
    sections = morning_sections + afternoon_sections

    teachers: list[Teacher] = []

    def add_teacher(
        tid: str,
        name: str,
        code: str,
        subjs: list[str],
        grades: list[str],
        allowed_shifts: list[str],
        max_day: int = 6,
        max_week: int = 36,
        max_consec: int = 3,
        is_guest: bool = False,
        availability: dict | None = None,
    ) -> str:
        teachers.append(
            Teacher(
                id=tid,
                name=name,
                short_code=code,
                subject_ids=subjs,
                eligible_grades=grades,
                allowed_shift_ids=allowed_shifts,
                max_periods_per_day=max_day,
                max_periods_per_week=max_week,
                max_consecutive_periods=max_consec,
                is_guest=is_guest,
                availability=availability,
            )
        )
        return tid

    # Morning Core (24 teachers)
    m_eng = [
        add_teacher(f"t_m_eng_{i}", f"Ms. Ananya Mehta {i}", f"ME{i}", ["sub_eng"], morning_grades, ["shift_morning"], max_day=6, max_week=34)
        for i in range(1, 5)
    ]
    m_math = [
        add_teacher(f"t_m_math_{i}", f"Mr. Rajesh Kulkarni {i}", f"MM{i}", ["sub_math"], morning_grades, ["shift_morning"], max_day=6, max_week=34)
        for i in range(1, 5)
    ]
    m_sci = [
        add_teacher(f"t_m_sci_{i}", f"Dr. Kavita Nair {i}", f"MS{i}", ["sub_sci", "sub_sci_lab"], morning_grades, ["shift_morning"], max_day=6, max_week=36)
        for i in range(1, 6)
    ]
    m_sst = [
        add_teacher(f"t_m_sst_{i}", f"Mr. Suresh Iyer {i}", f"MT{i}", ["sub_sst"], morning_grades, ["shift_morning"], max_day=6, max_week=36)
        for i in range(1, 4)
    ]
    m_hin = [
        add_teacher(f"t_m_hin_{i}", f"Mrs. Sunita Sharma {i}", f"MH{i}", ["sub_hin"], morning_grades, ["shift_morning"], max_day=6, max_week=34)
        for i in range(1, 3)
    ]
    m_san = add_teacher("t_m_san_1", "Pt. Ramesh Shastri", "MSN", ["sub_san"], morning_grades, ["shift_morning"], max_day=6, max_week=34)
    m_fre = add_teacher("t_m_fre_1", "Ms. Priya Deshmukh", "MFR", ["sub_fre"], morning_grades, ["shift_morning"], max_day=6, max_week=34)
    m_comp = [
        add_teacher(f"t_m_comp_{i}", f"Mr. Vivek Verma {i}", f"MC{i}", ["sub_comp", "sub_comp_lab"], morning_grades, ["shift_morning"], max_day=6, max_week=36)
        for i in range(1, 5)
    ]

    # Afternoon Core (14 teachers)
    a_eng = [
        add_teacher(f"t_a_eng_{i}", f"Ms. Neha Kapoor {i}", f"AE{i}", ["sub_eng"], afternoon_grades, ["shift_afternoon"], max_day=6, max_week=32)
        for i in range(1, 4)
    ]
    a_math = [
        add_teacher(f"t_a_math_{i}", f"Mr. Amit Joshi {i}", f"AM{i}", ["sub_math"], afternoon_grades, ["shift_afternoon"], max_day=6, max_week=32)
        for i in range(1, 4)
    ]
    a_evs = [
        add_teacher(f"t_a_evs_{i}", f"Mrs. Pooja Menon {i}", f"AS{i}", ["sub_sci"], afternoon_grades, ["shift_afternoon"], max_day=6, max_week=36)
        for i in range(1, 3)
    ]
    a_hin = [
        add_teacher(f"t_a_hin_{i}", f"Mrs. Rekha Gupta {i}", f"AH{i}", ["sub_hin"], afternoon_grades, ["shift_afternoon"], max_day=6, max_week=36)
        for i in range(1, 3)
    ]
    a_comp = [
        add_teacher(f"t_a_comp_{i}", f"Mr. Deepak Rao {i}", f"AC{i}", ["sub_comp"], afternoon_grades, ["shift_afternoon"], max_day=6, max_week=36)
        for i in range(1, 3)
    ]
    a_gk = [
        add_teacher(f"t_a_gk_{i}", f"Ms. Divya Nair {i}", f"AG{i}", ["sub_gk"], afternoon_grades, ["shift_afternoon"], max_day=6, max_week=36)
        for i in range(1, 3)
    ]

    # Cross-Shift Full-Time Specialists (4) + Guest Teachers (3) = 7
    all_grades = afternoon_grades + morning_grades
    both_shifts = ["shift_morning", "shift_afternoon"]
    pe_ft_1 = add_teacher("t_pe_1", "Coach Vikram Singh", "PE1", ["sub_pe"], all_grades, both_shifts, max_day=6, max_week=34)
    pe_ft_2 = add_teacher("t_pe_2", "Coach Meera Patil", "PE2", ["sub_pe"], all_grades, both_shifts, max_day=6, max_week=34)
    pe_guest_1 = add_teacher(
        "t_pe_guest_1",
        "Coach Arjun Dev (Guest)",
        "PG1",
        ["sub_pe"],
        all_grades,
        both_shifts,
        max_day=6,
        max_week=30,
        is_guest=True,
        availability={
            d: [TimeWindow(start_min=520, end_min=945)]  # 08:40-15:45 (P2-P4 Morning + P2-P4 Afternoon)
            for d in ("MON", "TUE", "WED", "THU", "FRI", "SAT")
        },
    )

    art_ft_1 = add_teacher("t_art_1", "Mrs. Shalini Bose", "AR1", ["sub_art"], all_grades, both_shifts, max_day=7, max_week=34)
    art_ft_2 = add_teacher("t_art_2", "Mr. Karan Malhotra", "AR2", ["sub_art"], all_grades, both_shifts, max_day=7, max_week=34)
    art_guest_1 = add_teacher(
        "t_art_guest_1",
        "Ustad Farhan Khan (Guest)",
        "AG1",
        ["sub_art"],
        all_grades,
        both_shifts,
        max_day=6,
        max_week=30,
        is_guest=True,
        availability={
            d: [TimeWindow(start_min=520, end_min=945)]  # 08:40-15:45 (P2-P4 Morning + P2-P4 Afternoon)
            for d in ("MON", "TUE", "WED", "THU", "FRI", "SAT")
        },
    )
    comp_guest_1 = add_teacher(
        "t_comp_guest_1",
        "Mr. Rohan Deshpande (Guest)",
        "CG1",
        ["sub_comp_lab"],
        all_grades,
        both_shifts,
        max_day=6,
        max_week=30,
        is_guest=True,
        availability={
            "MON": [TimeWindow(start_min=480, end_min=1110)],
            "TUE": [TimeWindow(start_min=480, end_min=1110)],
            "WED": [TimeWindow(start_min=480, end_min=1110)],
            "THU": [TimeWindow(start_min=480, end_min=1110)],
            "FRI": [TimeWindow(start_min=480, end_min=1110)],
        },
    )

    assert len(sections) == 30
    assert len(teachers) == 45

    requirements: list[CurriculumRequirement] = []
    elective_groups: list[ElectiveGroup] = []
    rc = 0

    def add_req(
        sec_id: str,
        subj_id: str,
        tid: str,
        ppd: int = 1,
        block_size: int = 1,
        days_per_week: int | None = None,
        fixed_days: list | None = None,
        pin_to_saturday: bool = False,
        res_id: str | None = None,
    ) -> None:
        nonlocal rc
        rc += 1
        requirements.append(
            CurriculumRequirement(
                id=f"req_{rc}",
                section_id=sec_id,
                subject_id=subj_id,
                periods_per_day=ppd,
                block_size=block_size,
                days_per_week=days_per_week,
                fixed_days=fixed_days,
                pin_to_saturday=pin_to_saturday,
                teacher_id=tid,
                resource_id=res_id,
            )
        )

    # Morning assignments (18 sections: Grades 5-10)
    eng_assign = [m_eng[i % 4] for i in range(18)]
    math_assign = [m_math[i % 4] for i in range(18)]
    sci_assign = [m_sci[i % 5] for i in range(18)]
    sst_assign = [m_sst[i % 3] for i in range(18)]
    comp_assign = [m_comp[i % 4] for i in range(18)]

    # Balanced Morning lab assignments (every teacher <= 29-30 weekday periods & <= 6 on Wed for 100% contiguity!):
    # Grades 5-6 (0..5): Sci Lab 2d + Comp Lab 3d = 5d Mon-Fri
    # Grades 7-8 (6..11): Sci Lab 3d + Comp Lab 2d = 5d Mon-Fri
    # Grades 9-10 (12..17): DOUBLE-PERIOD split labs (blockSize=2: Sci Lab 2d x 2p + Comp Lab 3d x 2p = 5d x 2p)
    #   -> All 3 sections in Grade 9 and all 3 in Grade 10 have DISTINCT lab teachers!
    m_sci_lab_assign = [
        # Grades 5-6 (2d each): m_sci[0](1), m_sci[1](2), m_sci[2](1), m_sci[3](2)
        m_sci[0], m_sci[1], m_sci[1], m_sci[2], m_sci[3], m_sci[3],
        # Grades 7-8 (3d each): m_sci[0](1), m_sci[2](1), m_sci[3](2), m_sci[4](2)
        m_sci[0], m_sci[2], m_sci[3], m_sci[3], m_sci[4], m_sci[4],
        # Grade 9 (2d x 2p): 3 distinct teachers; Grade 10 (2d x 2p): 3 distinct teachers
        m_sci[0], m_sci[1], m_sci[4], m_sci[2], m_sci[3], m_sci[4],
    ]
    m_comp_lab_assign = [
        # Grades 5-6 (3d each): 1 per m_comp + 2 comp_guest_1
        m_comp[0], m_comp[1], m_comp[2], m_comp[3], comp_guest_1, comp_guest_1,
        # Grades 7-8 (2d each): 2, 2, 1, 1 across m_comp[0..3]
        m_comp[0], m_comp[0], m_comp[1], m_comp[1], m_comp[2], m_comp[3],
        # Grade 9 (3d x 2p): 3 distinct teachers; Grade 10 (3d x 2p): 3 distinct teachers
        m_comp[0], m_comp[1], comp_guest_1, m_comp[2], m_comp[3], comp_guest_1,
    ]

    # 18 unique, grade-coherent Morning Class Teachers (so every grade keeps <= 3 full-week subjects in P1..P4!)
    morning_ct_map = {
        "sec_5a": eng_assign[0],
        "sec_5b": eng_assign[1],
        "sec_5c": eng_assign[2],
        "sec_6a": eng_assign[3],
        "sec_6b": comp_assign[4],
        "sec_6c": comp_assign[5],
        "sec_7a": comp_assign[6],
        "sec_7b": comp_assign[7],
        "sec_7c": math_assign[8],
        "sec_8a": math_assign[9],
        "sec_8b": math_assign[10],
        "sec_8c": math_assign[11],
        "sec_9a": sci_assign[12],
        "sec_9b": sci_assign[13],
        "sec_9c": sci_assign[14],
        "sec_10a": sci_assign[15],
        "sec_10b": sci_assign[16],
        "sec_10c": sst_assign[17],
    }
    for sec in morning_sections:
        sec.class_teacher_id = morning_ct_map[sec.id]

    # Split PE + Art counts:
    # Half-day Saturday (6 working days): PE (3d) + Art (3d) = 6d (fills a P1-P4 row contiguously: Mon-Wed / Thu-Sat!)
    # Mon-Fri (5 working days): PE (2d) + Art (3d) = 5d
    pe_days = 3 if half_day_saturday else 2
    art_days = 3

    for i, sec in enumerate(morning_sections):
        is_senior = sec.grade in ("9", "10")
        add_req(sec.id, "sub_eng", eng_assign[i])
        # Pin Board-Prep Grades 9-10 Math to Saturday (1-2 per Math teacher + 1 CT P1 <= 3 consecutive!)
        pin_math_sat = half_day_saturday and is_senior
        add_req(sec.id, "sub_math", math_assign[i], pin_to_saturday=pin_math_sat)
        add_req(sec.id, "sub_sci", sci_assign[i])
        add_req(sec.id, "sub_sst", sst_assign[i])

        if sec.grade == "5":
            add_req(sec.id, "sub_hin", m_hin[1])

        if is_senior:
            # Grades 9-10: Double-Period Split Labs (blockSize=2, never across lunch!)
            # Science Practical (2d x 2p = 4p/wk) + Computer Lab (3d x 2p = 6p/wk) = 5d x 2p on Mon-Fri!
            add_req(
                sec.id,
                "sub_sci_lab",
                m_sci_lab_assign[i],
                ppd=2,
                block_size=2,
                days_per_week=2,
                res_id="res_sci_lab",
            )
            add_req(
                sec.id,
                "sub_comp_lab",
                m_comp_lab_assign[i],
                ppd=2,
                block_size=2,
                days_per_week=3,
                res_id="res_comp_lab",
            )
        else:
            # Grades 5-6: Sci Lab 2d + Comp Lab 3d; Grades 7-8: Sci Lab 3d + Comp Lab 2d (5d Mon-Fri)
            add_req(sec.id, "sub_comp", comp_assign[i])
            sci_lab_d = 2 if sec.grade in ("5", "6") else 3
            comp_lab_d = 3 if sec.grade in ("5", "6") else 2
            add_req(sec.id, "sub_sci_lab", m_sci_lab_assign[i], days_per_week=sci_lab_d, res_id="res_sci_lab")
            add_req(sec.id, "sub_comp_lab", m_comp_lab_assign[i], days_per_week=comp_lab_d, res_id="res_comp_lab")

        # Flexible split Row A (6 days Mon-Sat, or 5 days Mon-Fri): PE + Art
        # Symmetric 6+6+6 Morning (+ 4+4+4 Afternoon = 10/10/10 -> 3 Mon-Wed + 3 Thu-Sat in Morning P2-P4!)
        if i < 6:
            pe_t = pe_ft_1
            pin_pe = half_day_saturday and (i < 2)
        elif i < 12:
            pe_t = pe_ft_2
            pin_pe = half_day_saturday and (i < 8)
        else:
            pe_t = pe_guest_1
            # Max 3 Morning sections pinned to Sat (P2-P4, since P1 is reserved for Class Teachers!)
            pin_pe = half_day_saturday and (i >= 15)
        add_req(
            sec.id,
            "sub_pe",
            pe_t,
            days_per_week=pe_days,
            pin_to_saturday=pin_pe,
            res_id="res_playground",
        )

        if i < 6:
            art_t = art_ft_1
        elif i < 12:
            art_t = art_ft_2
        else:
            art_t = art_guest_1
        add_req(sec.id, "sub_art", art_t, days_per_week=art_days, res_id="res_art_room")

    # Parallel 2nd Language Elective Groups for Grades 6-10 (full-week daily)
    for g_idx, g in enumerate(["6", "7", "8", "9", "10"]):
        g_secs = [f"sec_{g}a", f"sec_{g}b", f"sec_{g}c"]
        hin_t = m_hin[0] if g_idx < 4 else m_hin[1]
        elective_groups.append(
            ElectiveGroup(
                id=f"eg_lang_g{g}",
                name=f"Class {g} 2nd Language (Hindi / Sanskrit / French)",
                shift_id="shift_morning",
                section_ids=g_secs,
                periods_per_day=1,
                block_size=1,
                options=[
                    ElectiveOption(subject_id="sub_hin", teacher_id=hin_t),
                    ElectiveOption(subject_id="sub_san", teacher_id=m_san),
                    ElectiveOption(subject_id="sub_fre", teacher_id=m_fre),
                ],
            )
        )

    # Afternoon assignments (12 sections: Grades 1-4)
    a_eng_assign = [a_eng[i % 3] for i in range(12)]
    a_math_assign = [a_math[i % 3] for i in range(12)]
    a_evs_assign = [a_evs[i % 2] for i in range(12)]
    a_hin_assign = [a_hin[i % 2] for i in range(12)]
    a_comp_assign = [a_comp[i % 2] for i in range(12)]
    a_gk_assign = [a_gk[i % 2] for i in range(12)]

    # Balanced Afternoon split-lab assignments:
    a_sci_lab_assign = (
        [a_eng[0]] * 3
        + [a_eng[1]] * 3
        + [a_eng[2]] * 3
        + [a_math[0], a_math[1], a_math[2]]
    )
    a_comp_lab_assign = (
        [a_math[0]] * 3
        + [a_math[1]] * 3
        + [a_math[2]] * 2
        + [comp_guest_1] * 4
    )

    for t in teachers:
        if t.id in a_eng:
            t.subject_ids = list(dict.fromkeys(t.subject_ids + ["sub_sci_lab"]))
        elif t.id in a_math:
            t.subject_ids = list(dict.fromkeys(t.subject_ids + ["sub_sci_lab", "sub_comp_lab"]))

    # 12 unique, grade-coherent Afternoon Class Teachers
    afternoon_ct_map = {
        "sec_1a": a_eng_assign[0],
        "sec_1b": a_eng_assign[1],
        "sec_1c": a_eng_assign[2],
        "sec_2a": a_math_assign[3],
        "sec_2b": a_math_assign[4],
        "sec_2c": a_math_assign[5],
        "sec_3a": a_evs_assign[6],
        "sec_3b": a_evs_assign[7],
        "sec_3c": a_hin_assign[8],
        "sec_4a": a_hin_assign[9],
        "sec_4b": a_comp_assign[10],
        "sec_4c": a_comp_assign[11],
    }
    for sec in afternoon_sections:
        sec.class_teacher_id = afternoon_ct_map[sec.id]

    for i, sec in enumerate(afternoon_sections):
        add_req(sec.id, "sub_eng", a_eng_assign[i])
        # Pin Grades 2-4 Math to Saturday (3 sections per Math teacher <= 3 consecutive periods!)
        pin_a_math = half_day_saturday and sec.grade in ("2", "3", "4")
        add_req(sec.id, "sub_math", a_math_assign[i], pin_to_saturday=pin_a_math)
        add_req(sec.id, "sub_sci", a_evs_assign[i])
        add_req(sec.id, "sub_hin", a_hin_assign[i])
        add_req(sec.id, "sub_comp", a_comp_assign[i])
        add_req(sec.id, "sub_gk", a_gk_assign[i])

        # Split Row A (6d or 5d): PE + Art (4+4+4 Afternoon -> 2 Mon-Wed + 2 Thu-Sat in P2-P4!)
        if i < 4:
            pe_t = pe_ft_1
            pin_pe = half_day_saturday and (i < 2)
        elif i < 8:
            pe_t = pe_ft_2
            pin_pe = half_day_saturday and (i < 6)
        else:
            pe_t = pe_guest_1
            pin_pe = half_day_saturday and (i >= 10)
        add_req(
            sec.id,
            "sub_pe",
            pe_t,
            days_per_week=pe_days,
            pin_to_saturday=pin_pe,
            res_id="res_playground",
        )

        if i < 4:
            art_t = art_ft_1
        elif i < 8:
            art_t = art_ft_2
        else:
            art_t = art_guest_1
        add_req(sec.id, "sub_art", art_t, days_per_week=art_days, res_id="res_art_room")

        # Split Row B (5d Mon-Fri): EVS Activity Lab (3d) + Computer Lab (2d)
        add_req(sec.id, "sub_sci_lab", a_sci_lab_assign[i], days_per_week=3, res_id="res_sci_lab")
        add_req(sec.id, "sub_comp_lab", a_comp_lab_assign[i], days_per_week=2, res_id="res_comp_lab")

    return TimetableInput(
        school_name="Bharati Vidya Mandir Senior Secondary School",
        academic_year="2026-27",
        board_preset="CBSE",
        grades_offered=afternoon_grades + morning_grades,
        working_days=working_days,  # type: ignore[arg-type]
        shifts=shifts,
        resources=resources,
        sections=sections,
        subjects=subjects,
        teachers=teachers,
        requirements=requirements,
        elective_groups=elective_groups,
        locked_placements=[],
    )
