# Changelog

All notable changes to this project will be documented in this file.

## [1.2.0] - 2026-12-18

### Upgrading

- On the Configuration tab, click **Update configuration** on each card.
- Schedule the flags job after the thresholds job, before analytics.
- Past periods have no flags until you run the threshold group and then the
  flags group for them, one year at a time, outside working hours.
- **DHIS2 2.43.** In DHIS2 2.43.0 to at least 2.43.3, a run of several
  predictors (a predictor group, a scheduler job, or a list of predictors)
  stops after the first predictor that writes values: the later ones fail
  with
  `could not initialize proxy [org.hisp.dhis.expression.Expression#…] - no Session`,
  while the job ends as completed. 2.41 and 2.42 are not affected. On 2.43,
  schedule one predictor per job in a queue; the user docs explain this and
  how to check a job.
  [DHIS2-22657](https://dhis2.atlassian.net/browse/DHIS2-22657).

### Added

- New predictor group **DQ - Data quality predictors (flags)**. The tool
  creates it when it opens on an existing install.
- **Removal with metadata** now renames the data elements that DHIS2 does not
  delete (stored values or their change log, E4030) to
  `DQ - (removed) <name> [<UID>]` and removes them from the tool's group, so
  the same data element can be configured again. The message lists the new
  names. The user docs explain how to delete them later. A data element that
  DHIS2 refuses to delete for another reason, for example because an
  indicator uses it, is not renamed, and the message gives the reason.
- When removal keeps the completeness indicator, the predictor of the
  "reported" flag that it reads stays in the predictor groups, so the
  scheduled job continues to update the flag.
- The preview warns when the data element has aggregation levels. The
  metrics do not support them: the predictors add up all values below the
  chosen level, while analytics shows each level from its own values.
- On DHIS2 2.43, the notice in the preview and the Instructions tab say to
  create one job for each predictor, because a predictor group job stops
  after the first predictor
  ([DHIS2-22657](https://dhis2.atlassian.net/browse/DHIS2-22657)).
- The notice in the preview and the **Update configuration** dialog say that
  completeness of a total with **Count as complete when any category option
  combo has a value** shows 0 % until you fill in past periods.

### Changed

- **Stored flags ("v1.5").** The predictors now store, for each facility and
  period, the outlier value, whether the facility reported in all and in any
  of the last 12 months (4 quarters), and, for the total of a disaggregated
  data element, whether the facility reported. The indicators count or sum
  these flags, so all five metrics are correct in quarters, six-month periods
  and years. The `subExpression()` indicators and the period guard of 1.1.0
  are gone.
- A configuration now has 4 predictors, 4 data elements and 5 indicators
  (5, 5 and 5 for a total of a disaggregated data element). The flag data
  elements are not in any data set and never store zeros.
- Two predictor jobs before analytics: the thresholds group (relative start
  -365 days), then the new flags group **DQ - Data quality predictors
  (flags)** (relative start -122 days, -183 days if any data set is quarterly).
- Values in the period type of the data set differ from 1.1.0: consistency
  has no history check (new facilities count as not consistent), outliers
  (%) and excluding outliers (%) include values without a threshold, and the
  indicators show 0 % instead of no value where values were reported but
  nothing is stored. Completeness shows 0 % instead of no value where
  reports were expected but nothing was reported. Thresholds and outliers are calculated per attribute
  option.
- **Update configuration** (was **Update expressions**) on the Configuration
  tab now also updates 1.1.0 configurations: it adds the flag predictors and
  data elements and rewrites the indicators in place. Indicator names and
  UIDs, and the threshold objects, are kept. The marker is now **Outdated
  configuration**.
- The preview explains the predictor jobs and how to fill in past periods.
  The attribute combination warning describes the new behaviour.
- User documentation: stored flags, scheduling, filling in past periods,
  differences from 1.1.0, limits, updating 1.x configurations, and adopting
  the objects of configurations from before 1.0. `docs/developer/hybrid-templates.md`
  describes the new design.
- User documentation, limits: no breakdown by the source data element's categories, a
  different schedule for each predictor job on DHIS2 v43, moved or closed
  facilities, stored zeros, data outside the data set's org units,
  aggregation levels and rounding.

### Fixed

- The preview no longer crashes on an instance without a percentage (factor 100) indicator type; it says which indicator type is missing.
- The preview no longer crashes when the proxy disaggregation is not a
  valid combination of the data element's categories (a combination left
  behind after the categories changed). It names the combination and
  refuses it.
- The description of the counted completeness indicator no longer says that
  each value counts once per organisation unit and period. It counts stored
  values, so values in several disaggregations or above the configured level
  count more than once. The user docs explain when this happens.
- With two configurations of one data element (a disaggregation and the
  total), removing or updating one no longer removes or rewrites the
  completeness entry of the other.
- **Edit** (outlier threshold) now also updates the stored generator text in
  the data store, so it stays in step with the predictor.
- The Instructions tab and the notice in the preview give the same window
  for the flags job as the user docs: one flags job serves every
  configuration, so -183 days if any configured data set is quarterly.

### Security

- Dependencies updated: `@dhis2/cli-app-scripts` 12.11.9, `@dhis2/ui` 10.22, `@dhis2/app-runtime`
  3.17.6, `react-router-dom` 7.18.7 (fixes a high-severity advisory in react-router), vite 7.3.8.
- pnpm overrides for patched versions of `form-data` 2.x, `qs` 6.x and `loader-utils` 1.x, used by
  the build tooling.
- `pnpm audit`: 127 advisories before, 57 after. All remaining ones are in the build tooling of
  `@dhis2/cli-app-scripts` and need major updates there, except one moderate i18next advisory
  through `@dhis2/d2-i18n`, which pins i18next 10 in its newest release.

## [1.1.0] - 2026-11-29

### Upgrading

- Existing configurations keep working, and the tool can still edit and
  remove them. The Configuration tab marks them **Expressions outdated**;
  click **Update expressions** to get the new expressions.
- After the update, quarterly and yearly charts of these indicators
  change: completeness shows the correct value, the other indicators show
  no value. Tell the users of such charts and dashboards.

### Added

- **Quarterly data sets.** Threshold from the previous 8 quarters,
  consistency over the last 4 quarters. Monthly stays at 12 months for
  both.
- **Minimum history for outlier thresholds:** a facility gets a threshold only
  when 6 of the previous 12 months (4 of 8 quarters) have a value. Thresholds
  from fewer months flagged many normal values.
- User docs: hints for converting configurations from before 1.0 by hand.
- **Update expressions** on the Configuration tab, for configurations
  created with 1.0.x. It rewrites the indicators in place; names and IDs
  stay the same.
- A warning in the preview for data sets with an attribute combination:
  outlier thresholds are added up across attribute options.
- The configuration details show the period type.

### Changed

- The app is now called **Data Quality Configuration Tool** in the DHIS2 app
  menu (was "DQ Metrics Configuration Tool"). The app key is unchanged.
- User documentation moved to `docs/user/`, following the
  reference-tool-conventions layout, with new screenshots.
- The end-to-end suite moved to `e2e/` and now follows the conventions'
  `e2e/run.sh` contract (Python and Playwright).
- CI and release workflows updated to the current reference-tool-conventions
  templates.
- **Correct or blank in longer periods.** Completeness now counts values
  (`.aggregationType(COUNT)`) when there is at most one value per facility
  and period, so it is correct in quarters and years, and for data sets
  with an attribute combination. The other indicators, and completeness
  for "any disaggregation", show no value in periods longer than the data
  set's, instead of a wrong value. Values in the data set's period type
  do not change.
- Data sets with other period types, including weekly, are disabled in
  the form. Before, the tool warned and generated monthly metadata.
- The details toggle on a configuration reads **Hide details** while open.
- Import steps are translatable; the data store step is now called
  **Save configuration**.
- Linting and formatting use Ultracite (Oxlint and Oxfmt) over the DHIS2
  house style, following reference-tool-conventions.

## [1.0.1] - 2026-09-15

### Upgrading

- Existing configurations are unaffected: the new indicator is only added
  to configurations created from 1.0.1 onwards. To add it to a
  configuration created with 1.0.0, remove and re-create that
  configuration, or add the indicator by hand (its expressions are in
  `docs/developer/hybrid-templates.md`).

### Added

- **"Outlier values" indicator** in the outliers metadata, replacing the
  outlier-values data element the pre-platform tool maintained with a
  predictor. It reports the reported value itself whenever that value
  exceeds the outlier threshold and is blank otherwise, so a facility ×
  month pivot lists only the outlying values, and it aggregates to their
  sum. A configuration now generates 7 objects instead of 6 (5 indicators,
  1 predictor, 1 data element); removal deletes 5 indicators.
- The configuration now requires the instance to have an **indicator type
  with factor 1** (e.g. "Number"), which this indicator uses so the values
  are reported as-is rather than multiplied by 100. Preview reports a clear
  error if the instance has none.

### Changed

- Verified on DHIS2 2.40.12, 2.41.10, 2.42.6 and 2.43.1, and against a
  live pivot table on a real database, where the new indicator reproduced
  the previous values exactly (41 of 41 displayed cells, unchanged totals).

## [1.0.0] - 2026-08-17

### Upgrading

- Requires DHIS2 2.41 or later.

### Added

- i18n support (all UI strings translatable via the standard platform workflow).
- End-to-end test suite at `tests/e2e/lifecycle.sh` (parameterized by instance URL; frame-aware for 2.42+).
- Unit tests for the domain logic (`pnpm test`, Jest): template substitution and truncation quirks, conflict detection (incl. comma names), import step sequencing and group splitting, all deletion safety gates (incl. the app-edit timezone case), and threshold editing.

### Changed

- **Migrated to the DHIS2 App Platform** (React 18, TypeScript, `@dhis2/ui`, `@dhis2/app-runtime`, TanStack Query). Replaces the vanilla-JS/webpack build. The dataStore format and metadata groups are unchanged and fully compatible with configurations created by earlier versions.
- **New configurations use hybrid subExpression templates.** Per configured
  data element the tool now generates one outlier-threshold predictor + data
  element and four `subExpression()` indicators — 6 objects instead of up
  to 20. Consistency and completeness are computed at analytics query time
  (no scheduled job, no stale intermediate values); only the outlier
  threshold still needs a predictor job, now a single predictor with no
  ordering constraints. Requires DHIS2 2.40.2+. Configurations created by
  the pre-platform tool keep working and remain viewable, editable and
  removable. See `docs/developer/hybrid-templates.md`.
- **New "outlier values" indicator**, replacing the outlier-values data
  element the pre-platform tool maintained with a predictor: it reports the
  reported value itself whenever it exceeds the threshold and is blank
  otherwise, so a facility × month pivot lists only the outlying values,
  and it aggregates to their sum. It uses a factor-1 indicator type (the
  configuration now requires the instance to have one), so the values are
  reported as-is rather than ×100.
- **New default outlier method: modified Z-score** (`median + k·MAD/0.6745`,
  default k = 3.5, range 2.5–5.0). Mean + k·SD remains available
  (default 3.0, range 2.0–4.0).
- One consistent null rule for the generated metrics: blank when the
  metric's inputs are missing, 0 only when computed and genuinely zero.
  Fixes the first reported month always showing as 100% outliers, and
  facilities without 12 months of history dragging aggregated consistency
  to 0%.
- Tested on DHIS2 2.41–2.43 (including the 2.42+ global shell).
- Build with `pnpm run build`; the installable zip is written to `build/bundle/`.
- User manual rewritten for the new UI and templates, with screenshots
  captured on DHIS2 2.43.1.

### Fixed

- **"Also delete the generated DHIS2 metadata" now works.** Previously the ownership safety check ran after the app had already removed the objects from its own groups, so deletion was always skipped.
- **Removed a destructive "dry-run" safety check.** DHIS2 ignores `dryRun=true` for DELETE metadata imports and deletes the objects for real (verified on 2.41.9). External references are now caught by the real, per-type atomic delete instead.
- **Outlier metadata can be deleted after editing the threshold.** App edits are recorded in the dataStore and no longer trip the "modified after creation" safety check.
- Form selects now surface loading errors instead of showing an empty list.
- Switching tabs no longer discards the form or an un-imported preview.
- The pre-import conflict check now also works for metadata names containing commas.
- Names containing `<`, `&` etc. are no longer HTML-escaped in dialogs and notifications.
- Deleting metadata after an in-app threshold edit now works in every timezone: the edit timestamp is taken from the DHIS2 server rather than the browser clock (DHIS2 returns zone-less dates, so client timestamps skewed the safety check by the timezone offset).
