"""
Filters of the explore page, on the samples of the map: projects, instrument and lat/lon box.
"""

import json

import pytest

from conftest import page_chrome
from fakes import make_project, model
from to_back.ecotaxa_cli_py.api import ProjectsApi, SamplesApi
from to_back.ecotaxa_cli_py.models import SampleMapPointModel

URL = "/gui/explore/map/samples/"


def sample(sampleid, projid=1, lat=10.0, lon=20.0, nb=1, projids=None):
    return model(
        SampleMapPointModel,
        sample_id=sampleid,
        lat=lat,
        lon=lon,
        nb_samples=nb,
        project_ids=projids if projids is not None else [projid],
    )


def set_projects(backend, projects):
    """Projects of the user, none among the not granted ones."""

    def search(**kw):
        return [] if kw.get("not_granted") else projects

    return backend.on(ProjectsApi, "search_projects", side_effect=search)


def get_ids(client, **args):
    rsp = client.get(URL, query_string=args)
    assert rsp.status_code == 200
    return [a_sam["id"] for a_sam in json.loads(rsp.data)]


def sent(points):
    """The request sent to the back-end."""
    return points.call_args.args[0]


@pytest.mark.parametrize(
    "args, box, precision",
    [
        ({}, (None, None, None, None), 1),
        ({"MapN": "0"}, (0, None, None, None), 1),
        ({"MapS": "-5.5", "MapE": "20"}, (None, -5.5, None, 20), 1),
        ({"MapN": "50", "MapS": "0", "MapW": "0", "MapE": "50"}, (50, 0, 0, 50), 1),
        # a small box: finer grid
        ({"MapN": "45", "MapS": "40", "MapW": "5", "MapE": "10"}, (45, 40, 5, 10), 2),
        # invalid values don't filter
        ({"MapN": "north"}, (None, None, None, None), 1),
        ({"MapN": "nan", "MapE": "inf", "MapW": ""}, (None, None, None, None), 1),
        # box across the antimeridian, small
        ({"MapN": "5", "MapS": "0", "MapW": "175", "MapE": "-178"}, (5, 0, 175, -178), 2),
        # box across the antimeridian, large
        ({"MapN": "5", "MapS": "0", "MapW": "170", "MapE": "-170"}, (5, 0, 170, -170), 1),
    ],
)
def test_lat_lon_box(user_client, backend, args, box, precision):
    points = backend.on(SamplesApi, "samples_map_points", returns=[sample(1)])
    assert get_ids(user_client, projid="1", **args) == [1]
    req = sent(points)
    assert (req["north"], req["south"], req["west"], req["east"]) == box
    assert req["precision"] == precision
    assert req["max_samples"] == 2000


def test_points_keep_counts_and_projects(user_client, backend):
    backend.on(
        SamplesApi,
        "samples_map_points",
        returns=[sample(1, lat=10, lon=20), sample(5, lat=-10.5, lon=175, nb=3, projids=[1, 2])],
    )
    rsp = user_client.get(URL, query_string={"projid": "1,2"})
    assert json.loads(rsp.data) == [
        {"id": 1, "lat": 10, "long": 20, "nb": 1, "projids": [1]},
        {"id": 5, "lat": -10.5, "long": 175, "nb": 3, "projids": [1, 2]},
    ]


def test_no_filter_searches_all_visible_projects(user_client, backend):
    search_prj = set_projects(backend, [make_project(1), make_project(2)])
    points = backend.on(SamplesApi, "samples_map_points", returns=[sample(1)])
    assert get_ids(user_client) == [1]
    assert sent(points)["project_ids"] == "1+2"
    assert "instrument_filter" not in search_prj.call_args.kwargs


def test_many_visible_projects_search_in_body(user_client, backend):
    # logged in, all public projects: the id list goes in the body, never in the URL
    set_projects(backend, [make_project(1000 + i) for i in range(400)])
    points = backend.on(SamplesApi, "samples_map_points", returns=[sample(1, projid=1000)])
    assert get_ids(user_client) == [1]
    assert sent(points)["project_ids"].count("+") == 399


def test_projects_filter_needs_no_project_search(user_client, backend):
    # an unexpected ProjectsApi call would fail the test
    points = backend.on(SamplesApi, "samples_map_points", returns=[sample(1)])
    assert get_ids(user_client, projid="3,4") == [1]
    assert sent(points)["project_ids"] == "3+4"


def test_instrument_is_compared_as_a_whole(user_client, backend):
    # the back-end matches a part of the code
    search_prj = set_projects(
        backend,
        [make_project(1, instrument="UVP6"), make_project(2, instrument="UVP6LP")],
    )
    points = backend.on(SamplesApi, "samples_map_points", returns=[sample(1)])
    assert get_ids(user_client, instrum="UVP6") == [1]
    assert sent(points)["project_ids"] == "1"
    assert search_prj.call_args.kwargs["instrument_filter"] == "UVP6"
    assert "instrument" in search_prj.call_args.kwargs["fields"]


def test_instrument_and_projects_are_crossed(user_client, backend):
    set_projects(
        backend,
        [make_project(1, instrument="UVP6"), make_project(2, instrument="UVP6")],
    )
    points = backend.on(SamplesApi, "samples_map_points", returns=[sample(1)])
    assert get_ids(user_client, instrum="UVP6", projid="2,3") == [1]
    assert sent(points)["project_ids"] == "2"


def test_instrument_without_project_returns_nothing(user_client, backend):
    # no map points call: an unexpected SamplesApi call would fail the test
    set_projects(backend, [make_project(1, instrument="Zooscan")])
    assert get_ids(user_client, instrum="UVP6") == []


def test_anonymous_page_has_the_filters(anon_client, backend):
    page_chrome(backend)
    rsp = anon_client.get("/gui/explore/")
    assert rsp.status_code == 200
    assert b'data-filters="explore-filters"' in rsp.data
    assert b'data-type="exploreproject"' in rsp.data
