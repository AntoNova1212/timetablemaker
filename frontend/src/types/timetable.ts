export type DayOfWeek = 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT';
export type BoardPreset = 'CBSE' | 'ICSE' | 'STATE';
export type SlotKind = 'ASSEMBLY' | 'PERIOD' | 'RECESS' | 'LUNCH';
export type ResourceType = 'CLASSROOM' | 'LAB' | 'PLAYGROUND' | 'HALL';
export type SubjectCategory = 'CORE' | 'LANGUAGE' | 'ELECTIVE' | 'LAB' | 'ACTIVITY';
export type Severity = 'HARD' | 'SOFT' | 'INFO';
export type SolveStatus = 'OPTIMAL' | 'FEASIBLE' | 'PARTIAL' | 'INFEASIBLE' | 'UNKNOWN';

export interface TimeWindow {
  startMin: number;
  endMin: number;
}

export interface ShiftSlot {
  index: number;
  periodNumber?: number | null;
  kind: SlotKind;
  label: string;
  startMin: number;
  endMin: number;
}

export interface Shift {
  id: string;
  name: string;
  startMin: number;
  endMin: number;
  weekdayPeriods: number;
  saturdayPeriods: number;
  slots: ShiftSlot[];
}

export interface Resource {
  id: string;
  name: string;
  type: ResourceType;
  capacity: number;
}

export interface Section {
  id: string;
  shiftId: string;
  grade: string;
  name: string;
  streamName?: string | null;
  streamGroupId?: string | null;
  classTeacherId?: string | null;
  classTeacherPeriod: number;
}

export interface Subject {
  id: string;
  name: string;
  shortCode: string;
  color: string;
  category: SubjectCategory;
  defaultBlockSize: number;
  requiredResourceId?: string | null;
}

export interface Teacher {
  id: string;
  name: string;
  shortCode: string;
  subjectIds: string[];
  eligibleGrades: string[];
  allowedShiftIds: string[];
  maxPeriodsPerDay: number;
  maxPeriodsPerWeek: number;
  maxConsecutivePeriods: number;
  isGuest: boolean;
  availability?: Partial<Record<DayOfWeek, TimeWindow[]>> | null;
}

export interface CurriculumRequirement {
  id: string;
  sectionId: string;
  subjectId: string;
  periodsPerDay: number;
  blockSize: number;
  daysPerWeek?: number | null;
  fixedDays?: DayOfWeek[] | null;
  pinToSaturday?: boolean;
  splitGroupId?: string | null;
  streamSyncGroupId?: string | null;
  teacherId?: string | null;
  resourceId?: string | null;
}

export interface ElectiveOption {
  subjectId: string;
  teacherId: string;
  resourceId?: string | null;
}

export interface ElectiveGroup {
  id: string;
  name: string;
  shiftId: string;
  groupKind?: 'ELECTIVE' | 'COMMON_STREAM';
  sectionIds: string[];
  periodsPerDay: number;
  blockSize: number;
  daysPerWeek?: number | null;
  fixedDays?: DayOfWeek[] | null;
  pinToSaturday?: boolean;
  options: ElectiveOption[];
}

export interface MasterPlacement {
  id: string;
  shiftId: string;
  periodNumber: number;
  blockSpan: number;
  days: DayOfWeek[];
  sectionIds: string[];
  subjectIds: string[];
  teacherIds: string[];
  resourceIds: string[];
  requirementId?: string | null;
  electiveGroupId?: string | null;
  streamSyncGroupId?: string | null;
  isLocked?: boolean;
}

export interface TimetableInput {
  schoolName: string;
  academicYear: string;
  boardPreset: BoardPreset;
  gradesOffered?: string[];
  workingDays: DayOfWeek[];
  shifts: Shift[];
  resources: Resource[];
  sections: Section[];
  subjects: Subject[];
  teachers: Teacher[];
  requirements: CurriculumRequirement[];
  electiveGroups: ElectiveGroup[];
  lockedPlacements: MasterPlacement[];
}

export interface ValidationIssue {
  severity: Severity;
  code: string;
  message: string;
  day?: DayOfWeek | null;
  periodNumber?: number | null;
  placementIds: string[];
  entityIds: string[];
}

export interface BottleneckItem {
  code: string;
  severity: Severity;
  message: string;
  entityIds: string[];
}

export interface UnplacedItem {
  demandId: string;
  kind: 'REQUIREMENT' | 'ELECTIVE_GROUP';
  label: string;
  blockSize: number;
  blocksUnplaced: number;
  daysPerWeek: number;
  sectionIds: string[];
  teacherIds: string[];
  resourceIds: string[];
  possibleReasons: string[];
}

export interface FreeSlotInfo {
  shiftId: string;
  sectionId: string;
  sectionName: string;
  periodNumber: number;
  freeDays: DayOfWeek[];
}

export interface SubjectWeeklySummary {
  demandId: string;
  kind: 'REQUIREMENT' | 'ELECTIVE_GROUP';
  sectionIds: string[];
  subjectIds: string[];
  periodNumbers: number[];
  scheduledDays: DayOfWeek[];
  actualPeriodsPerWeek: number;
  saturdaySkipped: boolean;
  pinnedToSaturday: boolean;
}

export interface GradeParityDiscrepancy {
  shiftId: string;
  grade: string;
  subjectId: string;
  subjectName: string;
  sectionCounts: Record<string, number>;
  message: string;
}

export interface SolveMetrics {
  solveTimeMs: number;
  workersUsed: number;
  cpuCount: number;
  totalBlocksRequested: number;
  totalBlocksPlaced: number;
  totalBlocksUnplaced: number;
  placementRatePct: number;
  freeSlotDayCount: number;
  softPenalty: number;
  numVariables: number;
  numConstraints: number;
}

export interface SolveResponse {
  status: SolveStatus;
  rawSolverStatus: string;
  timedOut: boolean;
  diagnosticMessage?: string | null;
  placements: MasterPlacement[];
  freeSlots: FreeSlotInfo[];
  subjectSummaries: SubjectWeeklySummary[];
  gradeParityDiscrepancies: GradeParityDiscrepancy[];
  precheckBottlenecks: BottleneckItem[];
  unplacedItems: UnplacedItem[];
  warnings: ValidationIssue[];
  hardViolations: ValidationIssue[];
  metrics: SolveMetrics;
}

export interface AddTeacherDraftPrefill {
  subjectId?: string;
  grade?: string;
  shiftId?: string;
  returnToClasses?: boolean;
}
