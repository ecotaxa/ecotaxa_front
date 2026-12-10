#
# Manage users exclusively on the back-end.
#
from typing import List
import json
from datetime import timedelta
from flask import request, abort, flash
from flask_login import login_user, current_user
from appli.utils import ApiClient
from to_back.ecotaxa_cli_py import (
    UserModelWithRights,
    LoginReq,
    TokenRsp,
    RefreshReq,
    ApiException,
    MinUserModel,
)
from to_back.ecotaxa_cli_py.api import UsersApi, AuthentificationApi
from appli.constants import (
    AdministratorLabel,
    UserAdministratorLabel,
    API_GLOBAL_ROLES,
)
from appli.back_config import get_user_constants
from functools import wraps


class AdministratorRole:
    name: str = AdministratorLabel


class UserAdministratorRole:
    name: str = UserAdministratorLabel


class ApiUserWrapper(object):
    def __init__(self, api_user):
        if api_user is not None:
            self.api_user: UserModelWithRights = api_user
            self.password = "?"

    @property
    def is_authenticated(self) -> bool:
        return self.api_user.id > 0

    @property
    def is_active(self) -> bool:
        return self.api_user.status == 1  # ApiUserStatus["active"]

    @property
    def is_anonymous(self) -> bool:
        return False

    def get_id(self) -> int:
        return self.api_user.id

    def get_mail_status(self) -> bool:
        return self.api_user.mail_status

    def get_orcid(self) -> str:
        return self.api_user.orcid

    def has_role(self, rolename: str) -> bool:
        rolebynames = {lbl: int(num) for num, lbl in API_GLOBAL_ROLES.items()}
        if rolename in rolebynames:
            role = rolebynames[rolename]
            if role in self.api_user.can_do:
                return True
        return False

    @property
    def can_do(self) -> list:
        return self.api_user.can_do

    @property
    def roles(self) -> List:
        roles = []
        for rolevalue, rolename in API_GLOBAL_ROLES.items():
            if rolevalue in self.api_user.can_do:
                roles.append(rolename)
        return roles

    @property
    def is_admin(self) -> bool:
        if self.has_role(AdministratorLabel) or self.has_role(UserAdministratorLabel):
            return True
        return False

    @property
    def is_app_admin(self) -> bool:
        if self.has_role(AdministratorLabel):
            return True
        return False

    @property
    def is_users_admin(self) -> bool:
        if self.has_role(UserAdministratorLabel):
            return True
        return False

    @property
    def fs_uniquifier(self) -> int:
        return self.id

    @fs_uniquifier.setter
    def fs_uniquifier(self, value):
        self.id = value

    def __getattr__(self, item):
        if item == "active":
            return self.is_active
        elif item == "last_used_projects" or item == "can_do":
            if hasattr(self.api_user, item):
                return self.api_user.last_used_projects
            return []
        elif hasattr(self.api_user, item):
            return getattr(self.api_user, item)
        return None


anon_user = MinUserModel(id=-1, email="", name="Anonymous", organisation="")


def user_from_api(user_id):
    (
        ApiUserStatus,
        ApiUserType,
        API_PASSWORD_REGEXP,
        API_EMAIL_VERIFICATION,
        API_ACCOUNT_VALIDATION,
        SHORT_TOKEN_AGE,
        PROFILE_TOKEN_AGE,
        RECAPTCHAID,
        OPENID_CONFIGURED
    ) = get_user_constants()
    try:
        with ApiClient(UsersApi, request) as api:
            curr_user: UserModelWithRights = api.show_current_user()
        if curr_user != None and (
            str(user_id) != str(curr_user.id)
            or curr_user.status != ApiUserStatus["active"]
        ):
            curr_user = anon_user
    except ApiException:
        curr_user = anon_user
    curr_user = ApiUserWrapper(curr_user)
    return curr_user


def login_validate(email: str, password: str, remember: bool = False):
    """
    Validate using back-end call
    """
    # Go to back-end

    (
        ApiUserStatus,
        ApiUserType,
        API_PASSWORD_REGEXP,
        API_EMAIL_VERIFICATION,
        API_ACCOUNT_VALIDATION,
        SHORT_TOKEN_AGE,
        PROFILE_TOKEN_AGE,
        RECAPTCHAID,
        OPENID_CONFIGURED
    ) = get_user_constants()
    try:
        with ApiClient(AuthentificationApi, "") as api:
            try:
                rsp: TokenRsp = api.token(email, password)
                token: str = rsp.access_token
                # GUI session lives in the Flask cookie, free the refresh token at once
                try:
                    api.revoke_token(RefreshReq(refresh_token=rsp.refresh_token))
                except ApiException:
                    pass
            except ApiException as ae:
                if ae.status not in (404, 405):
                    raise
                # Deprecated: back-end without /token
                token = api.login(LoginReq(username=email, password=password))
        with ApiClient(UsersApi, token) as api:
            curr_user: UserModelWithRights = api.show_current_user()
    except ApiException as ae:
        from appli.gui.staticlistes import py_user

        if ae.status == 401 and "detail" in ae.body:
            userdata = json.loads(ae.body)["detail"][0]
            if (
                API_ACCOUNT_VALIDATION == True or API_EMAIL_VERIFICATION == True
            ) and isinstance(userdata, dict):
                if "verification_mail_sent" in userdata:
                    # account deactivated until its email is verified
                    if userdata["verification_mail_sent"]:
                        flash(py_user["statusnotauthorized"]["mailsent"], "warning")
                    else:
                        flash(py_user["statusnotauthorized"]["mailrecent"], "warning")
                    return False, None
                if int(userdata["status"]) == ApiUserStatus["pending"]:
                    return True, userdata
                elif str(userdata["status"]) in py_user["statusnotauthorized"]:
                    if (
                        int(userdata["status"]) == ApiUserStatus["inactive"]
                        and userdata["mail_status"] == False
                    ):
                        flash(py_user["statusnotauthorized"]["waiting"], "warning")
                    else:
                        flash(py_user["statusnotauthorized"]["0"], "warning")
                        return False, userdata
                else:
                    flash(py_user["not_authorized"], "error")
        else:
            flash(py_user["invalidpassword"], "error")
        return False, None
    # TODO LOGIN_DURATION
    LOGIN_DURATION = timedelta(days=30)
    ret = login_user(
        ApiUserWrapper(curr_user),
        remember=remember,
        duration=LOGIN_DURATION,
    )
    return ret, None


def gui_roles_accepted(*roles):
    def wrapper(fn):
        @wraps(fn)
        def decorated_view(*args, **kwargs):
            norole = True
            if current_user.is_authenticated:
                for role in roles:
                    if current_user.has_role(role):
                        norole = False
                        break
            if norole:
                abort(403)
            return fn(*args, **kwargs)

        return decorated_view

    return wrapper
