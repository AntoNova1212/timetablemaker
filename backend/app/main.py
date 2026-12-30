"""FastAPI application for Slotify Daily-Master Timetable Solver."""

from __future__ import annotations

import asyncio
from importlib.metadata import version

import anyio
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import ValidationError

from app.auto_assign import auto_assign_teachers
from app.config import get_settings
from app.precheck import run_precheck
from app.rate_limit import SlidingWindowRateLimiter
from app.sample_data import build_30x45_school
from app.schemas import (
    AutoAssignRequest,
    AutoAssignResponse,
    BottleneckItem,
    SolveRequest,
    SolveResponse,
    TimetableInput,
    ValidateRequest,
    ValidateResponse,
)
from app.solver import solve_timetable
from app.validator import compute_free_slots, validate_schedule


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="Slotify Timetable Solver API",
        version="2.0.0",
        description="Google OR-Tools CP-SAT Daily-Master timetable generator for Indian schools.",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    rate_limiter = SlidingWindowRateLimiter(
        max_requests=settings.solver_rate_limit_per_min,
        window_seconds=60.0,
    )
    solve_semaphore = asyncio.Semaphore(settings.solver_max_concurrent)

    app.state.settings = settings
    app.state.rate_limiter = rate_limiter
    app.state.solve_semaphore = solve_semaphore

    @app.get("/api/v1/health")
    async def health() -> dict:
        cfg = get_settings()
        return {
            "status": "ok",
            "model": "daily-master",
            "ortoolsVersion": version("ortools"),
            "solverMaxWorkers": cfg.solver_max_workers,
            "solverTimeoutSec": cfg.solver_timeout_sec,
            "rateLimitPerMin": cfg.solver_rate_limit_per_min,
            "maxConcurrentSolves": cfg.solver_max_concurrent,
            "cpuCount": cfg.cpu_count,
        }

    @app.get("/api/v1/sample/30x45")
    async def sample_30x45(halfDaySaturday: bool = True) -> dict:
        school = build_30x45_school(half_day_saturday=halfDaySaturday)
        return school.model_dump(by_alias=True)

    @app.post("/api/v1/validate", response_model=ValidateResponse)
    async def validate_endpoint(payload: ValidateRequest) -> ValidateResponse:
        hard, soft = validate_schedule(payload.input, payload.placements)
        free_slots = compute_free_slots(payload.input, payload.placements)
        bottlenecks: list[BottleneckItem] = []
        try:
            parsed = TimetableInput.model_validate(payload.input)
            bottlenecks = run_precheck(parsed)
        except ValidationError as exc:
            for err in exc.errors():
                bottlenecks.append(
                    BottleneckItem(
                        code="SCHEMA_VALIDATION_ERROR",
                        severity="HARD",
                        message=str(err.get("msg", "Invalid timetable input")),
                    )
                )
        return ValidateResponse(
            valid=len(hard) == 0,
            hard_violations=hard,
            soft_warnings=soft,
            precheck_bottlenecks=bottlenecks,
            free_slots=free_slots,
        )

    @app.post("/api/v1/auto-assign-teachers", response_model=AutoAssignResponse)
    async def auto_assign_endpoint(payload: AutoAssignRequest) -> AutoAssignResponse:
        return auto_assign_teachers(payload.input)

    @app.post("/api/v1/solve", response_model=SolveResponse)
    async def solve_endpoint(request: Request, payload: SolveRequest) -> SolveResponse:
        client_ip = (
            request.headers.get("x-forwarded-for", "").split(",")[0].strip()
            or (request.client.host if request.client else "unknown")
        )
        allowed, retry_after = app.state.rate_limiter.check(client_ip)
        if not allowed:
            raise HTTPException(
                status_code=429,
                detail=f"Rate limit exceeded. Retry after {retry_after} seconds.",
                headers={"Retry-After": str(retry_after)},
            )

        cfg = get_settings()
        try:
            await asyncio.wait_for(app.state.solve_semaphore.acquire(), timeout=2.0)
        except asyncio.TimeoutError as exc:
            raise HTTPException(
                status_code=429,
                detail="Solver busy with concurrent requests. Please retry shortly.",
                headers={"Retry-After": "3"},
            ) from exc

        try:
            return await anyio.to_thread.run_sync(
                solve_timetable,
                payload.input,
                payload.options,
                cfg,
            )
        finally:
            app.state.solve_semaphore.release()

    return app


app = create_app()
