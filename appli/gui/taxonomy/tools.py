import json
from typing import List, Dict, Optional,Any
from flask import request, render_template
from appli.back_config import get_back_constants
from appli import gvp
from appli.utils import ApiClient, object_set_fields_args
from appli.gui.commontools import (
    new_ui_error,
    format_exception,
    py_get_messages,
)
from werkzeug.exceptions import NotFound
from to_back.ecotaxa_cli_py import ApiException
from to_back.ecotaxa_cli_py.api import TaxonomyTreeApi, ProjectsApi, CollectionsApi
from to_back.ecotaxa_cli_py.models import (
    TaxoRecastRsp,
    TaxonomyRecastReq,
    ProjectTaxoStatsModel,
    TaxonModel,
)


# Max ids per back call: the HTTP parser (httptools) rejects URLs over 64KB with
# "400 Invalid HTTP request received.", and collections can gather many projects/taxa.
IDS_CHUNK_SIZE = 2000


def _chunks(ids: List[str], size: int = IDS_CHUNK_SIZE):
    for i in range(0, len(ids), size):
        yield ids[i : i + size]


######################################################################################################################
# taxo names
def taxo_with_names(ids: list) -> list:

    with ApiClient(TaxonomyTreeApi, request) as api:
        res: List[TaxonModel] = api.query_taxa_set(ids=" ".join(ids))
    taxo_names = [(r.id, r.display_name, r.status) for r in res]
    taxo_names.sort(key=lambda r: r[1])
    return taxo_names


######################################################################################################################
# taxo names, lineage
def taxo_with_lineage(ids: list) -> list:

    ids = list(filter(lambda i: i != "-1", ids))
    with ApiClient(TaxonomyTreeApi, request) as api:
        res: List[TaxonModel] = api.query_taxa_set(ids=",".join(ids))
    taxo_data = [
        (
            r.id,
            r.display_name,
            list([l for l in r.lineage]),
            list([l for l in r.lineage_status]),
        )
        for r in res
    ]
    taxo_data.sort(key=lambda r: ">".join(r[2]))
    return taxo_data


#######################################################################################################################
# project used taxa
def project_used_taxa(projid: int, req_taxa: str = "all") -> list:
    with ApiClient(ProjectsApi, request) as api:
        taxo_stats: List[ProjectTaxoStatsModel] = api.project_set_get_stats(
            ids=str(projid), taxa_ids=req_taxa
        )
        # easier format to display stats by taxon id
        used_taxa = list([])
        if len(taxo_stats):
            used_taxa.extend([str(t.used_taxa[0]) for t in taxo_stats])

            return taxo_with_names(used_taxa)
        return []


#######################################################################################################################
# taxonomy recast for projects and collections


def get_taxo_recast(
    target_id: int, operation: str, is_collection: bool
) -> Optional[TaxoRecastRsp]:
    try:
        with ApiClient(TaxonomyTreeApi, request) as api:
            taxo_recast = api.get_taxonomy_recast(
                target_id=target_id, operation=operation, is_collection=is_collection
            )
        return taxo_recast

    except ApiException as ae:
        new_ui_error(ae)
        return None


def read_taxo_recast(target_id: int, operation: str, is_collection: bool):
    project_ids = ""
    if is_collection:
        try:
            with ApiClient(CollectionsApi, request) as capi:
                collection = capi.get_collection(collection_id=target_id)
        except ApiException as ae:
            return new_ui_error(ae)
        # the recast is edited for the DwC export: managers only, not readers
        if not getattr(collection, "can_be_administered", False):
            return new_ui_error(ApiException(status=403, reason="Not authorized"))
        project_ids = ",".join([str(pid) for pid in collection.project_ids])

    else:
        project_ids = str(target_id)

    taxalist, taxaids = get_taxostats(project_ids)
    # sort taxalist on lineage
    taxalist.sort(
        key=lambda t: (",".join(t.lineage[::-1]) if t.lineage is not None else ""),
        reverse=False,
    )
    recastres = get_taxo_recast(target_id, operation, is_collection)
    if recastres is not None:
        recastids = {str(k): str(v) for k, v in recastres.from_to.items()}
        taxo_doc = recastres.doc
    else:
        recastids = {}
        taxo_doc = {}

    def taxa_populate(
        _ids: Dict[str, str], _keys: List[str], _recastitems: Dict[str, TaxonModel]
    ):
        taxos = {}
        for k, vk in _ids.items():
            if vk != "0" and vk in _keys:
                v = _recastitems[vk]
                if v != "0":
                    taxos.update({str(k): v})
        return taxos

    recast_operation = get_back_constants("RECAST_OPERATION")
    if operation == recast_operation["dwca_export_emof"]:
        taxo_doc = {}
        # get automatic worms taxo
        ids = {}
        with ApiClient(TaxonomyTreeApi, request) as api:
            for a_chunk in _chunks(taxaids):
                ids.update(api.get_taxonomy_worms(taxaids=",".join(a_chunk)))
        autoids = {str(k): str(v) for k, v in ids.items()}
        # get modified automatic worms taxo
        res = get_taxo_recast(
            target_id, recast_operation["dwca_export_occurrence"], is_collection
        )
        if res is not None:
            wormsids = {str(k): str(v) for k, v in res.from_to.items()}
            if taxo_doc == {}:
                taxo_doc = res.doc
        else:
            wormsids = autoids
        if recastres is None:
            recastids = wormsids
        # search worms ids and recast ids in one request
        reqids = list(
            set(
                list(wormsids.values())
                + list(recastids.values())
                + list(autoids.values())
            )
        )
        recastitems = {}
        with ApiClient(TaxonomyTreeApi, request) as api:
            for a_chunk in _chunks(reqids):
                recastitems.update(api.wormsification_taxa_set(",".join(a_chunk)))
        keys = list(recastitems.keys())
        taxo_worms = taxa_populate(wormsids, keys, recastitems)
        taxo_auto = taxa_populate(autoids, keys, recastitems)
        taxo_recast = taxa_populate(recastids, keys, recastitems)
        return render_template(
            "v2/taxonomy/_dwca_taxo_recast.html",
            taxo_auto=taxo_auto,
            taxo_recast=taxo_recast,
            taxalist=taxalist,
            taxo_worms=taxo_worms,
            taxo_doc=taxo_doc,
            operation=operation,
        )
    else:
        taxo_auto = {str(t.id): t for t in taxalist}
        reqids = list(recastids.values())
        if len(reqids) > 0:
            recasts = []
            with ApiClient(TaxonomyTreeApi, request) as api:
                for a_chunk in _chunks(reqids):
                    recasts.extend(api.query_taxa_set(",".join(a_chunk)))
            taxo_recast = {str(t.id): t for t in recasts}
        else:
            taxo_recast = taxo_auto
        return render_template(
            "v2/taxonomy/_taxo_recast.html",
            taxo_auto=taxo_auto,
            taxo_recast=taxo_recast,
            taxalist=taxalist,
            taxo_doc=taxo_doc,
            operation=operation,
        )


def recast_errors(from_to: Dict[str, Any]) -> Optional[str]:
    """
    Same check as the back's TaxoRecastBO.valid_remap: a taxon can't be both
    renamed and the target of a rename (chains and loops are refused).
    """
    renamed = {k: str(v) for k, v in from_to.items() if str(v) != str(k)}
    targets = set(renamed.values()).difference({"0"})
    common = sorted(set(renamed.keys()).intersection(targets))
    if len(common):
        return (
            "inconsistent taxonomy renaming, can't do remap chains or loops: common part is "
            + ",".join(common)
        )
    return None


def update_taxo_recasts(
    target_id: int,
    recasts: Dict[str, TaxoRecastRsp],
    is_collection: bool = False,
) -> Optional[str]:
    """
    Save the recasts, keyed by operation, in the dict order.
    All are validated before the first save. Returns the error message, or None.
    """
    for operation, taxonomy_recast in recasts.items():
        taxonomy_recast.from_to = {
            k: int(v) if v != "" else 0 for k, v in taxonomy_recast.from_to.items()
        }
        error = recast_errors(taxonomy_recast.from_to)
        if error is not None:
            return operation + ": " + error
    for operation, taxonomy_recast in recasts.items():
        recast = TaxonomyRecastReq(
            target_id=target_id,
            operation=operation,
            recast=taxonomy_recast,
            is_collection=is_collection,
        )
        try:
            with ApiClient(TaxonomyTreeApi, request) as api:
                api.update_taxonomy_recast(recast)
        except ApiException as ae:
            if ae.status in (401, 403):
                return "%s - %s" % (ae.status, py_get_messages()["access403"])
            return operation + ": " + format_exception(ae)[1]
    return None


def projects_with_recast(operation: str,project_ids: List[int]=[],taxonames:bool=False) -> list:
    """List of projects with recast recast_id, project_id , project_title , transforms , documentation
    """
    try:
        with ApiClient(TaxonomyTreeApi, request) as api:
            recasts= api.search_taxonomy_recast(
                project_ids=",".join(str(pid) for pid in project_ids),
                operation=operation,
            )
            if taxonames:
                ids:List[Any]=[]
                for recast in recasts:
                    ids.extend(recast.transforms.values())
                try:
                    ids=[str(_id) for _id in list(set(ids))]
                    res: List[TaxonModel] = api.query_taxa_set(ids=" ".join(ids))
                    names= {r.id:(r.id,r.display_name) for r in res}
                except ApiException as ae:
                    new_ui_error(ae)
                    return []
                for recast in recasts:
                    for k,v in recast.transforms.items():
                        recast.transforms[k]=names[v]
                return recasts
            else:
                return recasts
    except ApiException as ae:
        new_ui_error(ae)
        return []


def _project_set_stats(project_ids: str) -> List[ProjectTaxoStatsModel]:
    """project_set_get_stats over a ','-separated list of project ids, by chunks."""
    prj_ids = [pid for pid in project_ids.split(",") if pid.strip() != ""]
    stats: List[ProjectTaxoStatsModel] = []
    with ApiClient(ProjectsApi, request) as api:
        for a_chunk in _chunks(prj_ids):
            stats.extend(api.project_set_get_stats(ids=",".join(a_chunk)))
    return stats


def _query_taxa_set(taxa_ids: List[str]) -> List[TaxonModel]:
    """query_taxa_set by chunks."""
    taxalist: List[TaxonModel] = []
    with ApiClient(TaxonomyTreeApi, request) as api:
        for a_chunk in _chunks(taxa_ids):
            taxalist.extend(api.query_taxa_set(",".join(a_chunk)))
    return taxalist


def get_taxostats(project_ids: str):
    taxa = _project_set_stats(project_ids)
    used_taxa = []
    for res in taxa:
        used_taxa.extend([str(r) for r in res.used_taxa])
    taxaids = list(set(used_taxa))
    taxalist = _query_taxa_set(taxaids)
    return taxalist, taxaids


TEMPORARY_TAXON = "temporary"


def temporary_taxa(project_ids: str, filters: Optional[Dict] = None) -> list:
    """display names of the temporary categories (under 'temporary' in the taxonomy) of the objects
    exported from the projects with the filters"""
    stats = _project_set_stats(project_ids)
    taxaids = list(set([str(t) for res in stats for t in res.used_taxa if t > 0]))
    if len(taxaids) == 0:
        return []
    taxalist = _query_taxa_set(taxaids)
    # lineage begins with the taxon itself
    temporaries = {
        t.id: t.display_name for t in taxalist if TEMPORARY_TAXON in t.lineage[1:]
    }
    if len(temporaries) and filters:
        # keep only the temporary categories of the filtered objects
        from to_back.ecotaxa_cli_py.api import ObjectsApi

        exported = set()
        with ApiClient(ObjectsApi, request) as api:
            for projid in project_ids.split(","):
                res = api.get_object_set(
                    int(projid), **object_set_fields_args(filters, "obj.classif_id")
                )
                exported.update([row[0] for row in res.details])
        temporaries = {k: v for k, v in temporaries.items() if k in exported}
    return sorted(temporaries.values())


def posted_dwca_taxo_recast(
    recast_operation: Dict[str, str],
) -> Dict[str, TaxoRecastRsp]:
    taxanum = gvp("taxanum", "0")
    from_to_worms = {}
    from_to_final = {}
    doc_worms = {}
    doc_final = {}
    idx = 1
    while idx <= int(taxanum):
        frm = gvp("item-from-" + str(idx))
        toworms = gvp("item-worms-" + str(idx), "")
        tofinal = gvp("item-to-" + str(idx), "")
        todoc = gvp("item-doc-" + str(idx), "")
        if toworms == "":
            toworms = "0"
        if tofinal == "":
            tofinal = "0"
        from_to_worms[frm] = int(toworms)
        doc_worms[frm] = todoc
        from_to_final[frm] = int(tofinal)
        doc_final[frm] = todoc
        idx += 1
    # The grouping (emof) comes first: it is saved first, as it is the one most
    # likely to be refused (chains), and then the WoRMS mapping stays untouched.
    return {
        recast_operation["dwca_export_emof"]: TaxoRecastRsp(
            from_to=from_to_final, doc=doc_final
        ),
        recast_operation["dwca_export_occurrence"]: TaxoRecastRsp(
            from_to=from_to_worms, doc=doc_worms
        ),
    }


def posted_taxo_recast() -> TaxoRecastRsp:
    taxanum = gvp("simple-taxanum", "0")
    from_to_final = {}
    doc_final = {}
    idx = 1
    while idx <= int(taxanum):
        frm = gvp("simple-item-from-" + str(idx))
        tofinal = gvp("simple-item-recast-" + str(idx), "")
        todoc = gvp("simple-item-doc-" + str(idx), "")
        if tofinal == "":
            tofinal = "0"
        from_to_final[frm] = int(tofinal)
        doc_final[frm] = todoc
        idx += 1
    return TaxoRecastRsp(from_to=from_to_final, doc=doc_final)


def posted_modified_recast(dwca: bool) -> bool:
    modified = 0
    removerecast = ""
    if dwca:
        taxanum = gvp("taxanum", "0")
        histo_worms = gvp("histo-worms", "{}")
        histo_recast = gvp("histo-recast", "{}")
        histo_doc = gvp("histo-doc", "{}")
        prefix = ""
        histo = {"worms": histo_worms, "recast": histo_recast, "doc": histo_doc}
    else:
        removerecast = gvp("remove-recast", "")
        taxanum = gvp("simple-taxanum", "0")
        histo_recast = gvp("simple-histo-recast", "{}")
        histo_doc = gvp("simple-histo-doc", "{}")
        prefix = "simple-"
        histo = {"recast": histo_recast, "doc": histo_doc}
    if taxanum != "0" or removerecast == "remove":
        return True
    for k, v in histo.items():
        idx = 1
        data = json.loads(v)
        while idx <= int(taxanum):
            to = gvp(prefix + "item-" + k + "-" + str(idx))
            frm = gvp(prefix + "item-from-" + str(idx))
            if frm in data:
                keep = data[frm]
                if str(to) != str(keep):
                    modified += 1
            else:
                modified += 1
            idx += 1
    return modified > 0
