# Shared Validation Contract

`validation-test-cases.json` defines the canonical hard and soft constraint test
cases executed identically by both:

- **Python backend validator:** `backend/tests/test_shared_validator.py` -> `backend/app/validator.py`
- **TypeScript frontend validator:** `frontend/scripts/run-shared-validator-tests.mjs` -> `frontend/src/engine/validator.ts`

## Validation Codes

### Hard Violations (Blocked on Drag-and-Drop / Prevented by CP-SAT)
- `PERIODS_NOT_DIVISIBLE_BY_BLOCK_SIZE`
- `SECTION_CLASH`
- `TEACHER_CLASH` (same shift and cross-shift overlapping time windows)
- `RESOURCE_CAPACITY_EXCEEDED` (same shift and cross-shift overlapping time windows)
- `BREAK_SPLIT_VIOLATION` (consecutive block crosses recess/lunch/assembly)
- `TEACHER_DAILY_LIMIT_EXCEEDED` (includes regular lessons + parallel elective groups)
- `TEACHER_WEEKLY_LIMIT_EXCEEDED` (includes regular lessons + parallel elective groups)
- `TEACHER_SHIFT_NOT_ALLOWED`
- `TEACHER_UNAVAILABLE` (guest/regular teacher outside allowed time windows)
- `INVALID_SLOT` (inactive day, off-Saturday in Week A/B, or out-of-bounds period)

### Soft Warnings (Allowed with Visible Warning on Manual Override / Minimized by CP-SAT)
- `TEACHER_MAX_CONSECUTIVE_EXCEEDED`
- `SAME_SUBJECT_CONSECUTIVE`
- `SAME_SUBJECT_MULTIPLE_PER_DAY`
