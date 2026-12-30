"""Backend solver and API configuration loaded from environment variables."""

from __future__ import annotations

import os
from dataclasses import dataclass


def _parse_int(name: str, default: int, minimum: int = 1) -> int:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return max(minimum, int(raw))
    except ValueError:
        return default


def _parse_float(name: str, default: float, minimum: float = 0.5) -> float:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return max(minimum, float(raw))
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    allowed_origins: list[str]
    solver_max_workers: int
    solver_timeout_sec: float
    solver_rate_limit_per_min: int
    solver_max_concurrent: int
    cpu_count: int


def get_settings() -> Settings:
    cpu_count = os.cpu_count() or 2
    default_workers = min(4, cpu_count)
    origins_raw = os.getenv(
        "ALLOWED_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173",
    )
    origins = [o.strip() for o in origins_raw.split(",") if o.strip()]

    return Settings(
        allowed_origins=origins,
        solver_max_workers=_parse_int("SOLVER_MAX_WORKERS", default_workers, minimum=1),
        solver_timeout_sec=_parse_float("SOLVER_TIMEOUT_SEC", 20.0, minimum=1.0),
        solver_rate_limit_per_min=_parse_int("SOLVER_RATE_LIMIT_PER_MIN", 20, minimum=1),
        solver_max_concurrent=_parse_int("SOLVER_MAX_CONCURRENT", 2, minimum=1),
        cpu_count=cpu_count,
    )
