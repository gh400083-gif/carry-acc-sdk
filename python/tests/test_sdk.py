"""Unit tests for the zero-dependency Carry Acc Python SDK (Open API v1.1.0)."""

from __future__ import annotations

import hashlib
import hmac
import http.server
import json
import sys
import threading
import time
import unittest
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Optional

PYTHON_ROOT = str(Path(__file__).resolve().parent.parent)
if PYTHON_ROOT not in sys.path:
    sys.path.insert(0, PYTHON_ROOT)

from carry_acc import (
    SUPPORTED_WEBHOOK_EVENTS,
    WEBHOOK_EVENT_HEADER,
    WEBHOOK_SIGNATURE_HEADER,
    WEBHOOK_TIMESTAMP_HEADER,
    CarryAccApiError,
    CarryAccClient,
    CarryAccWebhookError,
    generate_idempotency_key,
    sign_webhook_payload,
    verify_and_parse_webhook,
    verify_webhook_signature,
)

TEST_API_KEY = "cacc_live_python_test_key_123456"

SAMPLE_SMM_SERVICE = {
    "service_id": 76,
    "platform": "telegram",
    "category": "Telegram Members",
    "name": "Telegram Members",
    "name_original": "Telegram Members",
    "type": "Default",
    "rate_per_1000": 0.64,
    "currency": "USD",
    "min": 500,
    "max": 20000,
    "refill": False,
    "cancel": True,
    "dripfeed": False,
    "average_time": "2 hours",
    "description": "Use a public Telegram channel URL.",
}

SAMPLE_SMM_ORDER_STATUS = {
    "id": "42",
    "order_no": "42",
    "code": "PGSMM1700000000000DEMO1",
    "status": "processing",
    "start_count": None,
    "remains": 1000,
}

SAMPLE_SMM_ORDER = {
    **SAMPLE_SMM_ORDER_STATUS,
    "service_id": 76,
    "service_name": "Telegram Members",
    "platform": "telegram",
    "link": "https://t.me/your_public_channel",
    "quantity": 1000,
    "cost": 0.64,
    "currency": "USD",
    "created_at": 1700000000,
    "updated_at": 1700000000,
}

SAMPLE_PROXY_SERVICE = {
    "id": "static-isp",
    "name": "Static Residential (ISP)",
    "protocol_types": ["HTTP", "SOCKS5"],
    "billing_unit": "ip",
    "renewable": True,
}

SAMPLE_PROXY_ORDER_STATUS = {
    "code": "PGPROXY1700000000000DEMO1",
    "status": "delivered",
    "payment_status": "paid",
    "credential_count": 2,
    "delivered_at": 1700000600,
}

SAMPLE_PROXY_ORDER = {
    **SAMPLE_PROXY_ORDER_STATUS,
    "platform": "social-media",
    "country": "us",
    "protocol": "HTTP",
    "period_days": 30,
    "quantity": 2,
    "cost": 7.5,
    "currency": "USD",
    "delivery_text": "198.51.100.10:8080:user1:pass1",
    "created_at": 1700000000,
    "updated_at": 1700000600,
}


class _MockCarryAccHandler(http.server.BaseHTTPRequestHandler):
    recorded: List[Dict[str, Any]] = []

    def log_message(self, format: str, *args: Any) -> None:
        return None

    def _send_json(
        self,
        status: int,
        payload: Dict[str, Any],
        extra_headers: Optional[Dict[str, str]] = None,
    ) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)

    def _handle(self, method: str) -> None:
        parsed_url = urllib.parse.urlparse(self.path)
        query = {k: v[0] for k, v in urllib.parse.parse_qs(parsed_url.query).items()}
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw_body = self.rfile.read(length).decode("utf-8") if length > 0 else ""
        body = json.loads(raw_body) if raw_body else None

        self.recorded.append(
            {
                "method": method,
                "path": parsed_url.path,
                "query": query,
                "headers": {k.lower(): v for k, v in self.headers.items()},
                "body": body,
            }
        )

        # Timeout test route
        if parsed_url.path == "/api/v1/user/balance" and self.headers.get("X-Test-Slow") == "1":
            time.sleep(0.35)
            try:
                self._send_json(200, {"success": True, "data": {"balance": 1.0, "currency": "USD"}})
            except BrokenPipeError:
                pass
            return

        # Auth verification
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            self._send_json(
                401,
                {"success": False, "error": {"code": "api_key_missing", "message": "Bearer API key is required."}},
            )
            return
        if auth != f"Bearer {TEST_API_KEY}":
            self._send_json(
                401,
                {"success": False, "error": {"code": "api_key_invalid", "message": "API key is invalid or disabled."}},
            )
            return

        if self.headers.get("X-Test-Rate-Limit") == "1":
            self._send_json(
                429,
                {"success": False, "error": {"code": "rate_limited", "message": "Too many requests."}},
                extra_headers={"Retry-After": "45"},
            )
            return

        # 1. GET /api/v1/user/balance
        if method == "GET" and parsed_url.path == "/api/v1/user/balance":
            self._send_json(200, {"success": True, "data": {"balance": 142.75, "currency": "USD"}})
            return

        # 2. GET /api/v1/smm/service/list
        if method == "GET" and parsed_url.path == "/api/v1/smm/service/list":
            self._send_json(
                200,
                {
                    "success": True,
                    "data": {
                        "items": [SAMPLE_SMM_SERVICE],
                        "platforms": [{"platform": "telegram", "serviceCount": 1}],
                        "groups": [{"key": "members", "labelZh": "成员增长", "labelEn": "Members", "serviceCount": 1}],
                        "_meta": {
                            "total": 1,
                            "page": int(query.get("page", "1")),
                            "perPage": int(query.get("per_page", "40")),
                            "pages": 1,
                            "serviceCount": 1,
                            "categoryCount": 1,
                            "updatedAt": 1700000000000,
                        },
                    },
                },
            )
            return

        # 3. GET /api/v1/smm/service/view/:id
        if method == "GET" and parsed_url.path == "/api/v1/smm/service/view/76":
            self._send_json(200, {"success": True, "data": SAMPLE_SMM_SERVICE})
            return
        if method == "GET" and parsed_url.path == "/api/v1/smm/service/view/999999":
            self._send_json(
                404,
                {"success": False, "error": {"code": "service_not_found", "message": "SMM service is not available."}},
            )
            return

        # 4. POST /api/v1/smm/order/create
        if method == "POST" and parsed_url.path == "/api/v1/smm/order/create":
            key = (self.headers.get("Idempotency-Key") or "").strip()
            if not key:
                self._send_json(
                    400,
                    {
                        "success": False,
                        "error": {"code": "idempotency_key_required", "message": "Idempotency-Key is required."},
                    },
                )
                return
            if body and body.get("quantity") == 999999:
                self._send_json(
                    402,
                    {"success": False, "error": {"code": "insufficient_balance", "message": "Insufficient balance."}},
                )
                return
            if key == "pending-order-202-key":
                self._send_json(
                    202,
                    {
                        "success": True,
                        "data": {
                            **SAMPLE_SMM_ORDER,
                            "id": None,
                            "order_no": None,
                            "status": "pending",
                            "remains": None,
                            "balance": {"balance": 142.11, "currency": "USD"},
                        },
                    },
                )
                return
            self._send_json(
                201,
                {
                    "success": True,
                    "data": {
                        **SAMPLE_SMM_ORDER,
                        "balance": {"balance": 142.11, "currency": "USD"},
                    },
                },
            )
            return

        # 5. GET /api/v1/smm/order/status/:code
        if method == "GET" and parsed_url.path == f"/api/v1/smm/order/status/{SAMPLE_SMM_ORDER_STATUS['code']}":
            self._send_json(200, {"success": True, "data": SAMPLE_SMM_ORDER_STATUS})
            return

        # 6. GET /api/v1/smm/order/view/:code
        if method == "GET" and parsed_url.path == f"/api/v1/smm/order/view/{SAMPLE_SMM_ORDER_STATUS['code']}":
            self._send_json(200, {"success": True, "data": SAMPLE_SMM_ORDER})
            return

        # 7. GET /api/v1/proxy/services
        if method == "GET" and parsed_url.path == "/api/v1/proxy/services":
            self._send_json(200, {"success": True, "data": {"items": [SAMPLE_PROXY_SERVICE]}})
            return

        # 8. GET /api/v1/proxy/orders
        if method == "GET" and parsed_url.path == "/api/v1/proxy/orders":
            self._send_json(200, {"success": True, "data": {"items": [SAMPLE_PROXY_ORDER], "total": 1}})
            return

        # 9. GET /api/v1/proxy/order/status/:code
        if method == "GET" and parsed_url.path == f"/api/v1/proxy/order/status/{SAMPLE_PROXY_ORDER_STATUS['code']}":
            self._send_json(200, {"success": True, "data": SAMPLE_PROXY_ORDER_STATUS})
            return

        # 10. GET /api/v1/proxy/order/view/:code
        if method == "GET" and parsed_url.path == f"/api/v1/proxy/order/view/{SAMPLE_PROXY_ORDER_STATUS['code']}":
            self._send_json(200, {"success": True, "data": SAMPLE_PROXY_ORDER})
            return

        self._send_json(
            404,
            {"success": False, "error": {"code": "order_not_found", "message": "Not found."}},
        )

    def do_GET(self) -> None:
        self._handle("GET")

    def do_POST(self) -> None:
        self._handle("POST")


class TestCarryAccClient(unittest.TestCase):
    server: http.server.ThreadingHTTPServer
    thread: threading.Thread
    base_url: str

    @classmethod
    def setUpClass(cls) -> None:
        _MockCarryAccHandler.recorded = []
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockCarryAccHandler)
        port = cls.server.server_address[1]
        cls.base_url = f"http://127.0.0.1:{port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def test_base_url_normalization_and_auth_header(self) -> None:
        with CarryAccClient(TEST_API_KEY, base_url=f"{self.base_url}/api/v1/") as client:
            balance = client.get_balance()
        self.assertEqual(balance, {"balance": 142.75, "currency": "USD"})
        last = _MockCarryAccHandler.recorded[-1]
        self.assertEqual(last["path"], "/api/v1/user/balance")
        self.assertEqual(last["headers"]["authorization"], f"Bearer {TEST_API_KEY}")

    def test_all_10_endpoints(self) -> None:
        client = CarryAccClient(TEST_API_KEY, base_url=self.base_url)

        # 1. Balance
        bal = client.get_balance()
        self.assertEqual(bal["balance"], 142.75)

        # 2. SMM service list
        services = client.list_smm_services(
            platform="telegram",
            group="members",
            search="Telegram",
            max_average_minutes=120,
            service_option="cancel",
            sort="price_low",
            page=2,
            per_page=20,
            language="zh",
        )
        self.assertEqual(len(services["items"]), 1)
        last = _MockCarryAccHandler.recorded[-1]
        self.assertEqual(last["path"], "/api/v1/smm/service/list")
        self.assertEqual(
            last["query"],
            {
                "platform": "telegram",
                "group": "members",
                "search": "Telegram",
                "max_average_minutes": "120",
                "service_option": "cancel",
                "sort": "price_low",
                "page": "2",
                "per_page": "20",
                "language": "zh",
            },
        )

        # 3. SMM service view
        svc = client.get_smm_service(76, language="en")
        self.assertEqual(svc["service_id"], 76)
        self.assertEqual(_MockCarryAccHandler.recorded[-1]["path"], "/api/v1/smm/service/view/76")

        # 4. SMM order create (201 explicit key, 202 pending, auto key)
        created = client.create_smm_order(
            76,
            "https://t.me/your_public_channel",
            1000,
            idempotency_key="smm-order-2026-py01",
        )
        self.assertEqual(created["code"], SAMPLE_SMM_ORDER_STATUS["code"])
        self.assertEqual(created["balance"]["balance"], 142.11)
        req_201 = _MockCarryAccHandler.recorded[-1]
        self.assertEqual(req_201["headers"]["idempotency-key"], "smm-order-2026-py01")
        self.assertEqual(
            req_201["body"],
            {"service_id": 76, "link": "https://t.me/your_public_channel", "quantity": 1000},
        )

        pending = client.create_smm_order(
            76,
            "https://t.me/your_public_channel",
            1000,
            idempotency_key="pending-order-202-key",
        )
        self.assertIsNone(pending["id"])
        self.assertEqual(pending["status"], "pending")

        client.create_smm_order(76, "https://t.me/your_public_channel", 1000)
        auto_key = _MockCarryAccHandler.recorded[-1]["headers"]["idempotency-key"]
        self.assertTrue(8 <= len(auto_key) <= 128)

        # 5. SMM order status
        smm_status = client.get_smm_order_status(SAMPLE_SMM_ORDER_STATUS["code"])
        self.assertEqual(smm_status["status"], "processing")
        self.assertEqual(
            _MockCarryAccHandler.recorded[-1]["path"],
            f"/api/v1/smm/order/status/{SAMPLE_SMM_ORDER_STATUS['code']}",
        )

        # 6. SMM order view
        smm_order = client.get_smm_order(SAMPLE_SMM_ORDER_STATUS["code"])
        self.assertEqual(smm_order["cost"], 0.64)
        self.assertEqual(
            _MockCarryAccHandler.recorded[-1]["path"],
            f"/api/v1/smm/order/view/{SAMPLE_SMM_ORDER_STATUS['code']}",
        )

        # 7. Proxy services
        proxy_services = client.list_proxy_services()
        self.assertEqual(proxy_services["items"][0]["id"], "static-isp")
        self.assertEqual(_MockCarryAccHandler.recorded[-1]["path"], "/api/v1/proxy/services")

        # 8. Proxy orders
        proxy_orders = client.list_proxy_orders(limit=15)
        self.assertEqual(proxy_orders["total"], 1)
        self.assertEqual(_MockCarryAccHandler.recorded[-1]["path"], "/api/v1/proxy/orders")
        self.assertEqual(_MockCarryAccHandler.recorded[-1]["query"], {"limit": "15"})

        # 9. Proxy order status
        proxy_status = client.get_proxy_order_status(SAMPLE_PROXY_ORDER_STATUS["code"])
        self.assertEqual(proxy_status["credential_count"], 2)
        self.assertEqual(
            _MockCarryAccHandler.recorded[-1]["path"],
            f"/api/v1/proxy/order/status/{SAMPLE_PROXY_ORDER_STATUS['code']}",
        )

        # 10. Proxy order view
        proxy_order = client.get_proxy_order(SAMPLE_PROXY_ORDER_STATUS["code"])
        self.assertEqual(proxy_order["delivery_text"], "198.51.100.10:8080:user1:pass1")
        self.assertEqual(
            _MockCarryAccHandler.recorded[-1]["path"],
            f"/api/v1/proxy/order/view/{SAMPLE_PROXY_ORDER_STATUS['code']}",
        )

    def test_error_handling_and_timeout(self) -> None:
        bad_client = CarryAccClient("cacc_live_invalid", base_url=self.base_url)
        with self.assertRaises(CarryAccApiError) as ctx401:
            bad_client.get_balance()
        self.assertEqual(ctx401.exception.status, 401)
        self.assertEqual(ctx401.exception.code, "api_key_invalid")

        client = CarryAccClient(TEST_API_KEY, base_url=self.base_url)

        with self.assertRaises(CarryAccApiError) as ctx_idem:
            client.create_smm_order(76, "https://t.me/test", 500, idempotency_key="short")
        self.assertEqual(ctx_idem.exception.code, "idempotency_key_invalid")

        with self.assertRaises(CarryAccApiError) as ctx402:
            client.create_smm_order(76, "https://t.me/test", 999999, idempotency_key="py-insufficient-key")
        self.assertEqual(ctx402.exception.status, 402)
        self.assertEqual(ctx402.exception.code, "insufficient_balance")

        with self.assertRaises(CarryAccApiError) as ctx404:
            client.get_smm_service(999999)
        self.assertEqual(ctx404.exception.status, 404)
        self.assertEqual(ctx404.exception.code, "service_not_found")

        with self.assertRaises(CarryAccApiError) as ctx429:
            client.request("GET", "/user/balance", headers={"X-Test-Rate-Limit": "1"})
        self.assertEqual(ctx429.exception.status, 429)
        self.assertEqual(ctx429.exception.code, "rate_limited")
        self.assertEqual(ctx429.exception.retry_after, 45)

        with self.assertRaises(CarryAccApiError) as ctx_timeout:
            client.request("GET", "/user/balance", headers={"X-Test-Slow": "1"}, timeout=0.05)
        self.assertEqual(ctx_timeout.exception.status, 0)
        self.assertEqual(ctx_timeout.exception.code, "request_timeout")


class TestCarryAccWebhook(unittest.TestCase):
    secret = "whsec_0123456789abcdef0123456789abcdef0123456789abcdef"
    timestamp = "1700000000"
    payload_obj = {
        "event": "smm.order.completed",
        "timestamp": 1700000000,
        "data": {"code": "PGSMM1700000000000DEMO1", "status": "completed"},
    }
    raw_body = json.dumps(payload_obj, separators=(",", ":"))

    def test_signature_matches_server_spec(self) -> None:
        expected_hex = hmac.new(
            self.secret.encode("utf-8"),
            f"{self.timestamp}.{self.raw_body}".encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        sig = sign_webhook_payload(self.secret, self.timestamp, self.raw_body)
        self.assertEqual(sig, f"sha256={expected_hex}")
        self.assertEqual(WEBHOOK_EVENT_HEADER, "X-Carry-Event")
        self.assertEqual(WEBHOOK_TIMESTAMP_HEADER, "X-Carry-Timestamp")
        self.assertEqual(WEBHOOK_SIGNATURE_HEADER, "X-Carry-Signature")
        self.assertIn("smm.order.completed", SUPPORTED_WEBHOOK_EVENTS)
        self.assertIn("proxy.order.delivered", SUPPORTED_WEBHOOK_EVENTS)

    def test_verify_and_parse_success_and_failures(self) -> None:
        sig = sign_webhook_payload(self.secret, self.timestamp, self.raw_body)

        # Direct arguments
        self.assertTrue(
            verify_webhook_signature(
                self.raw_body,
                self.secret,
                sig,
                self.timestamp,
                now=1700000050,
            )
        )

        # Headers mapping (case-insensitive) + bytes body
        headers = {
            "x-carry-event": "smm.order.completed",
            "x-carry-timestamp": self.timestamp,
            "x-carry-signature": sig,
        }
        self.assertTrue(
            verify_webhook_signature(
                self.raw_body.encode("utf-8"),
                self.secret,
                headers=headers,
                now=1700000020,
            )
        )
        parsed = verify_and_parse_webhook(
            self.raw_body,
            self.secret,
            headers=headers,
            now=1700000020,
        )
        self.assertEqual(parsed, self.payload_obj)

        # Wrong secret
        self.assertFalse(verify_webhook_signature(self.raw_body, "whsec_bad", sig, self.timestamp, now=1700000010))
        # Tampered body
        self.assertFalse(verify_webhook_signature(self.raw_body + " ", self.secret, sig, self.timestamp, now=1700000010))
        # Missing prefix
        self.assertFalse(
            verify_webhook_signature(self.raw_body, self.secret, sig.replace("sha256=", ""), self.timestamp, now=1700000010)
        )
        # Expired timestamp
        self.assertFalse(
            verify_webhook_signature(self.raw_body, self.secret, sig, self.timestamp, tolerance_seconds=300, now=1700000500)
        )
        # Tolerance disabled
        self.assertTrue(
            verify_webhook_signature(self.raw_body, self.secret, sig, self.timestamp, tolerance_seconds=0, now=1800000000)
        )
        # verify_and_parse_webhook raises CarryAccWebhookError
        with self.assertRaises(CarryAccWebhookError):
            verify_and_parse_webhook(self.raw_body, "whsec_bad", sig, self.timestamp, now=1700000010)

    def test_generate_idempotency_key(self) -> None:
        key = generate_idempotency_key("pybot")
        self.assertTrue(key.startswith("pybot_"))
        self.assertTrue(8 <= len(key) <= 128)


if __name__ == "__main__":
    unittest.main()
