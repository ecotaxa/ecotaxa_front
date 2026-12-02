#
# Data which is not supposed to change during back-end run
#
from urllib import parse
from typing import List, Optional
from appli.utils import ApiClient
from to_back.ecotaxa_cli_py import MiscApi, Constants
from flask import request


def get_app_manager_mail(request, subject=""):
    with ApiClient(MiscApi, request) as api:
        consts: Constants = api.used_constants()
    mgr_coords = consts.app_manager
    if mgr_coords[0] and mgr_coords[1]:
        if subject:
            subject = "?" + parse.urlencode({"subject": subject}).replace("+", "%20")
        return "<a href='mailto:{1}{2}'>{0} ({1})</a>".format(
            mgr_coords[0], mgr_coords[1], subject
        )
    return ""


def get_country_names(request) -> List[str]:
    with ApiClient(MiscApi, request) as api:
        consts: Constants = api.used_constants()
        return consts.countries


def get_back_constants(_type):
    from flask import current_app

    if not "API_" + _type + "_CONSTANTS" in current_app.config:
        with ApiClient(MiscApi, request) as api:
            consts: Constants = api.used_constants()
        if _type == "USER":
            current_app.config["API_" + _type + "_CONSTANTS"] = (
                consts.user_status,
                consts.user_type,
                consts.password_regexp,
                consts.email_verification,
                consts.account_validation,
                consts.short_token_age,
                consts.profile_token_age,
                consts.recaptchaid,
                consts.openid_configured,
            )
        elif _type == "ACCESS":
            current_app.config["API_" + _type + "_CONSTANTS"] = consts.access
        elif _type == "LICENSE":
            current_app.config["API_" + _type + "_CONSTANTS"] = (consts.license_texts,)
        elif _type == "MANAGER":
            current_app.config["API_" + _type + "_CONSTANTS"] = consts.app_manager
        elif _type == "PEOPLEORG":
            current_app.config["API_" + _type + "_CONSTANTS"] = (
                consts.people_organization_directories
            )
        elif _type == "FORMULAE":
            current_app.config["API_" + _type + "_CONSTANTS"] = consts.formulae
        elif _type == "DEFAULT_ACCESS":
            current_app.config["API_" + _type + "_CONSTANTS"] = (
                consts.default_project_access
            )
        elif _type == "MAX_UPLOAD_SIZE":
            current_app.config["API_" + _type + "_CONSTANTS"] = consts.max_upload_size
        elif _type == "TIME_TO_LIVE":
            current_app.config["API_" + _type + "_CONSTANTS"] = consts.time_to_live
        elif _type == "ALL_IN_ONE":
            current_app.config["API_" + _type + "_CONSTANTS"] = consts.all_in_one
        elif _type == "TAXOSERVER_URL":
            current_app.config["API_" + _type + "_CONSTANTS"] = consts.taxoserver_url
        elif _type == "RECAST_OPERATION":
            current_app.config["API_" + _type + "_CONSTANTS"] = consts.recast_operation
        elif _type == "ACCEPTED_MIME_TYPES":
            current_app.config["API_" + _type + "_CONSTANTS"] = (
                consts.accepted_mime_types
            )

        elif _type == "ARCHIVE_EXTENSIONS":
            current_app.config["API_" + _type + "_CONSTANTS"] = (
                consts.archive_extensions
            )
        elif _type == "TITLE_REGEXP":
            current_app.config["API_" + _type + "_CONSTANTS"] = consts.title_regexp
    return current_app.config["API_" + _type + "_CONSTANTS"]


def get_user_constants() -> tuple:

    return get_back_constants("USER")


def api_title_regexp() -> str:
    # Project & collection title rule, shared by the back (also an HTML input pattern)
    return get_back_constants("TITLE_REGEXP")


def is_valid_title(title: Optional[str]) -> bool:
    import re

    return title is not None and re.fullmatch(api_title_regexp(), title) is not None


def bytes_to_human_readable(num, suffix="B"):
    for unit in ["", "K", "M", "G", "T", "P", "E", "Z"]:
        if abs(num) < 1024.0:
            return f"{num:3.1f}{unit}{suffix}"
        num /= 1024.0
    return f"{num:.1f}Yi{suffix}"
