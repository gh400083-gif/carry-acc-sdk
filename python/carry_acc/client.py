"""Zero-dependency client for the Carry Acc Open API v1.1.0."""

from __future__ import annotations

import email.utils
import json
import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Dict, Mapping, Optional, Union

DEFAULT_BASE_URL = "https://carry-acc.cloud"
DEFAULT_TIMEOUT_SECONDS = 15.0
SDK_VERSION = "1.1.0"


class CarryAccApiError(Exception):
    """Error raised for Carry Acc API error envelopes, HTTP errors, or network timeouts."""

    def __init__(
        self,
        message: str,
        *,
        status: int = 0,
        code: str = "api_error",
        retry_after: Optional[int] = None,
        body: Any = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code
        self.retry_after = retry_after
        self.body = body

    def __repr__(self) -> str:
        return (
            f"CarryAccApiError(status={self.status!r}, code={self.code!r}, "
            f"message={self.message!r}, retry_after={self.retry_after!r})"
        )


def generate_idempotency_key(prefix: str = "smm") -> str:
    """Generate a compliant Idempotency-Key (8-128 characters) for SMM order creation.

    For safe retries after timeouts, persist and reuse the same key and request payload.
    """
    clean_prefix = re.sub(r"[^a-zA-Z0-9_-]", "", str(prefix or "smm").strip())[:32] or "smm"
    return f"{clean_prefix}_{uuid.uuid4()}"


def _normalize_base_url(base_url: str) -> str:
    clean = str(base_url or DEFAULT_BASE_URL).strip().rstrip("/")
    if clean.endswith("/api/v1"):
        clean = clean[: -len("/api/v1")]
    if not clean:
        raise ValueError("base_url must be a valid URL.")
    return clean


def _normalize_order_code(code: Union[str, int]) -> str:
    clean = str(code if code is not None else "").strip()
    if not clean:
        raise CarryAccApiError("Order code must be a non-empty string.", status=400, code="invalid_request")
    return clean


def _normalize_service_id(service_id: Union[int, str]) -> int:
    if isinstance(service_id, bool):
        raise CarryAccApiError("service_id must be a positive integer.", status=400, code="invalid_service_id")
    try:
        parsed = int(service_id)
    except (TypeError, ValueError) as exc:
        raise CarryAccApiError("service_id must be a positive integer.", status=400, code="invalid_service_id") from exc
    if parsed <= 0 or (isinstance(service_id, float) and parsed != service_id):
        raise CarryAccApiError("service_id must be a positive integer.", status=400, code="invalid_service_id")
    return parsed


def _normalize_idempotency_key(key: str) -> str:
    trimmed = str(key if key is not None else "").strip()
    if not trimmed:
        raise CarryAccApiError(
            "Idempotency-Key is required for safe SMM order retries.",
            status=400,
            code="idempotency_key_required",
        )
    if len(trimmed) < 8 or len(trimmed) > 128:
        raise CarryAccApiError(
            "Idempotency-Key must contain 8 to 128 characters.",
            status=400,
            code="idempotency_key_invalid",
        )
    return trimmed


def _parse_retry_after(header_value: Optional[str]) -> Optional[int]:
    if not header_value:
        return None
    raw = header_value.strip()
    if raw.isdigit():
        return int(raw)
    try:
        parsed_dt = email.utils.parsedate_to_datetime(raw)
        if parsed_dt is not None:
            delta = int(parsed_dt.timestamp() - time.time())
            return max(0, delta)
    except (TypeError, ValueError):
        return None
    return None


class CarryAccClient:
    """Official zero-dependency client for the Carry Acc Open API v1.1.0."""

    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        language: Optional[str] = None,
        user_agent: Optional[str] = None,
    ) -> None:
        clean_key = api_key.strip() if isinstance(api_key, str) else ""
        if not clean_key:
            raise ValueError("CarryAccClient requires a non-empty api_key.")
        if timeout <= 0:
            raise ValueError("timeout must be a positive number of seconds.")
        if language is not None and language not in ("en", "zh"):
            raise ValueError("language must be 'en' or 'zh'.")

        self.api_key = clean_key
        self.base_url = _normalize_base_url(base_url)
        self.timeout = float(timeout)
        self.language = language
        self.user_agent = user_agent or f"carry-acc-python-sdk/{SDK_VERSION}"

    def __enter__(self) -> "CarryAccClient":
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        return None

    def request(
        self,
        method: str,
        path: str,
        *,
        query: Optional[Mapping[str, Any]] = None,
        body: Optional[Mapping[str, Any]] = None,
        headers: Optional[Mapping[str, str]] = None,
        timeout: Optional[float] = None,
    ) -> Any:
        """Execute an authenticated HTTP request against `/api/v1{path}`."""
        url = f"{self.base_url}/api/v1{path}"
        if query:
            filtered = [
                (k, str(v))
                for k, v in query.items()
                if v is not None and v != ""
            ]
            if filtered:
                url = f"{url}?{urllib.parse.urlencode(filtered)}"

        req_headers: Dict[str, str] = {
            "Authorization": f"Bearer {self.api_key}",
            "Accept": "application/json",
            "User-Agent": self.user_agent,
        }
        if headers:
            req_headers.update(headers)

        data_bytes: Optional[bytes] = None
        if body is not None:
            req_headers["Content-Type"] = "application/json"
            data_bytes = json.dumps(body).encode("utf-8")

        req = urllib.request.Request(url, data=data_bytes, headers=req_headers, method=method.upper())
        effective_timeout = self.timeout if timeout is None else float(timeout)

        status = 0
        raw_text = ""
        retry_after: Optional[int] = None

        try:
            with urllib.request.urlopen(req, timeout=effective_timeout) as resp:
                status = resp.status
                retry_after = _parse_retry_after(resp.headers.get("Retry-After"))
                raw_text = resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            status = exc.code
            retry_after = _parse_retry_after(exc.headers.get("Retry-After") if exc.headers else None)
            try:
                raw_text = exc.read().decode("utf-8", errors="replace")
            except Exception:
                raw_text = ""
            parsed_err = self._safe_json_loads(raw_text)
            err_obj = parsed_err.get("error") if isinstance(parsed_err, dict) else None
            code = err_obj.get("code") if isinstance(err_obj, dict) and isinstance(err_obj.get("code"), str) else f"http_{status}"
            message = (
                err_obj.get("message")
                if isinstance(err_obj, dict) and isinstance(err_obj.get("message"), str)
                else (raw_text.strip()[:240] or f"HTTP {status} error")
            )
            raise CarryAccApiError(
                message,
                status=status,
                code=code,
                retry_after=retry_after,
                body=parsed_err if parsed_err is not None else raw_text,
            ) from exc
        except (socket.timeout, TimeoutError) as exc:
            raise CarryAccApiError(
                f"Request to {path} timed out after {effective_timeout}s.",
                status=0,
                code="request_timeout",
            ) from exc
        except urllib.error.URLError as exc:
            if isinstance(exc.reason, (socket.timeout, TimeoutError)):
                raise CarryAccApiError(
                    f"Request to {path} timed out after {effective_timeout}s.",
                    status=0,
                    code="request_timeout",
                ) from exc
            raise CarryAccApiError(
                str(exc.reason or exc),
                status=0,
                code="network_error",
            ) from exc

        parsed = self._safe_json_loads(raw_text)
        if isinstance(parsed, dict) and parsed.get("success") is False:
            err_obj = parsed.get("error") if isinstance(parsed.get("error"), dict) else {}
            raise CarryAccApiError(
                str(err_obj.get("message") or f"HTTP {status} error"),
                status=status,
                code=str(err_obj.get("code") or f"http_{status}"),
                retry_after=retry_after,
                body=parsed,
            )

        if not isinstance(parsed, dict) or parsed.get("success") is not True or "data" not in parsed:
            raise CarryAccApiError(
                "Unexpected response format from Carry Acc API.",
                status=status,
                code="invalid_response",
                body=parsed if parsed is not None else raw_text,
            )

        return parsed["data"]

    @staticmethod
    def _safe_json_loads(raw_text: str) -> Any:
        if not raw_text:
            return None
        try:
            return json.loads(raw_text)
        except json.JSONDecodeError:
            return None

    # 1. GET /api/v1/user/balance
    def get_balance(self, *, timeout: Optional[float] = None) -> Dict[str, Any]:
        """Check the USD balance of the account that owns the API key."""
        return self.request("GET", "/user/balance", timeout=timeout)

    # 2. GET /api/v1/smm/service/list
    def list_smm_services(
        self,
        *,
        platform: Optional[str] = None,
        category: Optional[str] = None,
        group: Optional[str] = None,
        search: Optional[str] = None,
        max_average_minutes: Optional[int] = None,
        service_option: Optional[str] = None,
        sort: Optional[str] = None,
        page: Optional[int] = None,
        per_page: Optional[int] = None,
        language: Optional[str] = None,
        timeout: Optional[float] = None,
    ) -> Dict[str, Any]:
        """List available SMM services with filtering, sorting, and pagination."""
        query = {
            "platform": platform,
            "category": category,
            "group": group,
            "search": search,
            "max_average_minutes": max_average_minutes,
            "service_option": service_option,
            "sort": sort,
            "page": page,
            "per_page": per_page,
            "language": language if language is not None else self.language,
        }
        return self.request("GET", "/smm/service/list", query=query, timeout=timeout)

    # 3. GET /api/v1/smm/service/view/{id}
    def get_smm_service(
        self,
        service_id: Union[int, str],
        *,
        language: Optional[str] = None,
        timeout: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Fetch pricing, quantity limits, and target requirements for an SMM service."""
        sid = _normalize_service_id(service_id)
        lang = language if language is not None else self.language
        query = {"language": lang} if lang else None
        return self.request("GET", f"/smm/service/view/{sid}", query=query, timeout=timeout)

    # 4. POST /api/v1/smm/order/create
    def create_smm_order(
        self,
        service_id: Union[int, str],
        link: str,
        quantity: int,
        *,
        idempotency_key: Optional[str] = None,
        language: Optional[str] = None,
        timeout: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Place an SMM order paid from your USD wallet balance.

        Sends the required `Idempotency-Key` header (8-128 chars). Pass a stable key
        when retrying the same order after a timeout. Handles both HTTP 201 and HTTP 202.
        """
        sid = _normalize_service_id(service_id)
        clean_link = link.strip() if isinstance(link, str) else ""
        if not clean_link:
            raise CarryAccApiError("link must be a non-empty target URL.", status=400, code="invalid_request")
        if isinstance(quantity, bool) or not isinstance(quantity, int) or quantity <= 0:
            raise CarryAccApiError("quantity must be a positive integer.", status=400, code="invalid_request")

        idem_key = (
            _normalize_idempotency_key(idempotency_key)
            if idempotency_key is not None
            else generate_idempotency_key("smm")
        )

        body: Dict[str, Any] = {
            "service_id": sid,
            "link": clean_link,
            "quantity": quantity,
        }
        lang = language if language is not None else self.language
        if lang:
            body["language"] = lang

        return self.request(
            "POST",
            "/smm/order/create",
            headers={"Idempotency-Key": idem_key},
            body=body,
            timeout=timeout,
        )

    # 5. GET /api/v1/smm/order/status/{code}
    def get_smm_order_status(self, code: Union[str, int], *, timeout: Optional[float] = None) -> Dict[str, Any]:
        """Check status, start_count, and remains by order code or numeric order number."""
        clean = _normalize_order_code(code)
        return self.request("GET", f"/smm/order/status/{urllib.parse.quote(clean, safe='')}", timeout=timeout)

    # 6. GET /api/v1/smm/order/view/{code}
    def get_smm_order(self, code: Union[str, int], *, timeout: Optional[float] = None) -> Dict[str, Any]:
        """Retrieve full SMM order metadata, target link, cost, and progress."""
        clean = _normalize_order_code(code)
        return self.request("GET", f"/smm/order/view/{urllib.parse.quote(clean, safe='')}", timeout=timeout)

    # 7. GET /api/v1/proxy/services
    def list_proxy_services(self, *, timeout: Optional[float] = None) -> Dict[str, Any]:
        """List available proxy categories, supported protocols, and billing units."""
        return self.request("GET", "/proxy/services", timeout=timeout)

    # 8. GET /api/v1/proxy/orders
    def list_proxy_orders(
        self,
        *,
        limit: Optional[int] = None,
        timeout: Optional[float] = None,
    ) -> Dict[str, Any]:
        """List proxy orders owned by the authenticated account (limit 1-50, newest first)."""
        query = {"limit": limit} if limit is not None else None
        return self.request("GET", "/proxy/orders", query=query, timeout=timeout)

    # 9. GET /api/v1/proxy/order/status/{code}
    def get_proxy_order_status(self, code: str, *, timeout: Optional[float] = None) -> Dict[str, Any]:
        """Check payment status, delivery status, and delivered credential count."""
        clean = _normalize_order_code(code)
        return self.request("GET", f"/proxy/order/status/{urllib.parse.quote(clean, safe='')}", timeout=timeout)

    # 10. GET /api/v1/proxy/order/view/{code}
    def get_proxy_order(self, code: str, *, timeout: Optional[float] = None) -> Dict[str, Any]:
        """Retrieve full proxy order metadata and delivered credentials (`delivery_text`)."""
        clean = _normalize_order_code(code)
        return self.request("GET", f"/proxy/order/view/{urllib.parse.quote(clean, safe='')}", timeout=timeout)
