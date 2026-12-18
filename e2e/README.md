> [!WARNING]
> The suite creates and deletes metadata, installs and uninstalls the app, and writes to the data store. Run it only against a throwaway DHIS2 instance that you can reset or recreate.

# End-to-end suite

The suite follows the end-to-end contract in [reference-tool-conventions TESTING.md](https://github.com/dhis2-utils/reference-tool-conventions/blob/main/TESTING.md) (contract version 1).

## What it tests

1. Installs the app zip.
2. Creates a data element in each of three data sets: monthly, quarterly and weekly. Each data set is assigned to two organisation units. All names start with `E2E dq-helper` and a run id.
3. In the browser: opens the app, initialises the data store if needed, and checks that the weekly data set is disabled.
4. Configures the monthly data element, previews and imports.
5. Checks on the server: the 5 indicators, the 4 predictors and the 4 data elements exist, the predictors and the consistency indicator use the monthly windows, the indicators count or sum the stored flags (no `subExpression`, no period guard), the data store holds the configuration, and the server accepts every generated expression.
6. Changes the outlier threshold, and checks that the threshold predictor is renamed.
7. Makes the configuration look as version 1.1 left it (no flag objects, expression version 2), checks that the card offers **Update configuration**, runs the update and checks the objects and expressions again.
8. Removes the configuration with its metadata, and checks that the metadata and the data store entry are gone. After steps 6 and 7 this also checks that the safety checks accept the tool's own edits.
9. Repeats steps 4, 5 and 8 for the quarterly data element.
10. Deletes what it created, undoes the app's initialisation if the run did it, and uninstalls the app.

The suite does not run predictors or analytics; the values are checked separately (see `docs/developer/hybrid-templates.md`, "Validation trail").

The suite records what it creates in the data store, at `e2e-state/tool-dq-helper`, before it creates it. It also records there when the run is about to initialise the app. The next run deletes anything an interrupted run left behind, and undoes that initialisation.

## Get a throwaway instance

See [DHIS2 in Docker](https://developers.dhis2.org/docs/tutorials/dhis2-docker/) on the developer portal. Any database with organisation units works, for example the Sierra Leone demo database.

## Run it

1. Install the dependencies: `pip install -r e2e/requirements.txt` and `python3 -m playwright install chromium`.
2. Build the app: `pnpm run build`.
3. Run the suite:

```sh
mkdir -p /tmp/dq-e2e
DHIS2_URL=http://localhost:8080 DHIS2_USER=admin DHIS2_PASS=district \
LABEL=2.42 RESULTS_DIR=/tmp/dq-e2e APP_ZIP=$PWD/build/bundle/tool-dq-helper-<version>.zip \
  e2e/run.sh
```

The user needs the `ALL` authority. The suite writes `results.json`, `suite.log` and screenshots to `RESULTS_DIR`. It exits with 0 when every test passed, 1 when a test failed, and 2 when it could not run.

## Screenshots for the user documentation

`capture_screenshots.py` captures the screenshots in `docs/user/resources/images/tool-dq-helper/`. Run it against a throwaway instance with the Sierra Leone demo database and the app installed. It leaves three configurations behind, so reset the instance afterwards.

```sh
DHIS2_URL=http://localhost:8080 DHIS2_USER=admin DHIS2_PASS=district \
  python3 e2e/capture_screenshots.py docs/user/resources/images/tool-dq-helper
```
