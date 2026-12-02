"""Project & collection titles: the back-end rule (Constants.title_regexp) is checked before any API call."""

import pytest

from conftest import _client_as
from fakes import make_collection, make_min_user, make_user, model, populate
from routes.test_collection_edit import REFERER, _form as coll_form
from routes.test_project_edit import _form as prj_form
from to_back.ecotaxa_cli_py.api import CollectionsApi, OrganizationsApi, ProjectsApi, UsersApi
from to_back.ecotaxa_cli_py.models import OrganizationModel

BAD_TITLES = [" Leading space", "Trailing space ", "Tab\there", "   "]
MESSAGE = "The title must not contain tabs or leading/trailing spaces."


@pytest.fixture
def full_backend(backend):
    populate(backend)
    backend.on(UsersApi, "get_user", side_effect=lambda uid: make_min_user(id=uid, name=f"User {uid}"))
    backend.on(
        UsersApi,
        "search_user",
        returns=[make_min_user(id=42, name="Test User"), make_min_user(id=43, name="Other", email="o@example.org")],
    )
    backend.on(
        OrganizationsApi,
        "get_organizations",
        side_effect=lambda ids="": [model(OrganizationModel, id=int(ids or 3), name=f"Org {ids}", directories=None)],
    )
    return backend


@pytest.fixture
def creator_client(app, full_backend):
    # right 1: may create a project
    return _client_as(app, full_backend, make_user(id=42, roles=(1,)))


@pytest.mark.parametrize("title", BAD_TITLES)
def test_project_create_refuses_bad_title(creator_client, full_backend, title):
    # create_project is not set up: the strict fake fails the test if it is called
    rsp = creator_client.post("/gui/prj/create", data={"save": "Y", "title": title, "instrument": "UVP6"})
    assert rsp.status_code == 200
    assert MESSAGE in rsp.get_data(as_text=True)


@pytest.mark.parametrize("title", BAD_TITLES)
def test_project_edit_refuses_bad_title(user_client, full_backend, title):
    update = full_backend.on(ProjectsApi, "update_project")
    rsp = user_client.post("/gui/prj/edit/1", data=prj_form(title=title))
    assert rsp.status_code == 200
    assert MESSAGE in rsp.get_data(as_text=True)
    update.assert_not_called()


def test_project_edit_accepts_inner_spaces(user_client, full_backend):
    update = full_backend.on(ProjectsApi, "update_project")
    rsp = user_client.post("/gui/prj/edit/1", data=prj_form(title="A  title with spaces"))
    assert rsp.status_code == 302
    assert update.call_args.kwargs["project_model"].title == "A  title with spaces"


@pytest.mark.parametrize("title", BAD_TITLES)
def test_collection_create_refuses_bad_title(user_client, full_backend, title):
    # create_collection is not set up: the strict fake fails the test if it is called
    rsp = user_client.post("/gui/collection/create", data={"save": "Y", "title": title, "project_ids[]": ["1"]})
    assert rsp.status_code == 200
    if title.strip() != "":
        assert MESSAGE in rsp.get_data(as_text=True)


@pytest.mark.parametrize("title", BAD_TITLES)
def test_collection_edit_refuses_bad_title(user_client, full_backend, title):
    patch = full_backend.on(CollectionsApi, "patch_collection")
    rsp = user_client.post("/gui/collection/edit/1", data=coll_form(title=title), headers=REFERER)
    assert rsp.status_code == 200
    assert MESSAGE in rsp.get_data(as_text=True)
    patch.assert_not_called()


def test_published_collection_ignores_posted_title(user_client, full_backend):
    published = make_collection(1)
    published.external_id = "10.1234/doi"
    full_backend.on(CollectionsApi, "get_collection", returns=published)
    patch = full_backend.on(CollectionsApi, "patch_collection")
    user_client.post("/gui/collection/edit/1", data=coll_form(title="Bad\ttitle"), headers=REFERER)
    assert patch.call_args.kwargs["collection_req"].title == "My collection"


@pytest.mark.parametrize("url", ["/gui/prj/edit/1", "/gui/collection/edit/1"])
def test_title_input_has_back_pattern(user_client, full_backend, url):
    html = user_client.get(url).get_data(as_text=True)
    assert 'pattern="^(?:[^\\t ](?:[^\\t]*[^\\t ])?)?$"' in html
