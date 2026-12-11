import re

from flask import request, render_template
from werkzeug.exceptions import NotFound
from typing import Union, Dict, Optional, Any
from appli import gvp, gvg
from appli.utils import ApiClient
from to_back.ecotaxa_cli_py import ApiException, OrganizationsApi, OrganizationModel
from appli.gui.users.users import make_person_response
from appli.gui.staticlistes import py_user
from appli.gui.guests.guests import ACCOUNT_CREATE, ACCOUNT_EDIT, check_is_guests_admin

ORGANIZATION_FIELDS = ["name", "edmo", "ror"]
# Organization directories are comma-separated "<directory>:<code>", e.g. "edmo:1278,ror:02en5vm52"
DIRECTORIES_SEP = ","
EDMO_PREFIX = "edmo:"
ROR_PREFIX = "ror:"
# A ROR id, e.g. 02en5vm52: a 0, 6 characters, a 2-digit checksum
ROR_ID_RE = re.compile(r"^0[a-z0-9]{6}[0-9]{2}$")


def directory_code(directories: Optional[str], prefix: str) -> str:
    """The code of the directory with this prefix, e.g. "edmo:", in directories, empty if none"""
    for an_entry in (directories or "").split(DIRECTORIES_SEP):
        an_entry = an_entry.strip()
        if an_entry.startswith(prefix):
            return an_entry[len(prefix) :]
    return ""


def directories_with(
    directories: Optional[str], prefix: str, code: str
) -> Optional[str]:
    """Directories with the reference of the directory with this prefix replaced, added or
    removed if no code, others kept. EDMO comes first, then ROR."""
    entries = [
        an_entry.strip()
        for an_entry in (directories or "").split(DIRECTORIES_SEP)
        if an_entry.strip() and not an_entry.strip().startswith(prefix)
    ]
    if code != "":
        pos = 1 if entries and entries[0].startswith(EDMO_PREFIX) else 0
        entries.insert(pos, prefix + code)
    return DIRECTORIES_SEP.join(entries) if entries else None


def edmo_code(directories: Optional[str]) -> str:
    """The EDMO code in directories, empty if none"""
    return directory_code(directories, EDMO_PREFIX)


def directories_with_edmo(directories: Optional[str], code: str) -> Optional[str]:
    """Directories with the EDMO reference replaced, added or removed if no code, others kept"""
    return directories_with(directories, EDMO_PREFIX, code)


def ror_code(directories: Optional[str]) -> str:
    """The ROR id in directories, empty if none"""
    return directory_code(directories, ROR_PREFIX)


def directories_with_ror(directories: Optional[str], code: str) -> Optional[str]:
    """Directories with the ROR reference replaced, added or removed if no code, others kept"""
    return directories_with(directories, ROR_PREFIX, code)


def directories_with_codes(
    directories: Optional[str], edmo: str, ror: Optional[str]
) -> Optional[str]:
    """Directories with the EDMO and ROR references set from the form, others kept.
    ror None: not in the form, the present ROR reference is kept."""
    ret = directories_with_edmo(directories, edmo)
    if ror is None:
        return ret
    return directories_with_ror(ret, ror)


def organization_create():
    return organization_account(id=-1, action=ACCOUNT_CREATE)


def organization_edit(id: int) -> tuple:
    return organization_account(id, action=ACCOUNT_EDIT)


def api_get_organization(id: int) -> Union[OrganizationModel, tuple, None]:
    try:
        with ApiClient(OrganizationsApi, request) as api:
            if isinstance(id, int) and id != -1:
                if check_is_guests_admin():
                    organization = api.get_organizations(ids=str(id))
                    if len(organization):
                        return organization[0]
    except ApiException as ae:
        return make_person_response(None, "", ae, "organization")
    return None


def api_organization_create(posted: dict) -> tuple:
    new_org = OrganizationModel(**posted)
    # an unlogged user creating an account has the token received by email
    token = gvg("token", "").strip() or None
    with ApiClient(OrganizationsApi, request) as api:
        try:
            organization = api.create_organization(
                organization_model=new_org, token=token
            )
            if organization is None:
                return make_person_response(
                    1, py_user["profileerror"]["create"], None, "organization"
                )
            else:
                message = py_user["profilesuccess"]["create"]
            return make_person_response(
                0,
                message,
                None,
                "organization",
                {"id": organization, "name": new_org.name},
            )
        except ApiException as ae:
            return make_person_response(None, "", ae, "organization")


def organization_account(id: int, action: Optional[str] = None) -> tuple:
    if action is not None:
        if not isinstance(id, int):
            return make_person_response(
                None, py_user["invaliddata"], None, "organization"
            )

    # TODO isfrom manager or admin
    fields = ["name"]
    posted: Dict = {}
    posted.update({a_field: gvp(a_field).strip() for a_field in fields})
    posted["id"] = id
    code = gvp("edmo", "").strip()
    # None when the form has no ROR field: the present ROR reference is kept
    ror: Optional[str] = (
        gvp("ror").strip().lower() if "ror" in request.form else None
    )
    if (code != "" and not code.isdigit()) or (
        ror and ROR_ID_RE.match(ror) is None
    ):
        return make_person_response(1, py_user["invaliddata"], None, "organization")
    if action == ACCOUNT_EDIT:
        if id == -1:
            return 1, "noorgname"
        else:
            # Keep the other directories, e.g. ORCID
            current = api_get_organization(id)
            if isinstance(current, tuple):
                # API error response
                return current
            if current is None:
                # do not update, the other directories would be lost
                return make_person_response(
                    1, py_user["notfound"], None, "organization"
                )
            posted["directories"] = directories_with_codes(
                current.directories, code, ror
            )
            api_organization = OrganizationModel(**posted).to_dict()
        with ApiClient(OrganizationsApi, request) as api:
            try:
                id = api.update_organization(
                    organization_id=id, organization_model=api_organization
                )
            except ApiException as ae:
                return make_person_response(None, "", ae, "organization")
        if id == -1:
            return make_person_response(1, py_user["notmodified"], None, "organization")
        else:
            message = py_user["profilesuccess"]["update"]
            return make_person_response(
                0, message, None, "organization", {"id": id, "name": posted["name"]}
            )
    elif action == ACCOUNT_CREATE:
        if id != -1:
            return make_person_response(
                1,
                py_user["errusrid"],
                None,
                "organization",
                {"id": id, "name": posted["name"]},
            )
        else:
            # The back end completes name and code from EDMO, else from ROR, when it finds the organization there
            posted["directories"] = directories_with_codes(None, code, ror)
            response = api_organization_create(posted)
            return response
    else:
        return make_person_response(
            1,
            py_user["usernoaction"],
            None,
            "organization",
            {"id": id, "name": posted["name"]},
        )


def account_page(action: str, id: int, template: str, partial: bool = False) -> str:
    if action != ACCOUNT_CREATE and not isinstance(id, int):
        raise NotFound()
    organization: Union[Dict[str, Any], OrganizationModel, tuple, None]
    if action == ACCOUNT_CREATE:
        organization = {"id": -1}
    else:
        organization = api_get_organization(id)
        if organization is None:
            raise NotFound(description=py_user["notfound"])
    return render_template(
        template,
        organization=organization,
        edmo=edmo_code(getattr(organization, "directories", None)),
        ror=ror_code(getattr(organization, "directories", None)),
        createaccount=(action == ACCOUNT_CREATE),
        partial=partial,
    )
