"""Zero-dependency Python SDK for the Carry Acc Open API v1.1.0."""

from .client import (
    DEFAULT_BASE_URL,
    DEFAULT_TIMEOUT_SECONDS,
    SDK_VERSION,
    CarryAccApiError,
    CarryAccClient,
    generate_idempotency_key,
)
from .webhook import (
    SUPPORTED_WEBHOOK_EVENTS,
    WEBHOOK_EVENT_HEADER,
    WEBHOOK_SIGNATURE_HEADER,
    WEBHOOK_TIMESTAMP_HEADER,
    CarryAccWebhookError,
    sign_webhook_payload,
    verify_and_parse_webhook,
    verify_webhook_signature,
)

__version__ = SDK_VERSION

__all__ = [
    "__version__",
    "DEFAULT_BASE_URL",
    "DEFAULT_TIMEOUT_SECONDS",
    "SDK_VERSION",
    "CarryAccClient",
    "CarryAccApiError",
    "CarryAccWebhookError",
    "generate_idempotency_key",
    "WEBHOOK_EVENT_HEADER",
    "WEBHOOK_TIMESTAMP_HEADER",
    "WEBHOOK_SIGNATURE_HEADER",
    "SUPPORTED_WEBHOOK_EVENTS",
    "sign_webhook_payload",
    "verify_webhook_signature",
    "verify_and_parse_webhook",
]
