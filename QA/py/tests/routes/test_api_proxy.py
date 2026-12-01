from unittest.mock import MagicMock


class _FakeHTTPResponse:
    def __init__(self, status, headers, chunks):
        self.status = status
        self._headers = headers
        self._chunks = list(chunks)
        self.closed = False

    def getheaders(self):
        return self._headers

    def read(self, amt=None):
        if self._chunks:
            return self._chunks.pop(0)
        return b""

    def close(self):
        self.closed = True


def _patch_http_connection(monkeypatch, fake_rsp=None, exc=None):
    fake_conn = MagicMock()
    if exc is not None:
        fake_conn.getresponse.side_effect = exc
    else:
        fake_conn.getresponse.return_value = fake_rsp
    monkeypatch.setattr("appli.api_proxy.HTTPConnection", lambda host: fake_conn)
    return fake_conn


def test_proxy_strips_hop_by_hop_headers_and_streams_chunks(anon_client, monkeypatch):
    fake_rsp = _FakeHTTPResponse(
        status=200,
        headers=[
            ("Content-Type", "application/json"),
            ("Transfer-Encoding", "chunked"),
            ("Connection", "keep-alive"),
            ("Keep-Alive", "timeout=5"),
            ("X-Custom", "ok"),
        ],
        chunks=[b'{"hello":', b' "world"}'],
    )
    fake_conn = _patch_http_connection(monkeypatch, fake_rsp=fake_rsp)

    rsp = anon_client.get("/api/projects?foo=bar")

    assert rsp.status_code == 200
    assert rsp.data == b'{"hello": "world"}'
    assert "Transfer-Encoding" not in rsp.headers
    assert "Connection" not in rsp.headers
    assert "Keep-Alive" not in rsp.headers
    assert rsp.headers["Content-Type"] == "application/json"
    assert rsp.headers["X-Custom"] == "ok"
    assert fake_rsp.closed is True
    fake_conn.close.assert_called_once()
    fake_conn.request.assert_called_once()
    call_kwargs = fake_conn.request.call_args.kwargs
    assert call_kwargs["method"] == "GET"
    assert call_kwargs["url"] == "/api/projects?foo=bar"


def test_proxy_preserves_content_encoding_and_length(anon_client, monkeypatch):
    payload = b"\x1f\x8b\x08\x00compressed"
    fake_rsp = _FakeHTTPResponse(
        status=200,
        headers=[
            ("Content-Type", "application/octet-stream"),
            ("Content-Encoding", "gzip"),
            ("Content-Length", str(len(payload))),
        ],
        chunks=[payload],
    )
    _patch_http_connection(monkeypatch, fake_rsp=fake_rsp)

    rsp = anon_client.get("/api/blob")

    assert rsp.status_code == 200
    assert rsp.data == payload
    assert rsp.headers["Content-Encoding"] == "gzip"
    assert rsp.headers["Content-Length"] == str(len(payload))


def test_proxy_forwards_session_cookie_as_bearer_and_proxy_headers(anon_client, monkeypatch):
    fake_rsp = _FakeHTTPResponse(status=204, headers=[], chunks=[])
    fake_conn = _patch_http_connection(monkeypatch, fake_rsp=fake_rsp)

    anon_client.set_cookie("session", "jwt-token-123")
    rsp = anon_client.post(
        "/api/items",
        data=b'{"a":1}',
        headers={"X-Forwarded-For": "10.0.0.1"},
    )

    assert rsp.status_code == 204
    req_kwargs = fake_conn.request.call_args.kwargs
    assert req_kwargs["method"] == "POST"
    assert req_kwargs["body"] == b'{"a":1}'
    fwd_headers = req_kwargs["headers"]
    assert fwd_headers["Authorization"] == "Bearer jwt-token-123"
    assert fwd_headers["X-Proxy-By"] == "Ecotaxa-Front"
    assert fwd_headers["X-Forwarded-For"].startswith("10.0.0.1, ")
    assert "X-Forwarded-Proto" in fwd_headers
    assert "X-Real-IP" in fwd_headers


def test_proxy_closes_connection_on_backend_error(anon_client, monkeypatch):
    fake_conn = _patch_http_connection(monkeypatch, exc=OSError("connection reset"))

    rsp = anon_client.get("/api/fail")

    assert rsp.status_code == 500
    fake_conn.close.assert_called_once()


def test_vault_route_delegates_to_proxy(anon_client, monkeypatch):
    fake_rsp = _FakeHTTPResponse(
        status=200,
        headers=[("Content-Type", "image/jpeg")],
        chunks=[b"imgbytes"],
    )
    fake_conn = _patch_http_connection(monkeypatch, fake_rsp=fake_rsp)

    rsp = anon_client.get("/vault/0001/0002.jpg")

    assert rsp.status_code == 200
    assert rsp.data == b"imgbytes"
    assert fake_conn.request.call_args.kwargs["url"] == "/api/vault/0001/0002.jpg"


def test_proxy_forwards_options_request(anon_client, monkeypatch):
    fake_rsp = _FakeHTTPResponse(
        status=204,
        headers=[
            ("Access-Control-Allow-Origin", "https://example.com"),
            ("Access-Control-Allow-Methods", "GET, POST, OPTIONS"),
        ],
        chunks=[],
    )
    fake_conn = _patch_http_connection(monkeypatch, fake_rsp=fake_rsp)

    rsp = anon_client.options(
        "/api/projects",
        headers={
            "Origin": "https://example.com",
            "Access-Control-Request-Method": "POST",
        },
    )

    assert rsp.status_code == 204
    assert rsp.headers["Access-Control-Allow-Origin"] == "https://example.com"
    assert rsp.headers["Access-Control-Allow-Methods"] == "GET, POST, OPTIONS"
    req_kwargs = fake_conn.request.call_args.kwargs
    assert req_kwargs["method"] == "OPTIONS"
    assert req_kwargs["url"] == "/api/projects"
    assert req_kwargs["headers"]["Origin"] == "https://example.com"
    assert req_kwargs["headers"]["Access-Control-Request-Method"] == "POST"


def test_proxy_strips_incoming_hop_by_hop_and_avoids_duplicate_headers(
    anon_client, monkeypatch
):
    fake_rsp = _FakeHTTPResponse(status=200, headers=[], chunks=[b"ok"])
    fake_conn = _patch_http_connection(monkeypatch, fake_rsp=fake_rsp)

    anon_client.set_cookie("session", "jwt-token-456", domain="custom.example.com")
    rsp = anon_client.post(
        "/api/items",
        data=b"payload",
        headers={
            "Transfer-Encoding": "chunked",
            "Connection": "keep-alive",
            "Keep-Alive": "timeout=5",
            "Upgrade": "websocket",
            "host": "custom.example.com",
            "x-forwarded-for": "10.0.0.2",
            "authorization": "Bearer old-token",
        },
    )

    assert rsp.status_code == 200
    fwd_headers = fake_conn.request.call_args.kwargs["headers"]
    lower_keys = [k.lower() for k in fwd_headers]
    assert "transfer-encoding" not in lower_keys
    assert "connection" not in lower_keys
    assert "keep-alive" not in lower_keys
    assert "upgrade" not in lower_keys
    assert lower_keys.count("host") == 1
    assert lower_keys.count("x-forwarded-for") == 1
    assert lower_keys.count("authorization") == 1
    assert fwd_headers["Authorization"] == "Bearer jwt-token-456"
    assert fwd_headers["X-Forwarded-For"].startswith("10.0.0.2, ")


def test_proxy_handles_missing_remote_addr(anon_client, monkeypatch):
    fake_rsp = _FakeHTTPResponse(status=200, headers=[], chunks=[b"ok"])
    fake_conn = _patch_http_connection(monkeypatch, fake_rsp=fake_rsp)

    rsp = anon_client.get(
        "/api/ping",
        environ_base={"REMOTE_ADDR": None},
    )

    assert rsp.status_code == 200
    fwd_headers = fake_conn.request.call_args.kwargs["headers"]
    assert "X-Real-IP" not in fwd_headers
    assert "X-Forwarded-For" not in fwd_headers


def test_proxy_preserves_multivalue_query_params(anon_client, monkeypatch):
    fake_rsp = _FakeHTTPResponse(status=200, headers=[], chunks=[b"[]"])
    fake_conn = _patch_http_connection(monkeypatch, fake_rsp=fake_rsp)

    rsp = anon_client.get("/api/items?id=1&id=2&tag=a&tag=b")

    assert rsp.status_code == 200
    assert (
        fake_conn.request.call_args.kwargs["url"]
        == "/api/items?id=1&id=2&tag=a&tag=b"
    )
