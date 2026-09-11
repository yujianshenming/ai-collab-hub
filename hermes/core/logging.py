"""Structured JSON logging built on the standard library.

Emits one JSON object per line so logs can be shipped to any aggregator.
No third-party dependency. Structured context can be attached via the
``context`` keyword when calling the logger::

    log.info("llm call done", extra={"context": {"run_id": run.id}})
"""

from __future__ import annotations

import json
import logging
import sys
import time
from typing import Optional


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict = {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(record.created)),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        exc = record.exc_info
        if exc:
            payload["exc"] = self.formatException(exc)
        context = getattr(record, "context", None)
        if isinstance(context, dict):
            payload.update(context)
        return json.dumps(payload, ensure_ascii=False)


def get_logger(name: str, level: Optional[str] = None) -> logging.Logger:
    """Return a configured logger, idempotent for repeated calls."""
    logger = logging.getLogger(name)
    if logger.handlers:
        return logger
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    logger.addHandler(handler)
    logger.setLevel((level or "INFO").upper())
    logger.propagate = False
    return logger
