"""Canonical Pydantic v2 schemas for the Daily-Master Timetable Model (Slotify).

Every working day follows one Master Grid per shift (sections as columns,
periods as rows). Subjects that do not run all week (Art, PE, Labs, Guest
Teachers) share a period via disjoint day subsets—either chosen automatically
by the solver (`daysPerWeek`) or fixed by the user (`fixedDays`).
Half-day Saturdays run the first `saturdayPeriods` rows of the same grid.
"""

from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel

DayOfWeek = Literal["MON", "TUE", "WED", "THU", "FRI", "SAT"]
BoardPreset = Literal["CBSE", "ICSE", "STATE"]
SlotKind = Literal["ASSEMBLY", "PERIOD", "RECESS", "LUNCH"]
ResourceType = Literal["CLASSROOM", "LAB", "PLAYGROUND", "HALL"]
SubjectCategory = Literal["CORE", "LANGUAGE", "ELECTIVE", "LAB", "ACTIVITY"]
Severity = Literal["HARD", "SOFT", "INFO"]
SolveStatus = Literal["OPTIMAL", "FEASIBLE", "PARTIAL", "INFEASIBLE", "UNKNOWN"]

ALL_DAYS: tuple[DayOfWeek, ...] = ("MON", "TUE", "WED", "THU", "FRI", "SAT")


class CamelModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        extra="ignore",
    )


class TimeWindow(CamelModel):
    start_min: int = Field(ge=0, le=1440)
    end_min: int = Field(ge=1, le=1440)

    @model_validator(mode="after")
    def _check_order(self) -> "TimeWindow":
        if self.end_min <= self.start_min:
            raise ValueError(
                f"TimeWindow endMin ({self.end_min}) must exceed startMin ({self.start_min})"
            )
        return self


class ShiftSlot(CamelModel):
    index: int = Field(ge=0)
    period_number: Optional[int] = Field(default=None, ge=1)
    kind: SlotKind
    label: str
    start_min: int = Field(ge=0, le=1440)
    end_min: int = Field(ge=1, le=1440)

    @model_validator(mode="after")
    def _check_slot(self) -> "ShiftSlot":
        if self.end_min <= self.start_min:
            raise ValueError(f"Slot '{self.label}' endMin must exceed startMin")
        if self.kind == "PERIOD" and self.period_number is None:
            self.period_number = self.index if self.index >= 1 else 1
        return self


class Shift(CamelModel):
    id: str
    name: str
    start_min: int = Field(ge=0, le=1440)
    end_min: int = Field(ge=1, le=1440)
    weekday_periods: int = Field(default=8, ge=1, le=14)
    saturday_periods: int = Field(default=0, ge=0, le=14)
    slots: list[ShiftSlot]

    @model_validator(mode="after")
    def _check_sat_bounds(self) -> "Shift":
        if self.saturday_periods > self.weekday_periods:
            raise ValueError(
                f"Shift '{self.name}': saturdayPeriods ({self.saturday_periods}) "
                f"cannot exceed weekdayPeriods ({self.weekday_periods})"
            )
        return self


class Resource(CamelModel):
    id: str
    name: str
    type: ResourceType = "LAB"
    capacity: int = Field(default=1, ge=1)


class Section(CamelModel):
    id: str
    shift_id: str
    grade: str
    name: str
    stream_name: Optional[str] = None
    stream_group_id: Optional[str] = None
    class_teacher_id: Optional[str] = None
    class_teacher_period: int = Field(default=1, ge=1)


class Subject(CamelModel):
    id: str
    name: str
    short_code: str
    color: str = "#dbeafe"
    category: SubjectCategory = "CORE"
    default_block_size: int = Field(default=1, ge=1, le=3)
    required_resource_id: Optional[str] = None


class Teacher(CamelModel):
    id: str
    name: str
    short_code: str
    subject_ids: list[str] = Field(default_factory=list)
    eligible_grades: list[str] = Field(default_factory=list)
    allowed_shift_ids: list[str] = Field(default_factory=list)
    max_periods_per_day: int = Field(default=6, ge=1, le=16)
    max_periods_per_week: int = Field(default=34, ge=1, le=90)
    max_consecutive_periods: int = Field(default=3, ge=1, le=10)
    is_guest: bool = False
    availability: Optional[dict[DayOfWeek, list[TimeWindow]]] = None


class CurriculumRequirement(CamelModel):
    id: str
    section_id: str
    subject_id: str
    periods_per_day: int = Field(default=1, ge=1, le=6)
    block_size: int = Field(default=1, ge=1, le=3)
    days_per_week: Optional[int] = Field(
        default=None,
        ge=1,
        le=6,
        description="Number of working days/week this subject runs. Omit/null for full week.",
    )
    fixed_days: Optional[list[DayOfWeek]] = Field(
        default=None,
        description="Optional fixed days (e.g. ['MON','WED','FRI']); when null, solver picks days.",
    )
    pin_to_saturday: bool = Field(
        default=False,
        description="If true on half-day Saturday, forces placement inside P1..saturdayPeriods and includes SAT.",
    )
    split_group_id: Optional[str] = None
    stream_sync_group_id: Optional[str] = None
    teacher_id: Optional[str] = None
    resource_id: Optional[str] = None

    @model_validator(mode="after")
    def _check_rules(self) -> "CurriculumRequirement":
        if self.periods_per_day % self.block_size != 0:
            raise ValueError(
                f"Requirement '{self.id}': periodsPerDay ({self.periods_per_day}) "
                f"must be divisible by blockSize ({self.block_size})"
            )
        if self.fixed_days is not None:
            dedup = list(dict.fromkeys(self.fixed_days))
            if len(dedup) == 0:
                raise ValueError(f"Requirement '{self.id}': fixedDays cannot be empty when specified")
            self.fixed_days = dedup
            if self.days_per_week is not None and self.days_per_week != len(dedup):
                raise ValueError(
                    f"Requirement '{self.id}': daysPerWeek ({self.days_per_week}) must match fixedDays length ({len(dedup)})"
                )
        return self


class ElectiveOption(CamelModel):
    subject_id: str
    teacher_id: str
    resource_id: Optional[str] = None


class ElectiveGroup(CamelModel):
    id: str
    name: str
    shift_id: str
    group_kind: Literal["ELECTIVE", "COMMON_STREAM"] = "ELECTIVE"
    section_ids: list[str] = Field(min_length=1)
    periods_per_day: int = Field(default=1, ge=1, le=6)
    block_size: int = Field(default=1, ge=1, le=3)
    days_per_week: Optional[int] = Field(default=None, ge=1, le=6)
    fixed_days: Optional[list[DayOfWeek]] = None
    pin_to_saturday: bool = False
    options: list[ElectiveOption] = Field(min_length=1)

    @model_validator(mode="after")
    def _check_rules(self) -> "ElectiveGroup":
        if self.periods_per_day % self.block_size != 0:
            raise ValueError(
                f"ElectiveGroup '{self.id}': periodsPerDay ({self.periods_per_day}) "
                f"must be divisible by blockSize ({self.block_size})"
            )
        if self.fixed_days is not None:
            dedup = list(dict.fromkeys(self.fixed_days))
            if len(dedup) == 0:
                raise ValueError(f"ElectiveGroup '{self.id}': fixedDays cannot be empty")
            self.fixed_days = dedup
            if self.days_per_week is not None and self.days_per_week != len(dedup):
                raise ValueError(
                    f"ElectiveGroup '{self.id}': daysPerWeek ({self.days_per_week}) must match fixedDays length ({len(dedup)})"
                )
        return self


class MasterPlacement(CamelModel):
    """One placed slice on the shift's daily master grid."""

    id: str
    shift_id: str
    period_number: int = Field(ge=1)
    block_span: int = Field(default=1, ge=1, le=3)
    days: list[DayOfWeek] = Field(min_length=1)
    section_ids: list[str]
    subject_ids: list[str]
    teacher_ids: list[str]
    resource_ids: list[str] = Field(default_factory=list)
    requirement_id: Optional[str] = None
    elective_group_id: Optional[str] = None
    stream_sync_group_id: Optional[str] = None
    is_locked: bool = False


class TimetableInput(CamelModel):
    school_name: str = "Demo Public School"
    academic_year: str = "2026-27"
    board_preset: BoardPreset = "CBSE"
    grades_offered: Optional[list[str]] = None
    working_days: list[DayOfWeek] = Field(
        default_factory=lambda: ["MON", "TUE", "WED", "THU", "FRI", "SAT"]
    )
    shifts: list[Shift]
    resources: list[Resource] = Field(default_factory=list)
    sections: list[Section]
    subjects: list[Subject]
    teachers: list[Teacher]
    requirements: list[CurriculumRequirement]
    elective_groups: list[ElectiveGroup] = Field(default_factory=list)
    locked_placements: list[MasterPlacement] = Field(default_factory=list)


class SolveOptions(CamelModel):
    timeout_sec: Optional[float] = Field(default=None, ge=1.0, le=28.0)
    random_seed: Optional[int] = None


class SolveRequest(CamelModel):
    input: TimetableInput
    options: SolveOptions = Field(default_factory=SolveOptions)


class ValidationIssue(CamelModel):
    severity: Severity
    code: str
    message: str
    day: Optional[DayOfWeek] = None
    period_number: Optional[int] = None
    placement_ids: list[str] = Field(default_factory=list)
    entity_ids: list[str] = Field(default_factory=list)


class BottleneckItem(CamelModel):
    code: str
    severity: Severity = "HARD"
    message: str
    entity_ids: list[str] = Field(default_factory=list)


class UnplacedItem(CamelModel):
    demand_id: str
    kind: Literal["REQUIREMENT", "ELECTIVE_GROUP"]
    label: str
    block_size: int
    blocks_unplaced: int
    days_per_week: int
    section_ids: list[str]
    teacher_ids: list[str]
    resource_ids: list[str] = Field(default_factory=list)
    possible_reasons: list[str] = Field(default_factory=list)


class FreeSlotInfo(CamelModel):
    shift_id: str
    section_id: str
    section_name: str
    period_number: int
    free_days: list[DayOfWeek]


class SubjectWeeklySummary(CamelModel):
    demand_id: str
    kind: Literal["REQUIREMENT", "ELECTIVE_GROUP"]
    section_ids: list[str]
    subject_ids: list[str]
    period_numbers: list[int]
    scheduled_days: list[DayOfWeek]
    actual_periods_per_week: int
    saturday_skipped: bool = False
    pinned_to_saturday: bool = False


class GradeParityDiscrepancy(CamelModel):
    shift_id: str
    grade: str
    subject_id: str
    subject_name: str
    section_counts: dict[str, int]
    message: str


class SolveMetrics(CamelModel):
    solve_time_ms: int
    workers_used: int
    cpu_count: int
    total_blocks_requested: int
    total_blocks_placed: int
    total_blocks_unplaced: int
    placement_rate_pct: float
    free_slot_day_count: int
    soft_penalty: int
    num_variables: int
    num_constraints: int


class SolveResponse(CamelModel):
    status: SolveStatus
    raw_solver_status: str
    timed_out: bool = False
    diagnostic_message: Optional[str] = None
    placements: list[MasterPlacement]
    free_slots: list[FreeSlotInfo]
    subject_summaries: list[SubjectWeeklySummary]
    grade_parity_discrepancies: list[GradeParityDiscrepancy] = Field(default_factory=list)
    precheck_bottlenecks: list[BottleneckItem]
    unplaced_items: list[UnplacedItem]
    warnings: list[ValidationIssue]
    hard_violations: list[ValidationIssue]
    metrics: SolveMetrics


class ValidateRequest(CamelModel):
    input: dict
    placements: list[dict] = Field(default_factory=list)


class ValidateResponse(CamelModel):
    valid: bool
    hard_violations: list[ValidationIssue]
    soft_warnings: list[ValidationIssue]
    precheck_bottlenecks: list[BottleneckItem]
    free_slots: list[FreeSlotInfo]


class AutoAssignRequest(CamelModel):
    input: TimetableInput


class AutoAssignResponse(CamelModel):
    requirements: list[CurriculumRequirement]
    assigned_count: int
    unassigned_requirement_ids: list[str]
    notes: list[str]
