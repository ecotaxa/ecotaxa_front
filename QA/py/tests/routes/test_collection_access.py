"""
Collection access: a caller who may read a collection but not administer it
(e.g. an associate user without Manage on its projects, back flag
CollectionModel.can_be_administered False) gets its about page, no Edit, no
settings/exports/tools, and the pages that change it send it back to the about page.
A manager (flag True) is unchanged.
"""

import pytest

from fakes import make_collection, populate
from to_back.ecotaxa_cli_py.api import CollectionsApi


@pytest.fixture
def reader_backend(backend):
    populate(backend)
    backend.on(
        CollectionsApi,
        "get_collection",
        returns=make_collection(1, can_be_administered=False),
    )
    return backend


def _to_about(rsp):
    assert rsp.status_code == 302, rsp.data[:300]
    assert rsp.headers["Location"].endswith("/gui/collection/about/1")


def test_reader_view_is_the_about_page(user_client, reader_backend):
    rsp = user_client.get("/gui/collection/1")
    assert rsp.status_code == 200
    html = rsp.get_data(as_text=True)
    assert 'name="save"' not in html  # not the settings form
    assert "stat-label" in html  # the about page
    # nav: About, no Settings / Erase / exports
    assert "/gui/collection/about/1" in html
    assert "/gui/collection/edit/1" not in html
    assert "/gui/collection/erase/1" not in html
    assert "DarwinCoreExport" not in html


@pytest.mark.parametrize("method", ["get", "post"])
def test_reader_cannot_edit(user_client, reader_backend, method):
    patch = reader_backend.on(CollectionsApi, "patch_collection")
    rsp = getattr(user_client, method)(
        "/gui/collection/edit/1", data={"save": "Y", "title": "Changed"}
    )
    _to_about(rsp)
    assert not patch.called


@pytest.mark.parametrize("method", ["get", "post"])
def test_reader_cannot_erase(user_client, reader_backend, method):
    erase = reader_backend.on(CollectionsApi, "erase_collection")
    _to_about(getattr(user_client, method)("/gui/collection/erase/1"))
    assert not erase.called


@pytest.mark.parametrize(
    "job_type", ["DarwinCoreExport", "GeneralExport", "BackupExport"]
)
def test_reader_cannot_export(user_client, reader_backend, job_type):
    rsp = user_client.get(
        "/gui/job/create/%s?target_type=collection&collection_id=1" % job_type
    )
    _to_about(rsp)


def test_reader_cannot_read_the_recast(user_client, reader_backend):
    rsp = user_client.get(
        "/gui/get_taxo_recast?is_collection=1&target_id=1&operation=dwca_export_emof",
        headers={"Content-Type": "application/json"},
    )
    assert rsp.status_code == 403


def test_reader_about_page(user_client, reader_backend):
    rsp = user_client.get("/gui/collection/about/1")
    assert rsp.status_code == 200
    assert "stat-label" in rsp.get_data(as_text=True)


def test_manager_view_is_the_settings_page(user_client, backend):
    populate(backend)  # make_collection(): can_be_administered=True
    rsp = user_client.get("/gui/collection/1")
    assert rsp.status_code == 200
    html = rsp.get_data(as_text=True)
    assert 'name="save"' in html
    assert "/gui/collection/edit/1" in html
    assert "/gui/collection/erase/1" in html
    assert "DarwinCoreExport" in html


@pytest.fixture
def coll_json(req_ctx):
    from appli.gui.collection import collections_list_interface_json as m

    return m


@pytest.mark.parametrize("administrable, select", [(True, {"edit"}), (False, "")])
def test_list_edit_only_for_managers(coll_json, administrable, select):
    coll = {
        "id": 1,
        "title": "C",
        "can_be_administered": administrable,
        "contact_user": None,
        "creator_users": [],
        "creator_organisations": [],
        "associate_users": [],
        "associate_organisations": [],
    }
    columns = {"select": {"select": "select", "field": "id"}}
    row = coll_json.render_for_js([coll], columns)[0]
    got = set(row[0]) if isinstance(row[0], dict) else row[0]
    assert got == select


def test_about_fragment_unchanged(user_client, reader_backend):
    # the list's about panel: the metadata only, no page around it
    rsp = user_client.get(
        "/gui/collection/about/1", headers={"X-Requested-With": "XMLHttpRequest"}
    )
    html = rsp.get_data(as_text=True)
    assert "stat-label" in html
    assert "<html" not in html and "collection-about-header" not in html
