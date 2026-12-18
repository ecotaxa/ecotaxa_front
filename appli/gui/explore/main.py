# -*- coding: utf-8 -*-
# Explore page, v2: public map of the samples, with the selected samples below it
import json
import math
import time
from typing import List, Dict, Any, Optional, Tuple, Mapping, Set

from flask import Response, render_template, request
from flask_babel import _
from flask_login import current_user

from appli import app, gvg, gvp
from appli.gui.commontools import alert_box
from appli.gui.project.projects_list import projects_access
from appli.gui.project.projects_list_interface_json import (
    project_table_columns,
    render_for_js,
    render_samples_stats,
)
from appli.utils import ApiClient, can_read_visible_project
from to_back.ecotaxa_cli_py import ApiException
from to_back.ecotaxa_cli_py.api import ProjectsApi, ObjectsApi, SamplesApi
from to_back.ecotaxa_cli_py.models import (
    ObjectSetQueryRsp,
    ProjectModel,
    SampleMapPointModel,
    SampleModel,
    SampleTaxoStatsModel,
)

IMAGE_FIELDS = [
    "obj.objid",
    "obj.imgcount",
    "img.file_name",
    "img.width",
    "img.height",
    "img.thumb_file_name",
    "img.thumb_width",
    "txo.display_name",
]


@app.route("/gui/explore/")
def gui_explore():
    # Map of the samples, the selected samples are displayed below it
    return render_template("v2/explore/index.html")


# the project lists of the map, by user and filters: each zoom or pan of the map asks for its samples, the project
# searches cost far more than the samples query. Kept a short time, for new rights or projects to show soon
PROJECTS_CACHE_SECONDS = 120
_projects_cache: Dict[Tuple, Tuple[float, Tuple[List[ProjectModel], List[ProjectModel]]]] = {}


def _cached_granted_and_other_projects(
    instrument_filter: str = "", fields: str = "projid,title,access", others: bool = True
) -> Tuple[List[ProjectModel], List[ProjectModel]]:
    """_granted_and_other_projects, kept PROJECTS_CACHE_SECONDS for the user, not in tests."""
    if app.testing:
        return _granted_and_other_projects(instrument_filter, fields, others)
    user = current_user.id if current_user.is_authenticated else None
    key = (user, instrument_filter, fields, others)
    now = time.monotonic()
    cached = _projects_cache.get(key)
    if cached is not None and now - cached[0] < PROJECTS_CACHE_SECONDS:
        return cached[1]
    found = _granted_and_other_projects(instrument_filter, fields, others)
    # the expired entries go, the cache stays small
    for a_key in [k for k, (when, _) in _projects_cache.items() if now - when >= PROJECTS_CACHE_SECONDS]:
        del _projects_cache[a_key]
    _projects_cache[key] = (now, found)
    return found


def _granted_and_other_projects(
    instrument_filter: str = "", fields: str = "projid,title,access", others: bool = True
) -> Tuple[List[ProjectModel], List[ProjectModel]]:
    """The visible projects with only the given fields: the granted ones and, unless others is False, the other ones.
    An anonymous user gets the same projects from both searches."""
    with ApiClient(ProjectsApi, request) as api:
        try:
            filters = {}
            if instrument_filter:
                # the back-end matches a part of the instrument code, callers can compare the whole one
                fields += ",instrument"
                filters["instrument_filter"] = instrument_filter
            projects: List[ProjectModel] = api.search_projects(
                title_filter="%", fields=fields, **filters
            )
            otherprojects: List[ProjectModel] = (
                api.search_projects(
                    title_filter="%", not_granted=True, fields=fields, **filters
                )
                if others
                else []
            )
        except ApiException:
            return [], []
    return (
        [prj for prj in projects if prj.access != "0"],
        [prj for prj in otherprojects if prj.access != "0"],
    )


def _own_projects(granted: List[ProjectModel]) -> Set[int]:
    """The projects of the user among the granted ones: those where the user has a privilege. An app admin is granted
    every project, only those where they are a member count, as in the projects list (projects_access)."""
    if not current_user.is_app_admin:
        return {a_proj.projid for a_proj in granted}
    from appli.gui.project.projects_list import projects_access

    members, _others = _cached_granted_and_other_projects(
        fields="projid,access,managers,annotators,viewers", others=False
    )
    # the API answers are boosted models: their to_dict is shallow, and fails on the fields not asked for
    by_right = projects_access(
        [
            {
                "projid": a_proj.projid,
                **{
                    right: [{"id": a_user.id} for a_user in getattr(a_proj, right, None) or []]
                    for right in ("managers", "annotators", "viewers")
                },
            }
            for a_proj in members
        ]
    )
    return {a_projid for projids in by_right.values() for a_projid in projids} & {
        a_proj.projid for a_proj in granted
    }


def _visible_projects(
    instrument_filter: str = "", fields: str = "projid,title,access"
) -> List[ProjectModel]:
    """The visible projects, granted or not, with only the given fields."""
    granted, others = _granted_and_other_projects(instrument_filter, fields)
    return granted + others


def _map_bounds(args: Mapping[str, str], prefix: str = "Map") -> Dict[str, float]:
    """
    The usable bounds among <prefix>N, S, W and E, keyed N, S, W, E: a missing or invalid one doesn't filter.
    """
    bounds = {}
    for side in "NSWE":
        try:
            value = float(args.get(prefix + side, ""))
        except ValueError:
            continue
        if math.isfinite(value):
            bounds[side] = value
    return bounds


def _lon_intervals(bounds: Dict[str, float]) -> List[Tuple[float, float]]:
    """The longitudes of the bounds as intervals in [-180, 180], two of them across the antimeridian."""
    west, east = bounds.get("W", -180.0), bounds.get("E", 180.0)
    if west > east:
        return [(west, 180.0), (-180.0, east)]
    return [(west, east)]


def _intersect_bounds(
    first: Dict[str, float], second: Dict[str, float]
) -> Optional[Dict[str, float]]:
    """
    The box inside both, the most restrictive bound wins, None if they don't overlap.
    A missing side doesn't limit. West greater than East is a box across the antimeridian.
    """
    box: Dict[str, float] = {}
    norths = [b["N"] for b in (first, second) if "N" in b]
    souths = [b["S"] for b in (first, second) if "S" in b]
    if norths:
        box["N"] = min(norths)
    if souths:
        box["S"] = max(souths)
    if "N" in box and "S" in box and box["S"] > box["N"]:
        return None
    pieces = sorted(
        (max(a1, a2), min(b1, b2))
        for a1, b1 in _lon_intervals(first)
        for a2, b2 in _lon_intervals(second)
        if max(a1, a2) <= min(b1, b2)
    )
    if not pieces:
        return None
    if len(pieces) == 1:
        west, east = pieces[0]
        if west > -180:
            box["W"] = west
        if east < 180:
            box["E"] = east
    else:
        # one of the boxes crosses the antimeridian: the box across it from the eastern piece to the western one
        box["W"], box["E"] = pieces[-1][0], pieces[0][1]
    return box


# up to this number of samples on the map, every sample is a point, else they are grouped
MAP_MAX_SAMPLES = 2
# bounds of the precision of the positions accepted by the back-end, in degrees: the grouping cells are never
# finer than it
MIN_GEO_PRECISION = 0.001
MAX_GEO_PRECISION = 10.0
# the samples of a clicked group, one by one: up to the back-end limit
MAP_MAX_SINGLE = 20000
# largest grouping cell accepted by the back-end, in degrees
MAX_CELL_SIZE = 180.0


def _cell_size(value: str) -> Optional[float]:
    """The asked grouping cell size in degrees, None for the back-end default."""
    try:
        size = float(value)
    except ValueError:
        return None
    if not math.isfinite(size) or size <= 0:
        return None
    return min(size, MAX_CELL_SIZE)


def _geo_precision(value: str) -> Optional[float]:
    """The asked precision of the positions in degrees, from the zoom of the map, None for the back-end default."""
    try:
        precision = float(value)
    except ValueError:
        return None
    if not math.isfinite(precision):
        return None
    return min(max(precision, MIN_GEO_PRECISION), MAX_GEO_PRECISION)


@app.route("/gui/explore/map/samples/")
def gui_explore_map_samples():
    """
    The points of the map: readable samples with coordinates, filtered on projects, instrument and lat/lon box,
    inside the zone on screen (View* bounds) when given. Grouped by the back-end in cells of cell_size degrees
    when many.
    """
    # the filters box and the zone on screen, the most restrictive bound wins
    box = _intersect_bounds(_map_bounds(request.args), _map_bounds(request.args, "View"))
    if box is None:
        return Response("[]", mimetype="application/json")
    instrum = gvg("instrum")
    projids = None
    if gvg("projid"):
        projids = [int(x) for x in gvg("projid").split(",") if x.strip().isdigit()]
    # logged in, the samples of the user's projects (any right) are counted apart
    logged = current_user.is_authenticated
    own: Set[int] = set()
    if projids is None or instrum:

        def readable(a_proj: ProjectModel) -> bool:
            # anonymous users can only read samples of open projects, a public one refuses the whole search
            return can_read_visible_project(a_proj) and (
                not instrum or a_proj.instrument == instrum
            )

        granted, others = _cached_granted_and_other_projects(instrument_filter=instrum)
        visible = [a_proj.projid for a_proj in granted + others if readable(a_proj)]
        if logged:
            own = _own_projects([a_proj for a_proj in granted if readable(a_proj)])
        projids = visible if projids is None else [p for p in projids if p in visible]
    elif logged:
        granted, _others = _cached_granted_and_other_projects(fields="projid,access", others=False)
        own = _own_projects(granted)
    if not projids:
        return Response("[]", mimetype="application/json")
    req = {
        "project_ids": "+".join([str(p) for p in projids]),
        "north": box.get("N"),
        "south": box.get("S"),
        "west": box.get("W"),
        "east": box.get("E"),
        # single: the samples of a clicked group, one by one
        "max_samples": MAP_MAX_SINGLE if gvg("single") else MAP_MAX_SAMPLES,
        # the samples at the same position are one point, with some of them drawn at random to spread it
        "group": True,
    }
    cell_size = _cell_size(gvg("cell_size"))
    if cell_size is not None:
        req["cell_size"] = cell_size
    geo_precision = _geo_precision(gvg("geographic_precision"))
    if geo_precision is not None:
        req["geographic_precision"] = geo_precision
    own_ids = [p for p in projids if p in own]
    if own_ids:
        req["own_project_ids"] = "+".join([str(p) for p in own_ids])
    with ApiClient(SamplesApi, request) as api:
        try:
            # every sample when few, else grouped by lat/lon, inside the box
            map_points: List[SampleMapPointModel] = api.samples_map_points(req)
        except ApiException as ae:
            app.logger.error("Explore map samples error: %s", ae.status)
            return Response("[]", mimetype="application/json")
    return Response(json.dumps([_map_point(pt) for pt in map_points]), mimetype="application/json")


def _map_point(pt: SampleMapPointModel) -> Dict[str, Any]:
    """A point of the map as the JS reads it."""
    point = {
        "id": pt.sample_id,
        "lat": pt.lat,
        "long": pt.lon,
        "nb": pt.nb_samples,
        "own": pt.nb_own or 0,
        "projids": pt.project_ids,
        # the name of a single sample, shown on hover
        "name": pt.orig_id,
    }
    # samples at the same position: some of them drawn at random, spread by a click
    drawn = getattr(pt, "random_samples", None)
    if drawn:
        point["drawn"] = [_map_point(a_pt) for a_pt in drawn]
    return point


def vignette_size(
    origwidth: Optional[int],
    origheight: Optional[int],
    zoom: int,
    page_width: int,
    window_height: int,
) -> Tuple[int, int]:
    """
    Displayed size of an object image: zoomed, at least 75px, at most the page width and window height.
    Same rules as the images of the legacy classification page.
    """
    if origwidth is None or origheight is None:
        # no image, happens for subsets without images
        origwidth = width = 80
        origheight = height = 40
    else:
        width = origwidth * zoom // 100
        height = origheight * zoom // 100
    if max(width, height) < 75:  # under 75px, no scaling
        if max(origwidth, origheight) < 75:
            width = origwidth  # a small image is displayed as is
            height = origheight
        elif max(origwidth, origheight) == origwidth:
            width = 75
            height = max(origheight * 75 // origwidth, 1)
        else:
            height = 75
            width = max(origwidth * 75 // origheight, 1)
    # the image always fits in the screen
    if width > page_width:
        width = page_width
        height = max(math.trunc(origheight * width / origwidth), 1)
    if height > window_height:
        height = window_height
        width = max(math.trunc(origwidth * height / origheight), 1)
    return width, height


def _object_images(
    prj_id: int, filters: Dict[str, str], ipp: int, zoom: int
) -> Tuple[List[Dict[str, Any]], int]:
    """The images of the first ipp objects of the project matching the filters, sized for the posted
    page width, and the total number of matching objects."""
    page_width = max(int(gvp("resultwidth")) - 40, 200) if gvp("resultwidth").isdigit() else 800
    window_height = max(int(gvp("windowheight")) - 100, 200) if gvp("windowheight").isdigit() else 600
    with ApiClient(ObjectsApi, request) as api:
        objs: ObjectSetQueryRsp = api.get_object_set(
            project_id=prj_id,
            project_filters=filters,
            fields=",".join(IMAGE_FIELDS),
            window_size=ipp,
            window_start=0,
        )
    images: List[Dict[str, Any]] = []
    for obj_dtl in objs.details:
        dtl = dict(zip(IMAGE_FIELDS, obj_dtl))
        width, height = vignette_size(
            dtl["img.width"], dtl["img.height"], zoom, page_width, window_height
        )
        # the thumbnail when it is big enough, else the image itself
        thumb = dtl["img.thumb_file_name"]
        if thumb is None or dtl["img.thumb_width"] is None or dtl["img.thumb_width"] < width:
            thumb = dtl["img.file_name"]
        images.append(
            {
                "objid": dtl["obj.objid"],
                "src": thumb,
                "width": width,
                "height": height,
                "taxon": dtl["txo.display_name"],
                "imgcount": dtl["obj.imgcount"],
            }
        )
    return images, objs.total_ids


EXTENT_FIELDS = ["obj.objdate", "obj.objtime", "obj.depth_min", "obj.depth_max"]


def _sample_extreme(
    api: ObjectsApi, sample: SampleModel, order_field: str, filters: Dict[str, str]
) -> Optional[Dict[str, Any]]:
    """The first object of the sample in the given order, nulls are last in ascending order only,
    so the descending orders come with a filter excluding them."""
    filters = dict(filters, samples=str(sample.sampleid))
    objs: ObjectSetQueryRsp = api.get_object_set(
        project_id=sample.projid,
        project_filters=filters,
        fields=",".join(EXTENT_FIELDS),
        order_field=order_field,
        window_size=1,
        window_start=0,
    )
    if not objs.details:
        return None
    return dict(zip(EXTENT_FIELDS, objs.details[0]))


def _sample_extent(api: ObjectsApi, sample: SampleModel) -> Dict[str, Any]:
    first = _sample_extreme(api, sample, "obj.objdate", {})
    last = _sample_extreme(api, sample, "-obj.objdate", {"fromdate": "0001-01-01"})
    shallow = _sample_extreme(api, sample, "obj.depth_min", {})
    deep = _sample_extreme(api, sample, "-obj.depth_max", {"depthmin": "-999999", "depthmax": "999999"})

    def _datetime(row):
        if row is None or row["obj.objdate"] is None:
            return None
        return " ".join(str(v) for v in (row["obj.objdate"], row["obj.objtime"]) if v is not None)

    return {
        "sample": sample,
        "fromdate": _datetime(first),
        "todate": _datetime(last),
        "depthmin": shallow["obj.depth_min"] if shallow else None,
        "depthmax": deep["obj.depth_max"] if deep else None,
    }


def _sample_taxo_stats(sample: SampleModel) -> Optional[Dict[str, Any]]:
    """Classification totals and used taxa of the sample. Without stats, the sample is still displayed."""
    try:
        with ApiClient(SamplesApi, request) as api:
            rows: List[SampleTaxoStatsModel] = api.sample_set_get_stats(
                sample_ids=str(sample.sampleid)
            )
        if not rows:
            return None
        stats = render_samples_stats([sample], rows)[0]
    except ApiException:
        return None
    # (id, (name, status)), or (id, "notfound") for the -1 of unclassified objects
    stats["taxa"] = [
        named for _id, named in stats["used_taxa"] if named != "notfound"
    ]
    return stats


@app.route("/gui/explore/map/projects", methods=["POST"])
def gui_explore_map_projects():
    """The selected samples of the map: for several ones the usual table of their projects, loaded
    apart, for a single one its project, taxonomy stats and validated objects."""
    sampleids = [int(s) for s in gvp("samples").split(",") if s.strip().isdigit()]
    if len(sampleids) != 1:
        projids = sorted({int(p) for p in gvp("projects").split(",") if p.strip().isdigit()})
        return render_template(
            "v2/explore/_map_projects_table.html",
            projids=",".join(str(p) for p in projids),
            partial=True,
        )
    try:
        with ApiClient(SamplesApi, request) as sapi:
            sample: SampleModel = sapi.sample_query(sample_id=sampleids[0])
        with ApiClient(ProjectsApi, request) as papi:
            project = papi.project_query(sample.projid, for_managing=False)
        with ApiClient(ObjectsApi, request) as oapi:
            extent = _sample_extent(oapi, sample)
    except ApiException as ae:
        if ae.status in (401, 403):
            return alert_box("warning", "", "accessdenied", _("Access denied"))
        return alert_box("error", "", "explore", _("Error loading the projects"))
    try:
        images, total = _object_images(
            sample.projid, {"samples": str(sample.sampleid), "statusfilter": "V"}, 100, 100
        )
    except ApiException:
        images, total = [], 0
    return render_template(
        "v2/explore/_map_sample.html",
        project=project,
        row=extent,
        stats=_sample_taxo_stats(sample),
        images=images,
        total=total,
        partial=True,
    )


def _project_row(prj: ProjectModel) -> Dict[str, Any]:
    """A project as the usual projects table reads it. Field by field: a boosted API model has no
    attribute for what the back-end didn't send, as members to anonymous users, and to_dict() is shallow."""

    def person(user) -> Optional[Dict[str, Any]]:
        if user is None:
            return None
        return {key: getattr(user, key, None) for key in ("id", "name", "email")}

    row = {
        key: getattr(prj, key, None)
        for key in ("projid", "title", "instrument", "status", "access", "objcount", "pctvalidated")
    }
    row["contact"] = person(getattr(prj, "contact", None))
    for key in ("managers", "annotators", "viewers"):
        row[key] = [person(user) for user in getattr(prj, key, None) or []]
    return row


@app.route("/gui/explore/projects/<ids>")
def gui_explore_projects(ids: str):
    """The usual projects table, public, for the given projects among the readable ones."""
    wanted = {int(p) for p in ids.split(",") if p.strip().isdigit()}
    # an anonymous user gets the same projects from both searches
    prjs = {
        prj.projid: _project_row(prj)
        for prj in _visible_projects(fields="*default")
        if prj.projid in wanted and can_read_visible_project(prj)
    }
    rows = sorted(prjs.values(), key=lambda prj: prj["projid"])
    columns = project_table_columns("", listall=True)
    if not current_user.is_authenticated:
        del columns["status"]
    # not the json of flask, which sorts the keys: the cells of a row are in the order of the columns
    content = json.dumps(
        {"columns": columns, "data": render_for_js(rows, columns, projects_access(rows))},
        separators=(",", ":"),
    )
    return Response(content, mimetype="application/json")
