"""Resilient async LLM client.

This is the heart of Phase 1: it replaces the previous blocking
``urllib`` call (which froze the whole event loop) with a non-blocking
``httpx`` client, and adds the three things the old code lacked:

1. **Retries with exponential backoff** (tenacity) - transient network
   blips no longer fail a whole harness run.
2. **A circuit breaker** - after ``circuit_fail_max`` consecutive failures
   we fail fast instead of hammering an unhealthy provider.
3. **A response cache** keyed by (model, temperature, messages) - identical
   prompts are never paid for or waited on twice.

Crucially, the old "sticky mock" poison switch is gone. Mock mode is an
*explicit* setting; when the real provider fails after retries, we raise
:class:`LLMUnavailable` so the caller can surface a real error instead of
silently returning fake data forever.

Usage::

    from hermes.core.config import Settings, LLMSettings
    from hermes.llm.client import AsyncLLMClient

    # Explicit local mock - never contacts a real API.
    client = AsyncLLMClient(Settings(llm=LLMSettings(mock_mode=True)))
    text = await client.chat([{"role": "user", "content": "hi"}])

    # Real provider (uses HttpProvider unless one is injected).
    client = AsyncLLMClient(Settings(llm=LLMSettings(
        api_key="...", base_url="https://.../v1", model="gpt-4o-mini")))
    text = await client.chat(messages)

To wire this into ``server.py``: inject an ``AsyncLLMClient`` into the
services and move ``HermesAgent.run`` onto a background worker (see
artifacts/backend-architecture-spec.md, sections 4.2 / 4.3). The client
itself is fully async and never blocks the event loop.
"""

from __future__ import annotations

import hashlib
import json
import time
from abc import ABC, abstractmethod
from typing import Optional

from tenacity import (
    AsyncRetrying,
    RetryError,
    retry_if_exception_type,
    stop_after_attempt,
    wait_exponential,
)

from .provider import HttpProvider, LLMProvider, MockProvider
from ..core.config import Settings
from ..core.logging import get_logger


class LLMUnavailable(Exception):
    """Raised when the LLM layer cannot serve a request after resilience
    measures are exhausted (retries failed or circuit is open).

    Callers should treat this as a real, surfaced error - never as a signal
    to fall back to fake data.
    """


class CacheBackend(ABC):
    """Pluggable response cache. Swap MemoryCache for Redis/DB in production."""

    @abstractmethod
    async def get(self, key: str) -> Optional[str]:
        ...

    @abstractmethod
    async def set(self, key: str, value: str, ttl: int) -> None:
        ...


class MemoryCache(CacheBackend):
    """Process-local TTL cache. Good enough for tests and single-instance dev."""

    def __init__(self) -> None:
        self._store: dict[str, tuple[str, Optional[float]]] = {}

    async def get(self, key: str) -> Optional[str]:
        item = self._store.get(key)
        if item is None:
            return None
        value, expires_at = item
        if expires_at is not None and expires_at <= time.monotonic():
            self._store.pop(key, None)
            return None
        return value

    async def set(self, key: str, value: str, ttl: int) -> None:
        expires_at = None if ttl <= 0 else time.monotonic() + ttl
        self._store[key] = (value, expires_at)


class CircuitBreaker:
    """Minimal async-safe circuit breaker (no external dependency).

    State is mutated only across ``await`` points, which in a single event
    loop is safe without a lock for this coarsely-grained purpose.
    """

    def __init__(self, fail_max: int, reset_timeout: float) -> None:
        self._fail_max = max(1, fail_max)
        self._reset_timeout = reset_timeout
        self._failures = 0
        self._opened_at = 0.0

    def allow(self) -> bool:
        """Return True if a request may proceed.

        Once open, returns False until ``reset_timeout`` elapses, at which
        point it allows a single trial (half-open) and resets the counter.
        """
        if self._opened_at == 0.0:
            return True
        if time.monotonic() - self._opened_at < self._reset_timeout:
            return False
        # Half-open: permit one probe.
        self._opened_at = 0.0
        self._failures = 0
        return True

    def record_success(self) -> None:
        self._failures = 0
        self._opened_at = 0.0

    def record_failure(self) -> None:
        self._failures += 1
        if self._failures >= self._fail_max:
            self._opened_at = time.monotonic()


class AsyncLLMClient:
    """Async LLM client with retry, circuit breaking, and caching."""

    def __init__(
        self,
        settings: Settings,
        provider: Optional[LLMProvider] = None,
        cache: Optional[CacheBackend] = None,
        logger=None,
    ) -> None:
        self._settings = settings
        self._mock = settings.llm.mock_mode
        if provider is None:
            if self._mock:
                provider = MockProvider()
            else:
                llm = settings.llm
                provider = HttpProvider(
                    base_url=llm.base_url,
                    api_key=llm.api_key,
                    model=llm.model,
                    timeout_seconds=llm.timeout_seconds,
                )
        self._provider = provider
        self._cache = cache or MemoryCache()
        self._breaker = CircuitBreaker(
            settings.llm.circuit_fail_max, settings.llm.circuit_reset_timeout
        )
        self._log = logger or get_logger("hermes.llm")

    @property
    def provider_name(self) -> str:
        return self._provider.name

    def _cache_key(self, messages: list[dict[str, str]], temperature: float) -> str:
        payload = json.dumps(
            {"m": self._settings.llm.model, "t": temperature, "msgs": messages},
            ensure_ascii=False,
            sort_keys=True,
        )
        return "llm:" + hashlib.sha256(payload.encode("utf-8")).hexdigest()

    async def chat(
        self, messages: list[dict[str, str]], temperature: float = 0.35
    ) -> str:
        # Explicit mock mode bypasses cache/retry/breaker entirely.
        if self._mock:
            return await self._provider.complete(messages, temperature)

        key = self._cache_key(messages, temperature)
        cached = await self._cache.get(key)
        if cached is not None:
            self._log.info("llm cache hit", extra={"context": {"key": key}})
            return cached

        if not self._breaker.allow():
            self._log.error("llm circuit open", extra={"context": {"key": key}})
            raise LLMUnavailable("LLM circuit breaker is open")

        try:
            async for attempt in AsyncRetrying(
                stop=stop_after_attempt(self._settings.llm.max_retries),
                wait=wait_exponential(
                    multiplier=self._settings.llm.retry_base_delay,
                    max=self._settings.llm.retry_max_delay,
                ),
                retry=retry_if_exception_type(Exception),
                reraise=False,
            ):
                with attempt:
                    content = await self._provider.complete(messages, temperature)
        except RetryError as exc:
            self._breaker.record_failure()
            last = exc.last_attempt.exception() if exc.last_attempt else None
            self._log.error(
                "llm retries exhausted", extra={"context": {"err": str(last)}}
            )
            raise LLMUnavailable(
                "LLM provider unavailable after retries"
            ) from last

        self._breaker.record_success()
        await self._cache.set(key, content, self._settings.llm.cache_ttl_seconds)
        return content

    async def aclose(self) -> None:
        await self._provider.aclose()
