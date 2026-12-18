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


def sample(sampleid, projid=1, lat=10.0, lon=20.0, nb=1, projids=None, own=0, name=None, drawn=None):
    return model(
        SampleMapPointModel,
        sample_id=sampleid,
        lat=lat,
        lon=lon,
        nb_samples=nb,
        nb_own=own,
        project_ids=projids if projids is not None else [projid],
        orig_id=name,
        random_samples=drawn,
    )


def set_projects(backend, projects):
    """Projects of the user, none among the not granted ones."""

    def search(**kw):
        return [] if kw.get("not_granted") else projects

    return backend.on(ProjectsApi, "search_projects", side_effect=search)


@pytest.fixture(autouse=True)
def no_projects(backend):
    """Logged in, the user's projects are searched for their samples counted apart: none by default."""
    set_projects(backend, [])


def get_ids(client, **args):
    rsp = client.get(URL, query_string=args)
    assert rsp.status_code == 200
    return [a_sam["id"] for a_sam in json.loads(rsp.data)]


def sent(points):
    """The request sent to the back-end."""
    return points.call_args.args[0]


@pytest.mark.parametrize(
    "args, box",
    [
        ({}, (None, None, None, None)),
        ({"MapN": "0"}, (0, None, None, None)),
        ({"MapS": "-5.5", "MapE": "20"}, (None, -5.5, None, 20)),
        ({"MapN": "50", "MapS": "0", "MapW": "0", "MapE": "50"}, (50, 0, 0, 50)),
        # invalid values don't filter
        ({"MapN": "north"}, (None, None, None, None)),
        ({"MapN": "nan", "MapE": "inf", "MapW": ""}, (None, None, None, None)),
        # box across the antimeridian
        ({"MapN": "5", "MapS": "0", "MapW": "170", "MapE": "-170"}, (5, 0, 170, -170)),
        # the zone on screen alone
        ({"ViewN": "40", "ViewS": "-40", "ViewW": "-60", "ViewE": "60"}, (40, -40, -60, 60)),
        # filters and zone on screen: the most restrictive bound wins
        (
            {"MapN": "30", "MapS": "-50", "MapW": "-10", "ViewN": "40", "ViewS": "-40", "ViewW": "-60", "ViewE": "60"},
            (30, -40, -10, 60),
        ),
        # filters across the antimeridian, zone on one side of it
        ({"MapW": "170", "MapE": "-170", "ViewW": "100", "ViewE": "175"}, (None, None, 170, 175)),
        ({"MapW": "170", "MapE": "-170", "ViewW": "-175", "ViewE": "0"}, (None, None, -175, -170)),
        # both across it
        ({"MapW": "170", "MapE": "-170", "ViewW": "160", "ViewE": "-175"}, (None, None, 170, -175)),
        # zone on both sides of filters across it
        ({"MapW": "170", "MapE": "-170", "ViewW": "-175", "ViewE": "175"}, (None, None, 170, -170)),
    ],
)
def test_lat_lon_box(user_client, backend, args, box):
    points = backend.on(SamplesApi, "samples_map_points", returns=[sample(1)])
    assert get_ids(user_client, projid="1", **args) == [1]
    req = sent(points)
    assert (req["north"], req["south"], req["west"], req["east"]) == box
    # grouped beyond 2 samples, positions to the back-end default precision when not asked
    assert req["max_samples"] == 2
    assert "geographic_precision" not in req


@pytest.mark.parametrize(
    "args",
    [
        {"MapN": "0", "ViewS": "10"},
        {"MapS": "20", "MapN": "10"},
        {"MapW": "0", "MapE": "50", "ViewW": "60", "ViewE": "100"},
        {"MapW": "170", "MapE": "-170", "ViewW": "0", "ViewE": "100"},
    ],
)
def test_disjoint_boxes_return_nothing(user_client, backend, args):
    # no map points call: an unexpected SamplesApi call would fail the test
    assert get_ids(user_client, projid="1", **args) == []


@pytest.mark.parametrize(
    "value, expected",
    [("", None), ("abc", None), ("0", None), ("-1", None), ("inf", None), ("1.40625", 1.40625), ("400", 180.0)],
)
def test_cell_size(user_client, backend, value, expected):
    points = backend.on(SamplesApi, "samples_map_points", returns=[])
    get_ids(user_client, projid="1", cell_size=value)
    # none: the back-end default
    assert sent(points).get("cell_size") == expected


@pytest.mark.parametrize(
    "value, expected",
    [("", None), ("abc", None), ("inf", None), ("0", 0.001), ("0.0001", 0.001), ("0.01", 0.01), ("1", 1.0),
     ("50", 10.0)],
)
def test_geographic_precision(user_client, backend, value, expected):
    points = backend.on(SamplesApi, "samples_map_points", returns=[])
    get_ids(user_client, projid="1", geographic_precision=value)
    # from the zoom of the map, bounded as the back-end does; none: the back-end default
    assert sent(points).get("geographic_precision") == expected


def test_points_keep_counts_and_projects(user_client, backend):
    backend.on(
        SamplesApi,
        "samples_map_points",
        returns=[
            sample(1, lat=10, lon=20, name="st12_d50"),
            sample(5, lat=-10.5, lon=175, nb=3, projids=[1, 2], own=2),
        ],
    )
    rsp = user_client.get(URL, query_string={"projid": "1,2"})
    # a single sample has its name, a group none
    assert json.loads(rsp.data) == [
        {"id": 1, "lat": 10, "long": 20, "nb": 1, "own": 0, "projids": [1], "name": "st12_d50"},
        {"id": 5, "lat": -10.5, "long": 175, "nb": 3, "own": 2, "projids": [1, 2], "name": None},
    ]


def test_pile_has_its_drawn_samples(user_client, backend):
    points = backend.on(
        SamplesApi,
        "samples_map_points",
        returns=[
            sample(
                5, nb=3, projids=[1, 2], own=1,
                drawn=[sample(5, projid=1, own=1, name="a"), sample(7, projid=2, name="b")],
            ),
        ],
    )
    rsp = user_client.get(URL, query_string={"projid": "1,2"})
    # the samples at the same position are grouped by the back-end, some of them drawn to spread the pile
    assert sent(points)["group"] is True
    assert json.loads(rsp.data) == [
        {
            "id": 5, "lat": 10.0, "long": 20.0, "nb": 3, "own": 1, "projids": [1, 2], "name": None,
            "drawn": [
                {"id": 5, "lat": 10.0, "long": 20.0, "nb": 1, "own": 1, "projids": [1], "name": "a"},
                {"id": 7, "lat": 10.0, "long": 20.0, "nb": 1, "own": 0, "projids": [2], "name": "b"},
            ],
        }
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


def test_projects_filter_needs_no_project_search(anon_client, backend):
    # anonymous: no project search, no own samples
    search_prj = backend.api(ProjectsApi).search_projects
    search_prj.side_effect = None
    search_prj.reset_mock()
    points = backend.on(SamplesApi, "samples_map_points", returns=[sample(1)])
    assert get_ids(anon_client, projid="3,4") == [1]
    assert sent(points)["project_ids"] == "3+4"
    assert "own_project_ids" not in sent(points)
    search_prj.assert_not_called()


def test_projects_filter_searches_only_the_granted_projects(user_client, backend):
    # logged in: one search, of the granted projects, for the own samples
    search_prj = set_projects(backend, [make_project(3), make_project(7)])
    points = backend.on(SamplesApi, "samples_map_points", returns=[sample(1)])
    assert get_ids(user_client, projid="3,4") == [1]
    assert sent(points)["project_ids"] == "3+4"
    assert sent(points)["own_project_ids"] == "3"
    assert search_prj.call_count == 1
    assert not search_prj.call_args.kwargs.get("not_granted")


def test_own_projects_are_the_granted_readable_ones(user_client, backend):
    def search(**kw):
        if kw.get("not_granted"):
            return [make_project(2), make_project(3)]
        return [make_project(1), make_project(4)]

    backend.on(ProjectsApi, "search_projects", side_effect=search)
    points = backend.on(SamplesApi, "samples_map_points", returns=[sample(1)])
    get_ids(user_client)
    assert sent(points)["project_ids"] == "1+4+2+3"
    assert sent(points)["own_project_ids"] == "1+4"


def test_own_projects_of_an_admin_are_those_with_a_privilege(admin_client, backend):
    # an app admin is granted every project: only those where they are a member (id 1) are theirs
    from fakes import make_min_user

    admin = make_min_user(id=1)
    projects = [
        make_project(1, managers=[admin]),
        make_project(2, managers=[], viewers=[admin]),
        make_project(3, annotators=[admin]),
        make_project(4),
    ]

    def search(**kw):
        return [] if kw.get("not_granted") else projects

    backend.on(ProjectsApi, "search_projects", side_effect=search)
    points = backend.on(SamplesApi, "samples_map_points", returns=[sample(1)])
    get_ids(admin_client)
    assert sent(points)["project_ids"] == "1+2+3+4"
    assert sent(points)["own_project_ids"] == "1+2+3"


def test_no_own_projects_for_anonymous_users(anon_client, backend):
    # anonymous users get the open projects from both searches
    set_projects(backend, [make_project(1, access="2")])
    points = backend.on(SamplesApi, "samples_map_points", returns=[sample(1)])
    get_ids(anon_client)
    assert "own_project_ids" not in sent(points)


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


def test_samples_of_a_group_one_by_one(user_client, backend):
    # a clicked group: its cell, every sample up to the back-end limit
    points = backend.on(SamplesApi, "samples_map_points", returns=[sample(1)])
    get_ids(user_client, projid="1", single="1", ViewN="45", ViewS="33.75", ViewW="0", ViewE="11.25")
    req = sent(points)
    assert req["max_samples"] == 20000
    assert (req["north"], req["south"], req["west"], req["east"]) == (45, 33.75, 0, 11.25)
    get_ids(user_client, projid="1")
    assert sent(points)["max_samples"] == 2


def test_project_lists_are_kept_a_short_time(app, user_client, backend, monkeypatch):
    # out of tests, a zoom or pan of the map doesn't search the projects again
    from appli.gui.explore import main as explore

    monkeypatch.setattr(app, "testing", False)
    monkeypatch.setattr(explore, "_projects_cache", {})
    search_prj = set_projects(backend, [make_project(1)])
    backend.on(SamplesApi, "samples_map_points", returns=[sample(1)])
    get_ids(user_client, cell_size="22.5")
    get_ids(user_client, cell_size="11.25", ViewN="40")
    # granted and not granted, once
    assert search_prj.call_count == 2
    # expired: searched again
    monkeypatch.setattr(explore, "PROJECTS_CACHE_SECONDS", 0)
    get_ids(user_client, cell_size="11.25")
    assert search_prj.call_count == 4
