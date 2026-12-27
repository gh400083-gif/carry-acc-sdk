"""HMAC-SHA256 webhook signature helpers matching Carry Acc server/customerWebhookPg.ts."""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import time
from typing import Any, Dict, Mapping, Optional, Tuple, Union

WEBHOOK_EVENT_HEADER = "X-Carry-Event"
WEBHOOK_TIMESTAMP_HEADER = "X-Carry-Timestamp"
WEBHOOK_SIGNATURE_HEADER = "X-Carry-Signature"

SUPPORTED_WEBHOOK_EVENTS: Tuple[str, ...] = (
    "smm.order.completed",
    "smm.order.refunded",
    "proxy.order.delivered",
    "proxy.order.expiring",
    "webhook.test",
)

_SIGNATURE_RE = re.compile(r"^sha256=([0-9a-fA-F]{64})$")
_UNIX_SECONDS_RE = re.compile(r"^\d+$")


class CarryAccWebhookError(Exception):
    """Raised when webhook signature verification or JSON payload decoding fails."""

    def __init__(self, message: str, code: str = "invalid_webhook_signature") -> None:
        super().__init__(message)
        self.message = message
        self.code = code


def _raw_body_to_bytes(raw_body: Union[str, bytes, bytearray, memoryview]) -> bytes:
    if isinstance(raw_body, str):
        return raw_body.encode("utf-8")
    if isinstance(raw_body, (bytes, bytearray, memoryview)):
        return bytes(raw_body)
    raise TypeError("raw_body must be str or bytes-like.")


def _lookup_header(headers: Optional[Mapping[str, Any]], name: str) -> Optional[str]:
    if not headers:
        return None
    target = name.lower()
    for key, value in headers.items():
        if str(key).lower() == target and value is not None:
            return str(value)
    return None


def sign_webhook_payload(
    secret: str,
    timestamp: Union[str, int],
    raw_body: Union[str, bytes, bytearray, memoryview],
) -> str:
    """Compute the exact `X-Carry-Signature` header value (`sha256=<hex>`).

    Matches server/customerWebhookPg.ts:
    `HMAC-SHA256(secret, f"{timestamp}.{raw_body}")` formatted as `sha256=<64-char-hex>`.
    """
    if not isinstance(secret, str) or not secret:
        raise ValueError("secret must be a non-empty string.")
    ts = str(timestamp).strip()
    if not _UNIX_SECONDS_RE.fullmatch(ts):
        raise ValueError("timestamp must be a Unix timestamp in seconds.")

    body_bytes = _raw_body_to_bytes(raw_body)
    signed_input = f"{ts}.".encode("utf-8") + body_bytes
    digest_hex = hmac.new(secret.encode("utf-8"), signed_input, hashlib.sha256).hexdigest()
    return f"sha256={digest_hex}"


def verify_webhook_signature(
    raw_body: Union[str, bytes, bytearray, memoryview],
    secret: str,
    signature: Optional[str] = None,
    timestamp: Optional[Union[str, int]] = None,
    *,
    headers: Optional[Mapping[str, Any]] = None,
    tolerance_seconds: Optional[int] = 300,
    now: Optional[float] = None,
) -> bool:
    """Verify an incoming Carry Acc webhook using constant-time HMAC-SHA256 comparison.

    Either pass `signature` and `timestamp` directly or pass the HTTP request `headers`
    mapping containing `X-Carry-Signature` and `X-Carry-Timestamp` (case-insensitive).
    """
    try:
        if raw_body is None or not isinstance(secret, str) or not secret:
            return False

        raw_sig = signature if signature is not None else _lookup_header(headers, WEBHOOK_SIGNATURE_HEADER)
        raw_ts = (
            str(timestamp)
            if timestamp is not None
            else _lookup_header(headers, WEBHOOK_TIMESTAMP_HEADER)
        )
        if not raw_sig or not raw_ts:
            return False

        ts = raw_ts.strip()
        if not _UNIX_SECONDS_RE.fullmatch(ts):
            return False

        if tolerance_seconds is not None and tolerance_seconds > 0:
            now_seconds = time.time() if now is None else float(now)
            if abs(now_seconds - int(ts)) > tolerance_seconds:
                return False

        match = _SIGNATURE_RE.fullmatch(raw_sig.strip())
        if not match:
            return False

        body_bytes = _raw_body_to_bytes(raw_body)
        signed_input = f"{ts}.".encode("utf-8") + body_bytes
        expected_digest = hmac.new(secret.encode("utf-8"), signed_input, hashlib.sha256).digest()
        provided_digest = bytes.fromhex(match.group(1))
        return hmac.compare_digest(expected_digest, provided_digest)
    except Exception:
        return False


def verify_and_parse_webhook(
    raw_body: Union[str, bytes, bytearray, memoryview],
    secret: str,
    signature: Optional[str] = None,
    timestamp: Optional[Union[str, int]] = None,
    *,
    headers: Optional[Mapping[str, Any]] = None,
    tolerance_seconds: Optional[int] = 300,
    now: Optional[float] = None,
) -> Dict[str, Any]:
    """Verify the Carry Acc webhook signature and parse its JSON envelope `{event, timestamp, data}`."""
    if not verify_webhook_signature(
        raw_body,
        secret,
        signature,
        timestamp,
        headers=headers,
        tolerance_seconds=tolerance_seconds,
        now=now,
    ):
        raise CarryAccWebhookError(
            "Invalid Carry Acc webhook signature or expired timestamp.",
            code="invalid_webhook_signature",
        )

    body_bytes = _raw_body_to_bytes(raw_body)
    try:
        parsed = json.loads(body_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise CarryAccWebhookError("Webhook body is not valid UTF-8 JSON.", code="invalid_webhook_payload") from exc

    if not isinstance(parsed, dict):
        raise CarryAccWebhookError("Webhook payload must be a JSON object.", code="invalid_webhook_payload")

    header_event = _lookup_header(headers, WEBHOOK_EVENT_HEADER)
    if header_event and parsed.get("event") and str(parsed["event"]) != header_event.strip():
        raise CarryAccWebhookError("X-Carry-Event header does not match payload event.", code="webhook_event_mismatch")

    return parsed
