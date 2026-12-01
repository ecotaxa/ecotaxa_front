import pytest
from flask import g

from fakes import make_project, model
from to_back.ecotaxa_cli_py.api import ObjectsApi, ProjectsApi
from to_back.ecotaxa_cli_py.models import ObjectSetQueryRsp, ProjectSetColumnStatsModel


def _setup_validate_backend(backend):
    backend.on(ProjectsApi, "project_query", returns=make_project(1, cnn_network_id="uvp6"))
    backend.on(ObjectsApi, "get_object_set", returns=model(ObjectSetQueryRsp, object_ids=[101]))
    save_mock = backend.on(ProjectsApi, "set_project_predict_settings", returns=None)
    return save_mock


@pytest.mark.parametrize(
    "critvar, usescn, expect_ok",
    [
        ("", "Y", True),
        ("", "", False),
        ("area", "Y", True),
        ("area", "", False),
        ("area,major", "", True),
    ],
)
def test_validate_task_features_and_scn(app, backend, critvar, usescn, expect_ok):
    from appli.jobs.by_type.Prediction import PredictionJob

    save_mock = _setup_validate_backend(backend)
    form = {
        "src": "1",
        "learninglimit": "5000",
        "CritVar": critvar,
        "Taxo": "10",
        "PostTaxoMapping": "",
        "usescn": usescn,
    }
    with app.test_request_context("/Job/Create/Prediction?projid=1", method="POST", data=form):
        errors = PredictionJob.validate_task()

    if expect_ok:
        assert errors == []
        save_mock.assert_called_once()
    else:
        assert "You must select some features" in errors
        save_mock.assert_not_called()


def test_features_config_page_preserves_empty_critvar(app, backend):
    from appli.jobs.by_type.Prediction import PredictionJob

    proj = make_project(
        1,
        cnn_network_id="uvp6",
        obj_free_cols={"area": "n01", "major": "n02"},
        classifsettings="baseproject=1\ncritvar=\nposttaxomapping=\nseltaxo=10",
    )
    backend.on(ProjectsApi, "project_query", returns=proj)
    backend.on(
        ProjectsApi,
        "project_set_get_column_stats",
        returns=model(
            ProjectSetColumnStatsModel,
            total=10,
            columns=["fre.area", "fre.major", "obj.depth_min", "obj.depth_max"],
            counts=[10, 10, 10, 10],
            variances=[1.0, 2.0, 0.5, 0.5],
        ),
    )

    form = {"src": "1", "learninglimit": "5000", "taxo10": "Y"}
    with app.test_request_context("/Job/Create/Prediction?projid=1", method="POST", data=form):
        PredictionJob.features_config_page()
        assert all(row[3] == "" for row in g.critlist)


def test_features_config_page_selects_all_when_no_prev_critvar(app, backend):
    from appli.jobs.by_type.Prediction import PredictionJob

    proj = make_project(
        1,
        cnn_network_id="uvp6",
        obj_free_cols={"area": "n01", "major": "n02"},
        classifsettings="",
    )
    backend.on(ProjectsApi, "project_query", returns=proj)
    backend.on(
        ProjectsApi,
        "project_set_get_column_stats",
        returns=model(
            ProjectSetColumnStatsModel,
            total=10,
            columns=["fre.area", "fre.major", "obj.depth_min", "obj.depth_max"],
            counts=[10, 10, 10, 10],
            variances=[1.0, 2.0, 0.0, 0.5],
        ),
    )

    form = {"src": "1", "learninglimit": "5000", "taxo10": "Y"}
    with app.test_request_context("/Job/Create/Prediction?projid=1", method="POST", data=form):
        PredictionJob.features_config_page()
        checked_names = {row[0] for row in g.critlist if row[3] == "checked"}
        assert checked_names == {"area", "major", "depth_max"}


def test_create_or_update_validation_error_back_link(app, backend):
    from appli.jobs.by_type.Prediction import PredictionJob

    _setup_validate_backend(backend)
    form = {
        "src": "1",
        "learninglimit": "5000",
        "CritVar": "",
        "Taxo": "10",
        "PostTaxoMapping": "",
        "usescn": "",
        "starttask": "Y",
    }
    with app.test_request_context("/Job/Create/Prediction?projid=1", method="POST", data=form):
        html = PredictionJob.create_or_update()
    assert "You must select some features" in html
    assert "<a href='javascript:history.back();'>Back</a>" in html
    assert "href='#'" not in html
