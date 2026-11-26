# End-to-end suite

> [!WARNING]
> The suite creates and deletes metadata, installs and uninstalls the app, and writes to the data store. Run it only against a throwaway DHIS2 instance that you can reset or recreate.

The suite follows the end-to-end contract in [reference-tool-conventions TESTING.md](https://github.com/dhis2-utils/reference-tool-conventions/blob/main/TESTING.md) (contract version 1).

## What it tests

1. Installs the app zip.
2. Creates a data element and a monthly data set assigned to two organisation units. All names start with `E2E dq-helper` and a run id.
3. In the browser: opens the app, initialises the data store if needed, configures the data element, previews and imports.
4. Checks on the server: the 5 indicators, the predictor and the data element exist, the data store holds the configuration, and the server accepts every generated expression.
5. Changes the outlier threshold, and checks that the predictor is renamed.
6. Removes the configuration with its metadata, and checks that the metadata and the data store entry are gone.
7. Deletes what it created, undoes the app's initialisation if the run did it, and uninstalls the app.

The suite records what it creates in the data store, at `e2e-state/tool-dq-helper`, before it creates it. The next run deletes anything an interrupted run left behind.

## Get a throwaway instance

See [DHIS2 in Docker](https://developers.dhis2.org/docs/tutorials/dhis2-docker/) on the developer portal. Any database with organisation units works, for example the Sierra Leone demo database.

## Run it

1. Install the dependencies: `pip install -r e2e/requirements.txt` and `python3 -m playwright install chromium`.
2. Build the app: `pnpm run build`.
3. Run the suite:

```sh
mkdir -p /tmp/dq-e2e
DHIS2_URL=http://localhost:8080 DHIS2_USER=admin DHIS2_PASS=district \
LABEL=2.42 RESULTS_DIR=/tmp/dq-e2e APP_ZIP=$PWD/build/bundle/tool-dq-helper-1.0.1.zip \
  e2e/run.sh
```

The user needs the `ALL` authority. The suite writes `results.json`, `suite.log` and screenshots to `RESULTS_DIR`. It exits with 0 when every test passed, 1 when a test failed, and 2 when it could not run.

## Screenshots for the user documentation

`capture_screenshots.py` captures the screenshots in `docs/user/resources/images/tool-dq-helper/`. Run it against a throwaway instance with the Sierra Leone demo database and the app installed. It leaves three configurations behind, so reset the instance afterwards.

```sh
DHIS2_URL=http://localhost:8080 DHIS2_USER=admin DHIS2_PASS=district \
  python3 e2e/capture_screenshots.py docs/user/resources/images/tool-dq-helper
```
