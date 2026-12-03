"""Formal encrypted API errors, including auth, middleware and missing routes."""

import json
import re
import uuid

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from folioview_shared.encrypted.constants import CONTRACT_VERSION
from folioview_shared.encrypted.errors import ERROR_STATUS, ContractError

HUB_DOMAIN_ERROR_STATUS = {
    "gemini_trial_exhausted": 429,
    "paid_tier_required": 402,
    "api_key_invalid": 401,
    "rate_limited": 429,
}


class HubDomainError(ValueError):
    """Closed domain failure for BYOK model/tier/key/trial execution paths."""

    def __init__(self, code: str):
        if code not in HUB_DOMAIN_ERROR_STATUS:
            raise ValueError("Unknown domain error code.")
        self.code = code
        self.status = HUB_DOMAIN_ERROR_STATUS[code]
        self.retryable = code == "rate_limited"
        super().__init__(code)

    def response(self, request_id: str) -> dict:
        if not isinstance(request_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", request_id):
            request_id = "invalid"
        return {
            "contractVersion": CONTRACT_VERSION,
            "error": {"code": self.code, "retryable": self.retryable, "requestId": request_id},
        }


_ALL_WIRE_ERRORS = frozenset(ERROR_STATUS) | frozenset(HUB_DOMAIN_ERROR_STATUS)

_STATUS_CODES = {
    400: "malformed_request",
    401: "invalid_token",
    403: "insufficient_scope",
    404: "not_found",
    405: "malformed_request",
    408: "malformed_request",
    409: "version_conflict",
    413: "payload_too_large",
    415: "unsupported_media_type",
    422: "invalid_envelope",
}


class HubErrors:
    """No raw auth/validation/SDK diagnostics cross the v2 HTTP boundary.

    This wraps CORS as well as route handling, so rejected preflight requests use
    the same closed DTO. Buffered error bodies are bounded and never forwarded.
    Successful bodies and non-v2 endpoints remain unchanged.
    """

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send):
        if scope["type"] != "http" or not scope.get("path", "").startswith(
            (
                "/api/v2/",
                "/api/v3/resources/",
                "/api/v3/agent-credentials/",
                "/api/v3/provider-connections/",
                "/api/v3/task-center/",
                "/api/v3/private-display-names/",
                "/api/v4/mcp-authorizations/",
                "/internal/v2/",
                "/.well-known/",
                "/agent/v2/tasks/",
                "/agent/v2/persistent/identity-recovery/",
                "/agent/v3/persistent/",
                "/agent/v3/runtime/",
                "/agent/v2/preparations/",
                "/agent/v2/runs/",
                "/agent/v2/results/",
            )
        ):
            await self.app(scope, receive, send)
            return
        start = None
        buffered = bytearray()
        response_started = False

        async def error_response(status, headers):
            code = _STATUS_CODES.get(
                status, "authorization_unavailable" if status >= 500 else "malformed_request"
            )
            try:
                value = json.loads(buffered)
                detail = value.get("detail") if type(value) is dict else None
                if type(detail) is dict and detail.get("code") in _ALL_WIRE_ERRORS:
                    code = detail["code"]
                elif (
                    type(value) is dict
                    and value.get("contractVersion") == "folioview.agent-workspace.v2.0"
                    and type(value.get("error")) is dict
                    and value["error"].get("code") in _ALL_WIRE_ERRORS
                ):
                    code = value["error"]["code"]
            except (ValueError, UnicodeError, TypeError):
                pass
            failure = (
                HubDomainError(code) if code in HUB_DOMAIN_ERROR_STATUS else ContractError(code)
            )
            body = json.dumps(failure.response(uuid.uuid4().hex), separators=(",", ":")).encode()
            kept = [
                pair
                for pair in headers
                if pair[0].lower() not in {b"content-length", b"content-type", b"cache-control"}
            ]
            await send(
                {
                    "type": "http.response.start",
                    "status": failure.status,
                    "headers": [
                        *kept,
                        (b"content-type", b"application/json"),
                        (b"content-length", str(len(body)).encode()),
                        (b"cache-control", b"no-store"),
                    ],
                }
            )
            await send({"type": "http.response.body", "body": body})

        async def boundary(message: Message):
            nonlocal start, response_started
            if message["type"] == "http.response.start":
                if message["status"] >= 400:
                    start = message
                    return
                response_started = True
            elif message["type"] == "http.response.body" and start is not None:
                chunk = message.get("body", b"")
                if len(buffered) + len(chunk) <= 8192:
                    buffered.extend(chunk)
                if not message.get("more_body", False):
                    response_started = True
                    await error_response(start["status"], start.get("headers", []))
                return
            await send(message)

        try:
            await self.app(scope, receive, boundary)
        except Exception:
            if response_started:
                raise
            buffered.clear()
            await error_response(503, [])
