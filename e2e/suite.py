"""End-to-end suite for the Data Quality Configuration Tool.

Contract: reference-tool-conventions TESTING.md, version 1. Started by
run.sh, which checks the environment. Installs the app zip, seeds a data
element in each of three data sets (monthly, quarterly and weekly), drives
the app through initialise, configure, preview, import, edit threshold,
update and remove, checks every step against the server, cleans up and
uninstalls the app.
"""

import json
import os
import sys
import time
import traceback
import zipfile
from datetime import datetime, timezone

import requests
from playwright.sync_api import sync_playwright

import dq_ui

CONTRACT_VERSION = 1
REPO = "tool-dq-helper"
STATE_NAMESPACE = "e2e-state"
PREFIX = "E2E dq-helper"
INDICATOR_COUNT = 5
DQ_STORE = "dqConfig"
DQ_KEYS = ("outliers", "consistency", "completeness")


class Api:
    def __init__(self, base, user, password):
        self.base = base
        self.session = requests.Session()
        self.session.auth = (user, password)

    def get(self, path, **params):
        response = self.session.get(f"{self.base}/api/{path}", params=params)
        response.raise_for_status()
        return response.json()

    def post(self, path, body):
        return self.session.post(f"{self.base}/api/{path}", json=body)

    def put(self, path, body):
        return self.session.put(f"{self.base}/api/{path}", json=body)

    def delete(self, path):
        return self.session.delete(f"{self.base}/api/{path}")

    def uids(self, count):
        return self.get("system/id", limit=count)["codes"]

    def find(self, kind, name_like):
        return self.get(
            kind, filter=f"name:like:{name_like}", fields="id,name", paging="false"
        )[kind]

    def store_get(self, namespace, key):
        response = self.session.get(f"{self.base}/api/dataStore/{namespace}/{key}")
        return response.json() if response.status_code == 200 else None

    def store_put(self, namespace, key, value):
        exists = self.session.get(f"{self.base}/api/dataStore/{namespace}/{key}")
        method = self.session.put if exists.status_code == 200 else self.session.post
        response = method(f"{self.base}/api/dataStore/{namespace}/{key}", json=value)
        response.raise_for_status()

    def store_delete(self, namespace, key=None):
        path = f"dataStore/{namespace}" + (f"/{key}" if key else "")
        return self.delete(path)


class Results:
    def __init__(self):
        self.tests = []

    def record(self, test_id, passed, message=""):
        status = "pass" if passed else "fail"
        self.tests.append({"id": test_id, "status": status, "message": message})
        print(f"[{status}] {test_id} {message}")
        return passed

    def skip(self, test_id, message):
        self.tests.append({"id": test_id, "status": "skip", "message": message})
        print(f"[skip] {test_id} {message}")

    def counts(self):
        tally = {s: sum(t["status"] == s for t in self.tests) for s in ("pass", "fail", "skip")}
        return {
            "total": len(self.tests),
            "passed": tally["pass"],
            "failed": tally["fail"],
            "skipped": tally["skip"],
        }


# --- run state record (TESTING.md, "Seeding and cleanup") -----------------


class State:
    """The objects this run created, kept on the instance before creation."""

    def __init__(self, api):
        self.api = api
        self.objects = []
        self.undo_init = False

    def save(self):
        record = {"objects": self.objects, "undo_init": self.undo_init}
        self.api.store_put(STATE_NAMESPACE, REPO, record)

    def remember(self, kind, uid):
        self.objects.append({"kind": kind, "id": uid})
        self.save()

    def remember_undo_init(self):
        """The app was not initialised before this run: undo its
        initialisation at the end, or in the next run after a crash."""
        self.undo_init = True
        self.save()

    def forget(self):
        self.api.store_delete(STATE_NAMESPACE, REPO)
        self.objects = []
        self.undo_init = False


def delete_objects(api, objects):
    """Delete recorded objects, dependants first."""
    for kind in ("indicators", "predictors", "dataSets", "dataElements"):
        for obj in [o for o in objects if o["kind"] == kind]:
            api.delete(f"{kind}/{obj['id']}")


def delete_generated(api, name_prefix):
    """Delete metadata the app generated for this or an earlier run."""
    for kind in ("indicators", "predictors", "dataElements"):
        for obj in api.find(kind, f"DQ - {name_prefix}"):
            api.delete(f"{kind}/{obj['id']}")


def remove_store_entries(api, data_element_ids):
    for key in DQ_KEYS:
        entries = api.store_get(DQ_STORE, key)
        if not isinstance(entries, list):
            continue
        kept = [e for e in entries if not set(e) & set(data_element_ids)]
        if len(kept) != len(entries):
            api.store_put(DQ_STORE, key, kept)


def clean_leftovers(api):
    """Delete whatever an earlier, interrupted run left behind."""
    record = api.store_get(STATE_NAMESPACE, REPO) or {}
    objects = record.get("objects", [])
    data_elements = [o["id"] for o in objects if o["kind"] == "dataElements"]
    remove_store_entries(api, data_elements)
    delete_generated(api, PREFIX)
    delete_objects(api, objects)
    if record.get("undo_init"):
        undo_app_setup(api, None)
    api.store_delete(STATE_NAMESPACE, REPO)


# --- install ---------------------------------------------------------------


def manifest(app_zip):
    with zipfile.ZipFile(app_zip) as bundle:
        return json.loads(bundle.read("manifest.webapp"))


def install(api, app_zip, key_override=None):
    with open(app_zip, "rb") as handle:
        response = api.session.post(
            f"{api.base}/api/apps", files={"file": (os.path.basename(app_zip), handle)}
        )
    if not 200 <= response.status_code < 300:
        raise RuntimeError(f"install returned {response.status_code}: {response.text[:200]}")
    if key_override:
        return key_override
    name = manifest(app_zip)["name"]
    for _ in range(30):
        for app in api.get("apps"):
            if app.get("name") == name:
                return app["key"]
        time.sleep(2)
    raise RuntimeError(f"installed app '{name}' not listed in /api/apps")


# --- seeding ---------------------------------------------------------------


def org_units_for_seed(api):
    """Two org units at the deepest level, and the label of that level."""
    levels = api.get("organisationUnitLevels", fields="level,name", paging="false")
    deepest = max(levels["organisationUnitLevels"], key=lambda lv: lv["level"])
    units = api.get(
        "organisationUnits",
        filter=f"level:eq:{deepest['level']}",
        fields="id",
        pageSize=2,
    )["organisationUnits"]
    label = f"Level {deepest['level']} - {deepest['name']}"
    return [u["id"] for u in units], label


# Period types the tool supports, with the windows it must generate:
# (threshold samples, consistency window, text in the consistency name).
PERIODS = {
    "Monthly": (12, 12, "last 12 months"),
    "Quarterly": (8, 4, "last 4 quarters"),
}


def seed_one(api, state, run_id, period_type, units):
    """A data element in a data set of the given period type."""
    de_id, ds_id = api.uids(2)
    tag = period_type.lower()
    de_name = f"{PREFIX} {run_id} {tag} cases"
    ds_name = f"{PREFIX} {run_id} {tag}"
    state.remember("dataElements", de_id)
    response = api.post(
        "dataElements",
        {
            "id": de_id,
            "name": de_name,
            "shortName": f"E2E {run_id} {tag[:3]} cases",
            "code": f"E2E_DQH_{run_id}_{tag[:3].upper()}",
            "valueType": "INTEGER_ZERO_OR_POSITIVE",
            "domainType": "AGGREGATE",
            "aggregationType": "SUM",
        },
    )
    response.raise_for_status()
    state.remember("dataSets", ds_id)
    response = api.post(
        "dataSets",
        {
            "id": ds_id,
            "name": ds_name,
            "shortName": f"E2E {run_id} {tag}",
            "periodType": period_type,
            "dataSetElements": [{"dataElement": {"id": de_id}}],
            "organisationUnits": [{"id": u} for u in units],
        },
    )
    response.raise_for_status()
    return {
        "period_type": period_type,
        "de_id": de_id,
        "de_name": de_name,
        "ds_name": ds_name,
    }


def seed(api, state, run_id):
    """One data set per supported period type, and one weekly data set,
    which the form must disable."""
    units, level_label = org_units_for_seed(api)
    sets = [seed_one(api, state, run_id, pt, units) for pt in PERIODS]
    unsupported = seed_one(api, state, run_id, "Weekly", units)
    return {"sets": sets, "unsupported": unsupported, "level_label": level_label}


# --- checks ----------------------------------------------------------------


def generated(api, de_name):
    return {
        kind: api.find(kind, f"DQ - {de_name}")
        for kind in ("indicators", "predictors", "dataElements")
    }


def check_import(api, results, seeded, tag):
    objects = generated(api, seeded["de_name"])
    counts = {k: len(v) for k, v in objects.items()}
    # No disaggregation: threshold, outlier flag, all and any flags
    expected = {"indicators": INDICATOR_COUNT, "predictors": 4, "dataElements": 4}
    results.record(f"{tag}import-metadata-created", counts == expected, f"found {counts}")
    stored = api.store_get(DQ_STORE, "outliers") or []
    ours = [e for e in stored if seeded["de_id"] in e]
    results.record(f"{tag}import-store-entry", len(ours) == 1, f"{len(ours)} outlier entries")
    return objects


def check_period_windows(api, results, seeded, tag):
    """The predictors and the consistency indicator use the period type's windows."""
    samples, window, name_text = PERIODS[seeded["period_type"]]
    predictors = api.get(
        "predictors",
        filter=f"name:like:DQ - {seeded['de_name']}",
        fields="name,periodType,sequentialSampleCount,organisationUnitDescendants,generator[expression]",
    )["predictors"]
    minimum = 6 if seeded["period_type"] == "Monthly" else 4
    threshold = [p for p in predictors if "outlier threshold" in p["name"]]
    gens = [p["generator"]["expression"] for p in threshold]
    results.record(
        f"{tag}threshold-minimum-history",
        len(gens) == 1 and gens[0].startswith(f"if(count(#{{{seeded['de_id']}}}) >= {minimum}, "),
        gens[0][:60] if gens else "no threshold predictor",
    )
    expected = sorted(
        [samples, 0, window, window]
    )
    got = sorted(p["sequentialSampleCount"] for p in predictors)
    types = {p["periodType"] for p in predictors}
    descendants = {p["organisationUnitDescendants"] for p in predictors}
    results.record(
        f"{tag}predictor-period-windows",
        got == expected and types == {seeded["period_type"]} and descendants == {"DESCENDANTS"},
        f"samples {got}, period types {types}, {descendants}",
    )
    flags = [p for p in predictors if "reported in all" in p["name"]]
    consistency = api.get(
        "indicators",
        filter=[f"name:like:DQ - {seeded['de_name']}", "name:like:consistently"],
        fields="name,numerator,denominator",
    )["indicators"]
    ok = (
        len(consistency) == 1
        and name_text in consistency[0]["name"]
        and len(flags) == 1
        and f"== {window}," in flags[0]["generator"]["expression"]
    )
    results.record(
        f"{tag}consistency-window",
        ok,
        consistency[0]["name"] if consistency else "no consistency indicator",
    )


def check_expressions(api, results, objects, tag):
    """The server must accept every generated expression."""
    bad = []
    for indicator in objects["indicators"]:
        full = api.get(f"indicators/{indicator['id']}", fields="numerator,denominator")
        for side in ("numerator", "denominator"):
            response = api.session.post(
                f"{api.base}/api/indicators/expression/description",
                data=full[side],
                headers={"Content-Type": "text/plain"},
            )
            if response.status_code != 200 or response.json().get("status") != "OK":
                bad.append(f"{indicator['name']} {side}")
    results.record(f"{tag}expressions-valid", not bad, "; ".join(bad))


def indicator_expressions(api, seeded):
    return api.get(
        "indicators",
        filter=f"name:like:DQ - {seeded['de_name']}",
        fields="id,name,numerator,denominator",
        paging="false",
    )["indicators"]


def check_flag_indicators(api, results, seeded, tag):
    """The indicators count or sum stored flags: no subExpression, no period guard."""
    bad = []
    inds = indicator_expressions(api, seeded)
    for ind in inds:
        text = ind["numerator"] + " " + ind["denominator"]
        if "subExpression" in text or "[days]" in text or "periodOffset" in text:
            bad.append(f"{ind['name']}: {text[:60]}")
        if "completeness" in ind["name"] and ind["numerator"] != (
            f"firstNonNull(#{{{seeded['de_id']}}}.aggregationType(COUNT), 0)"
        ):
            bad.append(f"completeness: {ind['numerator']}")
        if "values that are outliers" in ind["name"] and not (
            ind["numerator"].startswith("firstNonNull(#{")
            and ind["denominator"] == f"#{{{seeded['de_id']}}}.aggregationType(COUNT)"
        ):
            bad.append(f"outliers (%): {ind['numerator']} / {ind['denominator']}")
        if "consistently" in ind["name"] and not ind["numerator"].startswith("firstNonNull(#{"):
            bad.append(f"consistency: {ind['numerator']}")
    results.record(f"{tag}flag-indicators", len(inds) == INDICATOR_COUNT and not bad, "; ".join(bad))


V3_SUFFIX = "_V3§"


def downgrade_to_1_1(api, seeded):
    """Make a configuration look as 1.1.0 left it: no flag objects, indicators
    that do not read them, expression version 2 in the data store."""
    inds = api.get(
        "indicators",
        filter=f"name:like:DQ - {seeded['de_name']}",
        fields=":owner",
        paging="false",
    )["indicators"]
    for ind in inds:
        ind["numerator"] = f"#{{{seeded['de_id']}}}"
        ind["denominator"] = "1"
    api.post("metadata", {"indicators": inds}).raise_for_status()
    flag_ids = {"dataElements": [], "predictors": []}
    for key in DQ_KEYS:
        entries = api.store_get(DQ_STORE, key) or []
        for entry in entries:
            for config in entry.values():
                if config.get("§DE_SOURCE§", "").split(".")[0] == seeded["de_id"]:
                    for k in [k for k in config if k.endswith(V3_SUFFIX)]:
                        kind = "predictors" if k.startswith("§PD_") else "dataElements"
                        if key != "completeness":
                            flag_ids[kind].append({"id": config[k]})
                        del config[k]
                    config["§EXPR_VERSION§"] = "2"
        api.store_put(DQ_STORE, key, entries)
        check_downgraded(api, key, seeded["de_id"])
    for kind in ("predictors", "dataElements"):
        api.session.post(
            f"{api.base}/api/metadata",
            params={"importStrategy": "DELETE"},
            json={kind: flag_ids[kind]},
        ).raise_for_status()


def check_downgraded(api, key, de_id):
    """Read the data store entry back: version 2 and no flag keys."""
    for entry in api.store_get(DQ_STORE, key) or []:
        for config in entry.values():
            if config.get("§DE_SOURCE§", "").split(".")[0] != de_id:
                continue
            flags = [k for k in config if k.endswith(V3_SUFFIX)]
            version = config.get("§EXPR_VERSION§")
            if version != "2" or flags:
                raise RuntimeError(
                    f"downgrade of {key} not stored: version {version}, flag keys {flags}"
                )


def check_threshold_edit(api, results, seeded, value):
    predictors = api.find("predictors", f"DQ - {seeded['de_name']}")
    names = [p["name"] for p in predictors if "outlier threshold" in p["name"]]
    ok = len(names) == 1 and f"modified-Z {value}" in names[0]
    results.record("edit-threshold-renames-predictor", ok, f"{names}")


def check_removed(api, results, seeded, tag):
    objects = generated(api, seeded["de_name"])
    left = {k: len(v) for k, v in objects.items() if v}
    results.record(f"{tag}remove-deletes-metadata", not left, f"left: {left}")
    stored = []
    for key in DQ_KEYS:
        stored += [
            e
            for e in api.store_get(DQ_STORE, key) or []
            if seeded["de_id"] in e
        ]
    results.record(f"{tag}remove-clears-store", not stored, f"{len(stored)} entries left")


# --- the browser part ------------------------------------------------------


def preview_lists_all(app):
    rows = app.section("Preview", "Import").locator("tbody tr").count()
    # 4 data elements, 4 predictors, 5 indicators.
    return rows >= 13, f"{rows} rows"


def configure(app, results, seeded, level_label, tag):
    """Fill the form, preview and import one configuration."""
    app.tab("Add new")
    app.fill_form(
        data_set=seeded["ds_name"],
        data_element=seeded["de_name"],
        ou_level=level_label,
    )
    app.preview()
    results.record(f"{tag}preview-lists-objects", *preview_lists_all(app))
    app.import_previewed()
    ok_cells = app.section("Import results", "Close").get_by_text("OK", exact=True).count()
    results.record(f"{tag}import-steps-ok", ok_cells >= 9, f"{ok_cells} steps OK")
    app.close_results()


def check_unsupported_disabled(app, results, seeded):
    """A data set with an unsupported period type cannot be chosen."""
    app.tab("Add new")
    app.field(dq_ui.LABEL_DATA_SET).locator(dq_ui.SELECT_INPUT).click()
    app.root.locator(dq_ui.FILTER_INPUT).fill(seeded["ds_name"])
    option = app.root.locator(dq_ui.SELECT_OPTION).filter(
        has=app.root.get_by_text(seeded["ds_name"], exact=True)
    ).first
    disabled = "disabled" in (option.get_attribute("class") or "")
    results.record("unsupported-period-disabled", disabled, option.get_attribute("class") or "")
    app.page.keyboard.press("Escape")


def drive_app(api, results, env, seeded, app_key, shots):
    new_k = 3.0
    monthly, *others = seeded["sets"]
    level_label = seeded["level_label"]
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        context = browser.new_context(viewport={"width": 1280, "height": 800})
        page = context.new_page()
        try:
            dq_ui.login(context, env["url"], env["user"], env["password"])
            major, _ = dq_ui.server_major(env["url"], context)
            app = dq_ui.App(page, env["url"], app_key)
            app.open(major)
            app.initialise_if_needed()
            results.record("open-and-initialise", app.root.get_by_role("tab", name="Add new").count() == 1)

            check_unsupported_disabled(app, results, seeded["unsupported"])

            # The full lifecycle on the monthly data set.
            configure(app, results, monthly, level_label, "")
            page.screenshot(path=os.path.join(shots, "imported.png"))
            objects = check_import(api, results, monthly, "")
            check_period_windows(api, results, monthly, "")
            check_expressions(api, results, objects, "")

            app.tab("Configuration")
            app.edit_threshold(monthly["de_name"], new_k)
            check_threshold_edit(api, results, monthly, new_k)

            check_flag_indicators(api, results, monthly, "")

            # A configuration from 1.1.0: the card offers the update, which
            # adds the flag objects and rewrites the indicators; removal must
            # still pass the safety checks.
            downgrade_to_1_1(api, monthly)
            app.open(major)
            app.tab("Configuration")
            offered = app.card(monthly["de_name"]).get_by_role("button", name="Update configuration").count() == 1
            results.record("update-offered-for-old-configuration", offered)
            app.update_expressions(monthly["de_name"])
            check_import(api, results, monthly, "updated-")
            check_flag_indicators(api, results, monthly, "updated-")
            gone = app.card(monthly["de_name"]).get_by_role("button", name="Update configuration").count() == 0
            results.record("update-clears-outdated-marker", gone)

            app.remove(monthly["de_name"], delete_metadata=True)
            page.screenshot(path=os.path.join(shots, "after-remove.png"))
            check_removed(api, results, monthly, "")

            # Quarterly: configure, check the windows, remove.
            for other in others:
                tag = other["period_type"].lower() + "-"
                configure(app, results, other, level_label, tag)
                objects = check_import(api, results, other, tag)
                check_period_windows(api, results, other, tag)
                check_flag_indicators(api, results, other, tag)
                check_expressions(api, results, objects, tag)
                app.tab("Configuration")
                app.remove(other["de_name"], delete_metadata=True)
                check_removed(api, results, other, tag)
        except Exception as error:
            page.screenshot(path=os.path.join(shots, "failure.png"))
            results.record("ui-flow", False, f"{type(error).__name__}: {str(error)[:300]}")
        finally:
            browser.close()


# --- main ------------------------------------------------------------------


def init_state_snapshot(api):
    """What existed before the run, so the app's own setup can be undone."""
    return api.store_get(DQ_STORE, "baseConfig")


def undo_app_setup(api, base_before):
    """If this run initialised the app, remove what initialisation created."""
    if base_before is not None:
        return
    base = api.store_get(DQ_STORE, "baseConfig") or {}
    for key, kind in (
        ("predictorGroup", "predictorGroups"),
        ("predictorGroupThreshold", "predictorGroups"),
        ("predictorGroupAnalysis", "predictorGroups"),
        ("predictorGroupConsistency", "predictorGroups"),
        ("predictorGroupFlags", "predictorGroups"),
        ("indicatorGroup", "indicatorGroups"),
        ("dataElementGroup", "dataElementGroups"),
        ("userGroup", "userGroups"),
    ):
        if base.get(key):
            api.delete(f"{kind}/{base[key]}")
    api.store_delete(DQ_STORE)


def best_effort(label, action, *args):
    """Run one cleanup step; report a failure without hiding earlier errors."""
    try:
        action(*args)
    except Exception as error:
        print(f"cleanup step '{label}' failed: {type(error).__name__}: {error}", file=sys.stderr)


def cleanup(api, state, info, seeded=None):
    """Delete what this run created, undo its initialisation, uninstall."""
    if seeded:
        all_sets = [*seeded["sets"], seeded["unsupported"]]
        de_ids = [one["de_id"] for one in all_sets]
        best_effort("data store entries", remove_store_entries, api, de_ids)
        for one in all_sets:
            best_effort("generated metadata", delete_generated, api, one["de_name"])
    best_effort("seeded objects", delete_objects, api, state.objects)
    if state.undo_init:
        best_effort("app initialisation", undo_app_setup, api, None)
    best_effort("run record", state.forget)
    if info.get("app_key"):
        best_effort("uninstall", api.delete, f"apps/{info['app_key']}")


def write_results(env, results, info, started, error=None):
    body = {
        "contract_version": CONTRACT_VERSION,
        "label": env["label"] or info.get("server_version", ""),
        "server_version": info.get("server_version", ""),
        "app_key": info.get("app_key", ""),
        "app_version": info.get("app_version", ""),
        "duration_s": round(time.time() - started),
        **results.counts(),
        "tests": results.tests,
    }
    if error:
        body["error"] = error
    with open(os.path.join(env["results"], "results.json"), "w") as handle:
        json.dump(body, handle, indent=2)


def main():
    env = {
        "url": os.environ["DHIS2_URL"].rstrip("/"),
        "user": os.environ["DHIS2_USER"],
        "password": os.environ["DHIS2_PASS"],
        "zip": os.environ["APP_ZIP"],
        "results": os.environ["RESULTS_DIR"],
        "label": os.environ.get("LABEL", ""),
    }
    started = time.time()
    api = Api(env["url"], env["user"], env["password"])
    results = Results()
    info = {}
    shots = os.path.join(env["results"], "screenshots")
    os.makedirs(shots, exist_ok=True)
    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S")
    state = State(api)
    stage = "setup"
    owns_record = False
    try:
        info["app_version"] = manifest(env["zip"]).get("version", "")
        info["server_version"] = api.get("system/info")["version"]
        stage = "cleanup of earlier runs"
        clean_leftovers(api)
        # from here on the run record belongs to this run, so cleanup may delete it
        owns_record = True
        if init_state_snapshot(api) is None:
            state.remember_undo_init()
        stage = "install"
        info["app_key"] = install(api, env["zip"], os.environ.get("APP_KEY"))
        stage = "seeding"
        seeded = seed(api, state, run_id)
    except Exception as error:
        traceback.print_exc()
        # before clean_leftovers has finished, the record may describe an earlier
        # crashed run: keep it for the next run to clean up
        if owns_record:
            cleanup(api, state, info)
        elif info.get("app_key"):
            best_effort("uninstall", api.delete, f"apps/{info['app_key']}")
        write_results(env, results, info, started, error=f"{stage}: {error}")
        return 2

    error = None
    try:
        drive_app(api, results, env, seeded, info["app_key"], shots)
    except Exception as exc:
        traceback.print_exc()
        error = f"browser: {exc}"
    finally:
        cleanup(api, state, info, seeded)
        write_results(env, results, info, started, error=error)
    if error:
        return 2
    return 0 if results.counts()["failed"] == 0 else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        traceback.print_exc()
        sys.exit(2)
