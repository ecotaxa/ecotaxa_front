"""
Decoding of the back-end JSON into the generated models (to_back.booster), as the API client does it.
"""

from to_back.booster import to_obj


def _point(**kw):
    pt = {
        "lat": 1.0,
        "lon": 2.0,
        "nb_samples": 1,
        "nb_own": 0,
        "sample_id": 3,
        "project_ids": [1],
        "orig_id": "a",
        "random_samples": None,
    }
    pt.update(kw)
    return pt


def test_null_list_field_is_none():
    # a nullable list field: null for most map points
    (pt,) = to_obj([_point()], "list[SampleMapPointModel]")
    assert pt.random_samples is None
    assert pt.project_ids == [1]


def test_nested_models_in_list_field():
    pile = _point(nb_samples=2, orig_id=None, random_samples=[_point(sample_id=4)])
    (pt,) = to_obj([pile], "list[SampleMapPointModel]")
    assert [a_pt.sample_id for a_pt in pt.random_samples] == [4]
    assert pt.random_samples[0].random_samples is None


def test_null_dict_is_none():
    assert to_obj(None, "dict(str, int)") is None
