# -*- coding: utf-8 -*-
# This file is part of Ecotaxa, see license.md in the application root directory for license informations.
# Copyright (C) 2015-2020  Picheral, Colin, Irisson (UPMC-CNRS)
#
#
# A proxy to relay http calls to /api domain
#
import time
from http.client import HTTPConnection, HTTPResponse
from urllib.parse import urlencode

from flask import request, Response
from werkzeug.datastructures import Headers

from appli import app, backend_url

_HOP_BY_HOP_HEADERS = frozenset(
    (
        "connection",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailers",
        "transfer-encoding",
        "upgrade",
    )
)


@app.route(
    "/api/<path:path>",
    methods=["GET", "POST", "DELETE", "PUT", "PATCH", "HEAD", "OPTIONS"],
)
def proxy_request(path):
    start = time.time()
    # Prepare request data
    method = request.method
    url = f"/api/{path}"
    body = request.get_data()
    headers = _copy_headers_and_session(request.headers)
    if method == "GET":
        # From URL
        params = request.values  # join of request.args and request.form
    else:
        params = request.args
    # Do the call itself, backend _is_ http://something
    req = HTTPConnection(host=backend_url[7:])
    if params:
        url += "?" + urlencode(list(params.lists()), doseq=True)

    try:
        req.request(method=method, url=url, body=body, headers=headers)
        rsp: HTTPResponse = req.getresponse()
    except Exception:
        req.close()
        raise
    app.logger.debug("API call duration: %0.2fms", ((time.time() - start) * 1000))
    # Reply to caller
    rsp_headers = _copy_back_headers(rsp)

    def _generate():
        try:
            while True:
                chunk = rsp.read(8192)
                if not chunk:
                    break
                yield chunk
        finally:
            rsp.close()
            req.close()
            app.logger.debug(
                "API relay duration: %0.2fms", ((time.time() - start) * 1000)
            )

    return Response(_generate(), rsp.status, rsp_headers)


def _copy_headers_and_session(req_headers):
    """Copy incoming headers into relayed request"""
    # Clone headers case-insensitively and strip hop-by-hop headers
    ret = Headers(
        (name, value)
        for (name, value) in req_headers.items()
        if name.lower() not in _HOP_BY_HOP_HEADERS
    )
    # Signal that we are proxying
    ret["X-Proxy-By"] = "Ecotaxa-Front"
    # Mimic Nginx's proxy_set_header directives
    ret["Host"] = request.host
    remote_addr = request.remote_addr
    if remote_addr:
        ret["X-Real-IP"] = remote_addr
        # Append the remote address to any existing X-Forwarded-For header
        xfwd = req_headers.get("X-Forwarded-For")
        if xfwd:
            ret["X-Forwarded-For"] = f"{xfwd}, {remote_addr}"
        else:
            ret["X-Forwarded-For"] = remote_addr
    ret["X-Forwarded-Proto"] = request.scheme
    # If there is a session cookie then transform it into a security bearer,
    # to authenticate GETs from browsers also connected to main site.
    session_cookie = request.cookies.get("session")
    if session_cookie is not None:
        ret["Authorization"] = "Bearer " + session_cookie
    return dict(ret)


def _copy_back_headers(response: HTTPResponse):
    """Copy response headers into relayed response, stripping hop-by-hop headers."""
    rsp_headers = [
        (name.lower(), value)
        for (name, value) in response.getheaders()
        if name.lower() not in _HOP_BY_HOP_HEADERS
    ]
    return rsp_headers
