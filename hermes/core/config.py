"""Application settings loaded from environment variables.

Zero third-party dependencies - uses only the standard library so the
scaffolding can be imported and unit-tested without installing extras.

Mirrors the configuration surface described in
artifacts/backend-architecture-spec.md, section 7 (security & config).
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Mapping, Optional


@dataclass(frozen=True)
class LLMSettings:
    """All knobs for the LLM resilience layer."""

    api_key: str = ""
    base_url: str = "https://api.openai.com/v1"
    model: str = "gpt-4o-mini"

    # Mock mode MUST be explicit. It is never enabled as a silent fallback
    # after a failure (this removes the previous "sticky mock" poison switch).
    mock_mode: bool = False

    timeout_seconds: float = 60.0
    max_retries: int = 3
    retry_base_delay: float = 1.0
    retry_max_delay: float = 8.0

    circuit_fail_max: int = 5
    circuit_reset_timeout: float = 60.0

    cache_ttl_seconds: int = 3600


@dataclass(frozen=True)
class Settings:
    """Top-level settings aggregation."""

    llm: LLMSettings = field(default_factory=LLMSettings)
    log_level: str = "INFO"
    # Database is wired in a later phase; placeholder kept for the roadmap.
    database_url: str = ""

    @classmethod
    def from_env(cls, environ: Optional[Mapping[str, str]] = None) -> "Settings":
        env = dict(os.environ if environ is None else environ)
        get = lambda key, default="": env.get(key, default)

        def as_bool(value: str) -> bool:
            return value.strip().lower() in {"1", "true", "yes", "on"}

        def as_float(value: str, default: float) -> float:
            try:
                return float(value)
            except (TypeError, ValueError):
                return default

        def as_int(value: str, default: int) -> int:
            try:
                return int(value)
            except (TypeError, ValueError):
                return default

        llm = LLMSettings(
            api_key=get("HERMES_API_KEY", ""),
            base_url=get("HERMES_LLM_BASE_URL", "https://api.openai.com/v1"),
            model=get("HERMES_LLM_MODEL", "gpt-4o-mini"),
            mock_mode=as_bool(get("HERMES_MOCK_MODE", "0")),
            timeout_seconds=as_float(get("HERMES_LLM_TIMEOUT", "60"), 60.0),
            max_retries=as_int(get("HERMES_LLM_MAX_RETRIES", "3"), 3),
            retry_base_delay=as_float(get("HERMES_LLM_RETRY_BASE", "1"), 1.0),
            retry_max_delay=as_float(get("HERMES_LLM_RETRY_MAX", "8"), 8.0),
            circuit_fail_max=as_int(get("HERMES_LLM_CIRCUIT_FAIL_MAX", "5"), 5),
            circuit_reset_timeout=as_float(get("HERMES_LLM_CIRCUIT_RESET", "60"), 60.0),
            cache_ttl_seconds=as_int(get("HERMES_LLM_CACHE_TTL", "3600"), 3600),
        )
        return cls(
            llm=llm,
            log_level=get("HERMES_LOG_LEVEL", "INFO").upper() or "INFO",
            database_url=get("HERMES_DATABASE_URL", ""),
        )


# Process-wide singleton. Tests should construct Settings explicitly instead.
settings = Settings.from_env()
