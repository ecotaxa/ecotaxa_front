import pytest
from flask import get_flashed_messages

from fakes import api_exception
from to_back.ecotaxa_cli_py.api import AuthentificationApi


@pytest.mark.parametrize(
    "detail, expected_key",
    [
        # account deactivated until its email is verified: mail just sent, or less than 1h ago
        (
            {"id": 7, "status": 0, "mail_status": False, "verification_mail_sent": True},
            "mailsent",
        ),
        (
            {"id": 7, "status": 0, "mail_status": False, "verification_mail_sent": False},
            "mailrecent",
        ),
        # inactive, email not verified, no automatic mail (was a KeyError on "W")
        ({"id": 7, "status": 0, "mail_status": False}, "waiting"),
    ],
)
def test_login_unverified_email_messages(req_ctx, backend, detail, expected_key):
    from appli.security_on_backend import login_validate
    from appli.gui.staticlistes import py_user

    backend.on(AuthentificationApi, "token", raises=api_exception(401, [detail]))
    assert login_validate("user@example.org", "Password123!") == (False, None)
    assert get_flashed_messages() == [py_user["statusnotauthorized"][expected_key]]
