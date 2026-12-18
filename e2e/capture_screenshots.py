"""Capture the screenshots for the user documentation.

Run against a throwaway DHIS2 instance with the Sierra Leone demo database
and the app installed. It creates three configurations and leaves them in
place, so reset the instance afterwards.

    DHIS2_URL=http://localhost:8080 DHIS2_USER=admin DHIS2_PASS=district \\
      python3 e2e/capture_screenshots.py docs/user/resources/images/tool-dq-helper
"""

import os
import re
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

import dq_ui

APP_KEY = os.environ.get("APP_KEY", "tool-dq-helper")
PREVIEW_HEADING = re.compile(r"^Preview$")
PREVIEW_MAX_HEIGHT = 1600

MAIN = {
    "data_set": "Child Health",
    "data_element": "Measles doses given",
    "disaggregation": dq_ui.TOTAL,
    "proxy": "Fixed, <1y",
    "ou_level": "Level 4 - Facility",
}
SECOND = {
    "data_set": "Reproductive Health",
    "data_element": "ANC 1st visit",
    "disaggregation": "Fixed",
    "ou_level": "Level 4 - Facility",
}
THIRD = {
    "data_set": "Mortality < 5 years",
    "data_element": "Measles (Deaths < 5 yrs)",
    "ou_level": "Level 4 - Facility",
    "method": dq_ui.METHOD_SD,
    "k": 3.0,
}


def capture(out):
    base = os.environ["DHIS2_URL"]
    user = os.environ["DHIS2_USER"]
    password = os.environ["DHIS2_PASS"]
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)

    with sync_playwright() as p:
        browser = p.chromium.launch()
        context = browser.new_context(viewport={"width": 1280, "height": 800})
        dq_ui.login(context, base, user, password)
        major, _ = dq_ui.server_major(base, context)
        page = context.new_page()
        app = dq_ui.App(page, base, APP_KEY)

        def shot(name, element=None):
            path = out / f"{name}.png"
            if element is None:
                page.screenshot(path=path, animations="disabled")
            else:
                # Cards can be taller than the window: enlarge it, then clip.
                page.set_viewport_size({"width": 1280, "height": 3000})
                app.settle()
                box = element.bounding_box()
                page.screenshot(path=path, clip=box, animations="disabled")
                page.set_viewport_size({"width": 1280, "height": 800})
            print("captured", path)

        def shot_form(name):
            """The whole page, with the window tall enough for the form."""
            path = out / f"{name}.png"
            form = app.root.locator("h2", has_text="Configure data quality metadata")
            page.set_viewport_size({"width": 1280, "height": 3000})
            app.settle()
            box = form.first.locator("xpath=..").bounding_box()
            height = int(box["y"] + box["height"] + 24)
            page.set_viewport_size({"width": 1280, "height": max(height, 800)})
            app.settle()
            page.screenshot(path=path, animations="disabled")
            page.set_viewport_size({"width": 1280, "height": 800})
            print("captured", path)

        def shot_preview(name):
            """The Preview panel, from its heading to the end of the Outliers
            tables, at most PREVIEW_MAX_HEIGHT pixels: the full preview is
            too tall to read in the documentation."""
            path = out / f"{name}.png"
            heading = app.root.locator("h3").filter(has_text=PREVIEW_HEADING).first
            panel = heading.locator("xpath=..")
            outliers = panel.locator("h4").filter(has_text="Outliers").first
            page.set_viewport_size({"width": 1280, "height": 3000})
            app.settle()
            p_box = panel.bounding_box()
            o_box = outliers.locator("xpath=..").bounding_box()
            height = min(o_box["y"] + o_box["height"] + 16 - p_box["y"], PREVIEW_MAX_HEIGHT)
            clip = {"x": p_box["x"], "y": p_box["y"], "width": p_box["width"], "height": height}
            page.screenshot(path=path, clip=clip, animations="disabled")
            page.set_viewport_size({"width": 1280, "height": 800})
            print("captured", path)

        app.open(major)
        if app.initialise_if_needed():
            # Reload, so the "Initialisation complete" alert is not in the shots.
            app.open(major)
        shot("add-new-empty")

        # Filter the data set list.
        app.field(dq_ui.LABEL_DATA_SET).locator(dq_ui.SELECT_INPUT).click()
        app.root.locator(dq_ui.FILTER_INPUT).fill("Child")
        app.settle()
        shot("filter-data-set")
        page.keyboard.press("Escape")

        names = {
            "after-dataset": "after-data-set",
            "total-completeness": "total-completeness",
        }
        app.fill_form(**MAIN, shoot=lambda n: shot(names[n]))
        shot_form("form-complete")
        app.preview()
        shot_preview("preview")
        app.import_previewed()
        shot("import-results", app.section("Import results", "Close"))
        app.close_results()

        for config in (SECOND, THIRD):
            app.tab("Add new")
            app.fill_form(**config)
            app.preview()
            app.import_previewed()
            app.close_results()

        app.tab("Configuration")
        shot("configuration")
        app.toggle_details(MAIN["data_element"])
        shot("configuration-details")
        app.toggle_details(MAIN["data_element"])

        app.edit_threshold(MAIN["data_element"], 3.0, save=False)
        shot("edit-threshold")
        app.root.get_by_role("button", name="Cancel").first.click()

        # Remove the third configuration but keep its metadata, then
        # configure it again: the preview then shows name conflicts.
        app.remove(THIRD["data_element"], delete_metadata=False, confirm=False)
        shot("remove-dialog")
        dialog = app.root.get_by_role("dialog")
        dialog.get_by_role("button", name="Remove").click()
        dialog.wait_for(state="detached", timeout=120_000)
        app.settle()
        # Reload, so the form starts empty and lists the data element again.
        app.open(major)
        app.tab("Add new")
        app.fill_form(**THIRD)
        app.preview()
        shot_preview("preview-conflicts")
        browser.close()


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: capture_screenshots.py <output directory>")
    capture(sys.argv[1])
