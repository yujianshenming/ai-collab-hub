"""LLM provider abstractions.

A provider turns a list of chat messages into a completion string. The mock
provider is opt-in only - it is never selected silently after a failure.
This eliminates the previous "sticky mock" poison switch where a single
timeout permanently downgraded every subsequent request to fake data.
"""

from __future__ import annotations

from abc import ABC, abstractmethod


class LLMProvider(ABC):
    """Async chat-completion backend contract."""

    @abstractmethod
    async def complete(self, messages: list[dict[str, str]], temperature: float) -> str:
        """Return the assistant message content for the given conversation."""

    @abstractmethod
    async def aclose(self) -> None:
        """Release any underlying connections."""

    @property
    @abstractmethod
    def name(self) -> str:
        """Human-readable provider identifier (for logs/metrics)."""


class MockProvider(LLMProvider):
    """Deterministic provider used for local development and tests.

    It is only ever used when ``mock_mode`` is explicitly enabled.
    """

    def __init__(self, value: str = "[mock] response") -> None:
        self._value = value
        self.calls = 0

    @property
    def name(self) -> str:
        return "mock"

    async def complete(self, messages: list[dict[str, str]], temperature: float) -> str:
        self.calls += 1
        return self._value

    async def aclose(self) -> None:
        return None


class HttpProvider(LLMProvider):
    """OpenAI-compatible chat completions over async httpx."""

    def __init__(
        self,
        base_url: str,
        api_key: str,
        model: str,
        timeout_seconds: float = 60.0,
    ) -> None:
        import httpx

        self._model = model
        self._client = httpx.AsyncClient(timeout=httpx.Timeout(timeout_seconds))
        self._url = base_url.rstrip("/") + "/chat/completions"
        self._headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }

    @property
    def name(self) -> str:
        return "openai-compatible"

    async def complete(self, messages: list[dict[str, str]], temperature: float) -> str:
        resp = await self._client.post(
            self._url,
            json={"model": self._model, "messages": messages, "temperature": temperature},
            headers=self._headers,
        )
        resp.raise_for_status()
        data = resp.json()
        return data["choices"][0]["message"]["content"]

    async def aclose(self) -> None:
        await self._client.aclose()
