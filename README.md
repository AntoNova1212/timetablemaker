# Slotify — School Timetable Generator (Phase 1 MVP)

A web-based **Daily-Master School Timetable Generator** designed for Indian schools (**CBSE, ICSE, and State Boards**).

## Key Capabilities

- **Frictionless Entry (No Account Required):** Build, edit, and export timetables immediately. Drafts auto-save locally in IndexedDB (`SlotifyDB`, with automatic compatibility migration from legacy `ShalaGridDB` drafts). Optional **"Sign in to Save"** syncs drafts to Supabase PostgreSQL.
- **Daily-Master Grid Model:** One Master Grid per shift (classes/sections as columns; Assembly, Periods, and Lunch as rows) used across every working day.
- **Half-Day Saturday Support:** Uses the first `N` periods (`saturdayPeriods`) of the same grid, pins chosen subjects to Saturday (`pinToSaturday`), shows actual periods/week per subject, and enforces **same-grade equal weekly periods** (reporting any subject that must differ if constraints make parity impossible).
- **Double-Period Labs & Contiguous Split Days:** Supports consecutive double-period labs (`blockSize = 2`, never crossing lunch) and flexible split-day subjects where users enter only `daysPerWeek` and the solver picks contiguous day ranges (`Mon–Wed / Thu–Sat`, `Mon–Tue / Wed–Fri`), falling back to scattered days only when teacher availability requires it.
- **Teacher-First Setup Wizard:** `1. School & Shifts` → `2. Teachers` (filter/group by subject & grade, Guest Teacher time windows, cross-shift support) → `3. Classes & Sections` (eligible-only teacher dropdowns, Auto-Assign, Class Teacher Period 1, free-period pre-check) → `4. Generate & Export`.
- **Interactive Master Grid Editor:** Drag-and-drop vertical period swapping within a class column; dragging a parallel elective moves all its participating sections together and blocks if any section clashes. Lock chosen cells and regenerate the rest.
- **Print-Ready Light Exports:** One-click Landscape A4 **PDF** (horizontally paginating wide shifts while repeating the Period/Time column on every page, Soft Color or B&W), **Excel (.xlsx)** with `printTitlesColumn = A:B` and frozen headers, and **CSV** — both Master Grid and Teacher-Wise views.

## Tech Stack

- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS (Inter typography + Light/System/Dark mode), Dexie (IndexedDB), `@dnd-kit/core`, `pdfmake`, `ExcelJS`, `@supabase/supabase-js`
- **Backend:** Python 3.12, FastAPI, Pydantic v2, Google OR-Tools CP-SAT
- **Shared Validation Parity:** `shared/validation-test-cases.json` verified identically by both Python (`backend/app/validator.py`) and TypeScript (`frontend/src/engine/validator.ts`).

## Running Locally

### 1. Backend (FastAPI + OR-Tools CP-SAT)

```powershell
cd backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000
```

Environment variables (optional):
- `SOLVER_MAX_WORKERS` (default `2`)
- `SOLVER_TIMEOUT_SEC` (default `25`)
- `SOLVER_RATE_LIMIT_PER_MIN` (default `20`)
- `SOLVER_MAX_CONCURRENT` (default `2`)

### 2. Frontend (Vite + React)

```powershell
cd frontend
npm run dev
```

### 3. Tests & OS-Affinity Benchmarks

```powershell
# Shared TypeScript validator parity (12/12)
node frontend/scripts/run-shared-validator-tests.mjs

# Backend validator, solver, and API tests (22/22)
cd backend
.\.venv\Scripts\pytest.exe -v

# OS-affinity benchmarks + sample CSV exports
.\.venv\Scripts\python.exe benchmark.py
```

### 4. Optional Supabase Cloud Save

1. Run `supabase/migrations/001_init_timetables.sql` in your Supabase SQL editor.
2. Create `frontend/.env` with `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
