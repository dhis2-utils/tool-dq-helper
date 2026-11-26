"""End-to-end suite for the Data Quality Configuration Tool.

Contract: reference-tool-conventions TESTING.md, version 1. Started by
run.sh, which checks the environment. Installs the app zip, seeds a data
element and a data set, drives the app through initialise, configure,
preview, import, edit threshold and remove, checks every step against the
server, cleans up and uninstalls the app.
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
        method(f"{self.base}/api/dataStore/{namespace}/{key}", json=value)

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

    def remember(self, kind, uid):
        self.objects.append({"kind": kind, "id": uid})
        self.api.store_put(STATE_NAMESPACE, REPO, {"objects": self.objects})

    def forget(self):
        self.api.store_delete(STATE_NAMESPACE, REPO)
        self.objects = []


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


def seed(api, state, run_id):
    de_id, ds_id = api.uids(2)
    de_name = f"{PREFIX} {run_id} cases"
    ds_name = f"{PREFIX} {run_id} monthly"
    units, level_label = org_units_for_seed(api)
    state.remember("dataElements", de_id)
    response = api.post(
        "dataElements",
        {
            "id": de_id,
            "name": de_name,
            "shortName": f"E2E {run_id} cases",
            "code": f"E2E_DQH_{run_id}",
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
            "shortName": f"E2E {run_id} monthly",
            "periodType": "Monthly",
            "dataSetElements": [{"dataElement": {"id": de_id}}],
            "organisationUnits": [{"id": u} for u in units],
        },
    )
    response.raise_for_status()
    return {
        "de_id": de_id,
        "de_name": de_name,
        "ds_name": ds_name,
        "level_label": level_label,
    }


# --- checks ----------------------------------------------------------------


def generated(api, de_name):
    return {
        kind: api.find(kind, f"DQ - {de_name}")
        for kind in ("indicators", "predictors", "dataElements")
    }


def check_import(api, results, seeded):
    objects = generated(api, seeded["de_name"])
    counts = {k: len(v) for k, v in objects.items()}
    expected = {"indicators": INDICATOR_COUNT, "predictors": 1, "dataElements": 1}
    results.record("import-metadata-created", counts == expected, f"found {counts}")
    stored = api.store_get(DQ_STORE, "outliers") or []
    ours = [e for e in stored if seeded["de_id"] in e]
    results.record("import-store-entry", len(ours) == 1, f"{len(ours)} outlier entries")
    return objects


def check_expressions(api, results, objects):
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
    results.record("expressions-valid", not bad, "; ".join(bad))


def check_threshold_edit(api, results, seeded, value):
    predictors = api.find("predictors", f"DQ - {seeded['de_name']}")
    names = [p["name"] for p in predictors]
    ok = len(names) == 1 and f"modified-Z {value}" in names[0]
    results.record("edit-threshold-renames-predictor", ok, f"{names}")


def check_removed(api, results, seeded):
    objects = generated(api, seeded["de_name"])
    left = {k: len(v) for k, v in objects.items() if v}
    results.record("remove-deletes-metadata", not left, f"left: {left}")
    stored = []
    for key in DQ_KEYS:
        stored += [
            e
            for e in api.store_get(DQ_STORE, key) or []
            if seeded["de_id"] in e
        ]
    results.record("remove-clears-store", not stored, f"{len(stored)} entries left")


# --- the browser part ------------------------------------------------------


def preview_lists_all(app):
    rows = app.section("Preview", "Import").locator("tbody tr").count()
    # 1 data element, 1 predictor, 5 indicators.
    return rows >= 7, f"{rows} rows"


def drive_app(api, results, env, seeded, app_key, shots):
    new_k = 3.0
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

            app.fill_form(
                data_set=seeded["ds_name"],
                data_element=seeded["de_name"],
                ou_level=seeded["level_label"],
            )
            app.preview()
            results.record("preview-lists-objects", *preview_lists_all(app))
            page.screenshot(path=os.path.join(shots, "preview.png"))

            app.import_previewed()
            ok_cells = app.section("Import results", "Close").get_by_text("OK", exact=True).count()
            results.record("import-steps-ok", ok_cells >= 9, f"{ok_cells} steps OK")
            app.close_results()
            objects = check_import(api, results, seeded)
            check_expressions(api, results, objects)

            app.tab("Configuration")
            app.edit_threshold(seeded["de_name"], new_k)
            check_threshold_edit(api, results, seeded, new_k)

            app.remove(seeded["de_name"], delete_metadata=True)
            page.screenshot(path=os.path.join(shots, "after-remove.png"))
            check_removed(api, results, seeded)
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
        ("indicatorGroup", "indicatorGroups"),
        ("dataElementGroup", "dataElementGroups"),
        ("userGroup", "userGroups"),
    ):
        if base.get(key):
            api.delete(f"{kind}/{base[key]}")
    api.store_delete(DQ_STORE)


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
    info = {"app_version": manifest(env["zip"]).get("version", "")}
    shots = os.path.join(env["results"], "screenshots")
    os.makedirs(shots, exist_ok=True)
    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S")
    state = State(api)
    stage = "setup"
    base_before = None
    try:
        info["server_version"] = api.get("system/info")["version"]
        stage = "cleanup of earlier runs"
        clean_leftovers(api)
        base_before = init_state_snapshot(api)
        stage = "install"
        info["app_key"] = install(api, env["zip"], os.environ.get("APP_KEY"))
        stage = "seeding"
        seeded = seed(api, state, run_id)
    except Exception as error:
        traceback.print_exc()
        write_results(env, results, info, started, error=f"{stage}: {error}")
        return 2

    try:
        drive_app(api, results, env, seeded, info["app_key"], shots)
    finally:
        remove_store_entries(api, [seeded["de_id"]])
        delete_generated(api, seeded["de_name"])
        delete_objects(api, state.objects)
        state.forget()
        undo_app_setup(api, base_before)
        api.delete(f"apps/{info['app_key']}")
        write_results(env, results, info, started)
    return 0 if results.counts()["failed"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
