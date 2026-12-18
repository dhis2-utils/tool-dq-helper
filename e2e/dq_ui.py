"""Browser driver for the Data Quality Configuration Tool.

Shared by the end-to-end suite (suite.py) and the screenshot capture
(capture_screenshots.py). Works on DHIS2 2.41 and earlier, where the app is
served at the top level, and on 2.42 and later, where the global shell
serves it inside an iframe.
"""

import base64
import time

SELECT_FIELD = '[data-test="dhis2-uiwidgets-singleselectfield"]'
SELECT_INPUT = '[data-test="dhis2-uicore-select-input"]'
SELECT_OPTION = '[data-test="dhis2-uicore-singleselectoption"]'
FILTER_INPUT = 'input[placeholder="Type to filter options"]'
LOADING = '[data-test="dhis2-uicore-circularloader"]'
ALERT = '[data-test="dhis2-uicore-alertbar"]'

LABEL_DATA_SET = "Data set"
LABEL_DATA_ELEMENT = "Data element"
LABEL_DISAGGREGATION = "Disaggregation"
LABEL_PROXY = "Disaggregation to use as proxy"
LABEL_OU_LEVEL = "Organisation unit level"
LABEL_METHOD = "Outlier detection method"
TOTAL = "Total (all disaggregations combined)"
METHOD_MODZ = "Modified Z-score (recommended)"
METHOD_SD = "Standard deviations from mean"
PROXY_APPROACH = "Use one category option combo as proxy"
ANY_APPROACH = "Count as complete when any category option combo has a value"


def login(context, base_url, user, password):
    """Get a session cookie with a Basic-auth GET /api/me."""
    token = base64.b64encode(f"{user}:{password}".encode()).decode()
    response = context.request.get(
        f"{base_url}/api/me", headers={"Authorization": f"Basic {token}"}
    )
    if response.status != 200:
        raise RuntimeError(f"login failed: GET /api/me returned {response.status}")


def server_major(base_url, context):
    info = context.request.get(f"{base_url}/api/system/info").json()
    return int(info["version"].split(".")[1]), info["version"]


class App:
    """The app opened in a page, with the right frame resolved."""

    def __init__(self, page, base_url, app_key):
        self.page = page
        self.base_url = base_url
        self.app_key = app_key
        self.root = page

    def open(self, major):
        if major >= 42:
            self.page.goto(f"{self.base_url}/apps/{self.app_key}")
            self.page.wait_for_selector("iframe", timeout=60_000)
            self.root = self.page.frame_locator("iframe").first
        else:
            self.page.goto(f"{self.base_url}/api/apps/{self.app_key}/index.html")
            self.root = self.page
        self.root.get_by_role("tab", name="Add new").or_(
            self.root.get_by_role("button", name="Initialise now")
        ).or_(self.root.get_by_role("button", name="Initialise")).first.wait_for(
            timeout=90_000
        )

    # --- generic helpers -------------------------------------------------

    def settle(self, timeout=60_000):
        """Wait until no loader is visible."""
        deadline = time.time() + timeout / 1000
        time.sleep(0.5)
        while time.time() < deadline:
            if self.root.locator(LOADING + ":visible").count() == 0:
                return
            time.sleep(0.5)
        raise TimeoutError("app still loading")

    def field(self, label):
        return (
            self.root.locator(SELECT_FIELD)
            .filter(has=self.root.get_by_text(label, exact=True))
            .first
        )

    def choose(self, label, option, use_filter=True):
        self.field(label).locator(SELECT_INPUT).click()
        if use_filter and self.root.locator(FILTER_INPUT).count() > 0:
            self.root.locator(FILTER_INPUT).fill(option)
        self.root.locator(SELECT_OPTION).filter(
            has=self.root.get_by_text(option, exact=True)
        ).first.click()
        self.settle()

    def tab(self, name):
        self.root.get_by_role("tab", name=name).click()
        self.settle()

    # --- app flows -------------------------------------------------------

    def initialise_if_needed(self):
        dialog_button = self.root.get_by_role("button", name="Initialise", exact=True)
        if dialog_button.count() == 0:
            gate = self.root.get_by_role("button", name="Initialise now")
            if gate.count() == 0:
                return False
            gate.click()
        dialog_button.click()
        self.root.get_by_role("tab", name="Add new").wait_for(timeout=90_000)
        self.settle()
        return True

    def fill_form(
        self,
        data_set,
        data_element,
        ou_level,
        disaggregation=None,
        proxy=None,
        method=METHOD_MODZ,
        k=None,
        shoot=None,
    ):
        """Fill the Add new form. `shoot(name)` is called at the points the
        user documentation illustrates."""
        shoot = shoot or (lambda _name: None)
        self.choose(LABEL_DATA_SET, data_set)
        shoot("after-dataset")
        self.choose(LABEL_DATA_ELEMENT, data_element)
        if disaggregation:
            self.choose(LABEL_DISAGGREGATION, disaggregation)
            # The label carries " — from data set override" when the data set overrides the combo
            if disaggregation.startswith(TOTAL):
                if proxy:
                    self.root.get_by_text(PROXY_APPROACH, exact=True).click()
                    self.choose(LABEL_PROXY, proxy)
                else:
                    self.root.get_by_text(ANY_APPROACH, exact=True).click()
                shoot("total-completeness")
        self.choose(LABEL_OU_LEVEL, ou_level, use_filter=False)
        if method != METHOD_MODZ:
            self.choose(LABEL_METHOD, method, use_filter=False)
        if k is not None:
            box = self.root.locator('input[type="number"]').filter(visible=True).first
            box.fill(str(k))

    def preview(self):
        self.root.get_by_role("button", name="Preview").click()
        self.root.get_by_role("button", name="Import").first.wait_for(
            timeout=60_000
        )
        self.settle()

    def import_previewed(self):
        self.root.get_by_role("button", name="Import").first.click()
        self.root.get_by_role("dialog").get_by_role("button", name="Import").click()
        self.root.get_by_text("Import results").first.wait_for(timeout=180_000)
        self.settle()

    def close_results(self):
        self.root.get_by_role("button", name="Close").first.click()
        self.settle()

    def card(self, data_element):
        """The Configuration tab card of one data element."""
        return self.root.get_by_text(data_element, exact=True).filter(visible=True).first.locator(
            "xpath=ancestor::div[.//button[normalize-space()='Remove']"
            " and .//*[contains(normalize-space(.), 'details')]][1]"
        )

    def section(self, heading, button):
        """The panel under a heading that holds the given button."""
        return self.root.get_by_text(heading, exact=True).filter(visible=True).first.locator(
            f"xpath=ancestor::div[.//button[normalize-space()='{button}']][1]"
        )

    def toggle_details(self, data_element):
        self.card(data_element).get_by_text("details").first.click()
        self.settle()

    def card_names(self):
        return self.root.locator("h2, h3, h4").all_inner_texts()

    def edit_threshold(self, data_element, value, save=True):
        self.card(data_element).get_by_role("button", name="Edit").click()
        self.root.locator('input[type="number"]').filter(visible=True).first.fill(str(value))
        if save:
            self.root.get_by_role("button", name="Save").click()
            self.settle()

    def update_expressions(self, data_element):
        self.card(data_element).get_by_role("button", name="Update configuration").click()
        dialog = self.root.get_by_role("dialog")
        dialog.get_by_role("button", name="Update", exact=True).click()
        dialog.wait_for(state="detached", timeout=120_000)
        self.settle()

    def remove(self, data_element, delete_metadata, confirm=True):
        self.card(data_element).get_by_role("button", name="Remove").click()
        dialog = self.root.get_by_role("dialog")
        dialog.wait_for()
        if delete_metadata:
            dialog.locator('input[type="checkbox"]').check()
        if confirm:
            dialog.get_by_role("button", name="Remove").click()
            dialog.wait_for(state="detached", timeout=300_000)
            self.settle(timeout=300_000)
