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


@pytest.mark.parametrize(
    "validation, expected_key",
    [(True, "confirmedvalidation"), (False, "activate")],
)
def test_verification_link_message(req_ctx, backend, monkeypatch, validation, expected_key):
    # After the verification link: with account validation the administrators activate the
    # account (it is no longer told "Account desactivated."), without it the user can log in.
    from appli.gui.users import users
    from appli.gui.staticlistes import py_user
    from to_back.ecotaxa_cli_py.api import UsersApi

    monkeypatch.setattr(users, "API_ACCOUNT_VALIDATION", validation)
    monkeypatch.setattr(users, "API_EMAIL_VERIFICATION", True)
    monkeypatch.setattr(users, "_get_captcha", lambda: ["1.2.3.4", "x"])
    monkeypatch.setattr(users, "gvp", lambda name, default="": "Password123!")
    monkeypatch.setattr(users, "api_current_user", lambda: None)
    activate = backend.on(UsersApi, "activate_user")
    code, message, _verif, _valid = users.api_user_activate(
        7, 0, token="a-token", bot=True
    )
    assert activate.called
    assert (code, message) == (0, py_user["profilesuccess"][expected_key])
