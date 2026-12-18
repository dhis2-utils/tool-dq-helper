# Data Quality Configuration Tool

> ![Maturity: Validated](https://img.shields.io/badge/maturity-Validated-yellow)  
> Intended use: configure data quality metrics (outliers, consistency, completeness) as DHIS2 metadata.  
> Maintainers: HISP Centre implementation team.

> [!WARNING]
> This tool is for system administrators. It creates and deletes metadata (indicators, predictors and data elements). Try it on a development instance before you use it on a production instance.

For a chosen data element, the Data Quality Configuration Tool creates the predictors, data elements, and indicators that monitor outliers, consistency of reporting, and completeness.

The user documentation is in [docs/user/](docs/user/tool-dq-helper.md). It covers installation, use and known limitations. The design of the generated metadata is explained in [docs/developer/hybrid-templates.md](docs/developer/hybrid-templates.md).

## Supported DHIS2 versions

DHIS2 2.41 and later (`minDHIS2Version` in `d2.config.js`). The end-to-end suite in `e2e/` runs on the last three DHIS2 majors.

Version 1.2.0 was tested on DHIS2 2.41.11, 2.42.7.1 and 2.43.3 with PostgreSQL, and on 2.43.3 with Doris.

On DHIS2 2.43, runs of several predictors stop early: see the [known limitation (DHIS2-22657)](docs/user/tool-dq-helper.md#tool-dq-helper-limitations) in the user documentation.

## Prerequisites

- Node.js 22 and pnpm (the version is pinned in `packageManager` in `package.json`).
- A DHIS2 instance to run against. For a local instance, see [DHIS2 in Docker](https://developers.dhis2.org/docs/tutorials/dhis2-docker/).

The app is built on the [DHIS2 App Platform](https://developers.dhis2.org/docs/app-platform/getting-started/) (React, `@dhis2/ui`, `@dhis2/app-runtime`).

## Install the dependencies

```sh
pnpm install
```

## Start the app against a local instance

```sh
pnpm start --proxy http://localhost:8080
```

The dev server starts on http://localhost:3000. The proxy handles authentication against the DHIS2 instance.

## Test, lint and build

```sh
pnpm test             # unit tests
pnpm run lint         # Ultracite check (Oxlint and Oxfmt)
pnpm exec tsc --noEmit
pnpm run build        # writes build/bundle/tool-dq-helper-<version>.zip
```

The unit tests include a live test that is skipped unless `LIVE_DHIS2` and `LIVE_AUTH` are set. It runs the whole configuration lifecycle against a real instance that holds the live-test fixture. Create the fixture once on a blank instance (needs Python 3 and `requests`), then run the test:

```sh
DHIS2_URL=http://localhost:8080 DHIS2_USER=admin DHIS2_PASS=district python3 scripts/live-test/fixture.py
LIVE_DHIS2=http://localhost:8080 LIVE_AUTH=admin:district pnpm test -- live
```

The end-to-end suite drives the built app in a browser. See [e2e/README.md](e2e/README.md).

> [!WARNING]
> The live test and the end-to-end suite create and delete metadata. Run them only against a throwaway instance.

## Make a release

Follow the [release workflow](https://github.com/dhis2-utils/reference-tool-conventions/blob/main/RELEASE-WORKFLOW.md): bump `version` in `package.json`, add a section to `CHANGELOG.md`, merge to `main`, then push a `v<version>` tag. The release workflow builds the zip and attaches it to a GitHub release.

## License

BSD-3-Clause. © University of Oslo.
