# Metadata design: stored flags (v1.5, tool version 1.2)

**Applies from:** tool version 1.2.0 (`EXPR_VERSION` 3), November 2026.
**Affects:** metadata generated for new configurations, and configurations
updated from 1.0.x and 1.1.0 with **Update configuration**. Configurations
created before 1.0 stay viewable, editable and removable, and are not
converted.

The file name is historical: it described the 1.0 "hybrid" layout, which
this design replaces.

## History, in short

| Version | Layout                                                                                       | Problem                                                                                                                                                              |
| ------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| < 1.0   | Up to 8 predictors and 8 data elements per data element, chained, stored flags               | `organisationUnitDescendants: SELECTED` writes nothing on 2.43 (DHIS2-21966); outlier generator compared against a missing threshold as 0; many intermediate objects |
| 1.0     | "Hybrid": 1 threshold predictor; the metrics are `subExpression()` indicators                | A subexpression is evaluated per facility per _query_ period: correct only in the data set's own period type                                                         |
| 1.1     | As 1.0, plus a `[days]` period guard (blank in longer periods) and COUNT completeness        | DQ reviews are quarterly and annual; blank is not good enough                                                                                                        |
| 1.2     | **v1.5**: the 1.1 threshold, plus stored per-facility flags that the indicators count or sum | Stored values can go out of date outside the job window (see "Limits")                                                                                               |

The decision record is `dq-config-v15.md` and `decisions-2026-11-26.md`
(round 5) in the project folder, outside this repository.

## Principles

1. Store a value only where analytics cannot count it. Completeness of a
   data element without disaggregation, or of one disaggregation, needs
   nothing stored: `.aggregationType(COUNT)` counts facility-periods.
2. Store facility-period values, never period results.
3. Never depend on a stored zero, and never on zeros reaching analytics.
   Flags are stored only when true (1, or the outlier value). Every data
   element that a predictor writes sets `zeroIsSignificant: false`
   explicitly in its template; a unit test checks this for every template,
   period profile and option. Where nothing stored must read as 0 %, the
   numerator uses `firstNonNull(…, 0)`.
4. Denominators count what was reported, not stored zeros.

## Objects per configuration

`X` is the assessed item: the data element total, or `DE.COC` for "one
disaggregation monitored". `THR` is the threshold data element. `N` is the
consistency window. Placeholder keys are in brackets.

| Object                                   | Generator                                                | Samples | Missing value strategy                                                  | Created for                   |
| ---------------------------------------- | -------------------------------------------------------- | ------- | ----------------------------------------------------------------------- | ----------------------------- |
| Threshold (`§PD/DE_THRESHOLD_V2§`)       | `if(count(#{X}) >= MIN, <modified Z or mean + k·SD>, 0)` | 12 / 8  | `SKIP_IF_ANY_VALUE_MISSING` (mod. Z), `SKIP_IF_ALL_VALUES_MISSING` (SD) | all                           |
| Value if outlier (`§PD/DE_OUTLIERS_V3§`) | `if(isNotNull(#{THR}) && #{X} > #{THR}, #{X}, 0)`        | 0       | `SKIP_IF_ALL_VALUES_MISSING`                                            | all                           |
| Reported in all (`§PD/DE_CONS_ALL_V3§`)  | `if(sum(if(isNotNull(#{X}),1,0)) == N,1,0)`              | N       | `SKIP_IF_ALL_VALUES_MISSING`                                            | all                           |
| Reported in any (`§PD/DE_CONS_ANY_V3§`)  | `if(isNotNull(sum(#{X})),1,0)`                           | N       | `SKIP_IF_ALL_VALUES_MISSING`                                            | all                           |
| Reported, total (`§PD/DE_REPORTED_V3§`)  | `if(isNotNull(#{DE}), 1, 0)`                             | 0       | `SKIP_IF_ALL_VALUES_MISSING`                                            | "any disaggregation", "proxy" |

All predictors: period type of the data set, the data collection level,
`organisationUnitDescendants: DESCENDANTS` (SELECTED writes nothing on
2.43), annual samples 0, skip 0, default output category option combo.

Output data elements: aggregate, `NUMBER` (threshold `INTEGER_ZERO_OR_POSITIVE`),
aggregation `SUM`, default category combination, `zeroIsSignificant: false`,
**not in any data set**. On 2.43.2.1 predictors write and soft-delete values
of data elements in no data set; E8003 applies to the data value APIs, not
to predictors.

`isNotNull(#{THR})` in the outlier generator is required: in a predictor a
missing threshold reads as 0, so without it every value in a facility's
first periods (no threshold yet, by design) is stored as an outlier. The
pre-1.0 generator had this defect.

Per configuration: 4 predictors, 4 data elements and 5 indicators; 5, 5 and
5 for "Total, any disaggregation" and "Total, one disaggregation as proxy".

### Where the "reported" flag lives

The reported flag is part of the **outlier** configuration (its source is the
outlier source, the total), because outliers (%) uses it for both "any" and
"proxy". The "any disaggregation" completeness indicator also reads it; its
configuration records the same UID under `§DE_REPORTED_V3§`, which is not in
the completeness label map, so it is not a deletion candidate there. Removal
deletes completeness first, and keeps the flag (data element and predictor)
when the completeness indicator stays.

### Period profiles

| Period type | Threshold samples (minimum) | Consistency window | Flags job relative start |
| ----------- | --------------------------- | ------------------ | ------------------------ |
| Monthly     | 12 (6)                      | 12                 | -92 days                 |
| Quarterly   | 8 (4)                       | 4                  | -183 days                |

Wording that depends on the period type is in text placeholders (`§PERIOD§`,
`§CONS_WINDOW§`, ...). The deletion gate turns placeholders into wildcards,
so it matches every profile. Weekly and other period types are refused.

## Indicators

Indicator UIDs, names and descriptions are unchanged from 1.1, so updated
configurations keep their charts and dashboards, and the deletion gate
matches both 1.1 and 1.2 indicators with the same templates.

| Indicator                      | Numerator                                                                                                                                  | Denominator                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| Completeness (%)               | no / one disaggregation: `#{X}.aggregationType(COUNT)`; proxy: `#{DE.PROXY_COC}.aggregationType(COUNT)`; any disaggregation: `#{REPORTED}` | `R{DS.EXPECTED_REPORTS}`                                                             |
| Values that are outliers (%)   | `firstNonNull(#{OUTLIERS}.aggregationType(COUNT), 0)`                                                                                      | no / one disaggregation: `#{X}.aggregationType(COUNT)`; any and proxy: `#{REPORTED}` |
| Outlier values (factor-1 type) | `#{OUTLIERS}`                                                                                                                              | `1`                                                                                  |
| Excluding outliers (%)         | `#{X} - firstNonNull(#{OUTLIERS}, 0)`                                                                                                      | `#{X}`                                                                               |
| Consistently reporting (%)     | `firstNonNull(#{CONS_ALL}, 0)`                                                                                                             | `#{CONS_ANY}`                                                                        |

No `[days]` guard and no `subExpression()`. In a longer period, completeness,
outliers (%) and consistency are pooled shares of facility-periods, and
outlier values is the sum of the outlier values.

Proxy keeps its own option: completeness counts one disaggregation that shows
the form was filled in, while outliers and consistency use the total. Its
outliers (%) denominator is `#{REPORTED}`: the COUNT of the proxy cell would
miss facility-months where only other cells were filled.

### Differences from 1.1 in the data set's period type

1. Consistency has no history probe: facilities in their first year count as
   not consistent instead of blank (as before 1.0). Keeping the probe would
   need a combined "assessable" flag and a third job step.
2. Outliers (%) counts all reported facility-periods, including a facility's
   first months without a threshold.
3. Excluding outliers (%) includes values without a threshold.
4. 0 % instead of blank where the denominator has a value and nothing is
   stored in the numerator.

## Scheduling

- Thresholds job: nightly, relative start -365 days.
- Flags job (outliers, all, any, reported): nightly after the thresholds job,
  relative start -92 days (-183 for quarterly data sets).
- Both before analytics: one scheduler queue, or the flags job scheduled after
  the thresholds job.
- Backfill (docs only, no app action): run the threshold group, then the flags
  group, year by year, off-hours. A one-off 6-year threshold run took a
  national server (about 13,000 facilities) down.

The app manages the predictor group "DQ - Data quality predictors (flags)"
(find-or-create at initialisation, and in `migrateBaseConfig` for older
installs). The flag predictors are in it and in "(all)"; the threshold
predictors are in "(thresholds)" and "(all)". The "(analysis)" and
"(consistency)" groups hold the predictors of configurations from before 1.0
only.

## Updating 1.0.x and 1.1.0 configurations

`src/lib/upgrade.ts`:

1. Works out the variant: "total" when completeness is "any" or a proxy (the
   completeness source is a disaggregation of the outlier source).
2. Gives the new flag keys UIDs and saves them in the data store first, so an
   interrupted update is retried with the same UIDs.
3. Imports the flag data elements and predictors, and adds them to the groups.
4. Rewrites numerators, denominators and descriptions of the indicators in
   place by UID; rewrites the threshold generator (minimum history for 1.0.x).
5. Records `editedAt` (earlier ones in `editHistory`) and `§EXPR_VERSION§` 3.

The consistency predictors need `§OU_LEVEL§` and `§COC_DEFAULT§`, which 1.x
consistency configurations do not store; the update takes them from the
outlier configuration.

## Limits

- **Stale values outside the job windows.** Late or edited data change
  thresholds up to 12 months later and consistency flags up to N periods
  later. The flags job recomputes only its window.
- **Re-runs remove stale values:** when a re-run gives 0 or skips, DHIS2
  soft-deletes the stored value, which analytics ignores (2.43.2.1, monthly
  and quarterly, in and outside data sets).
- **Zeros in the source.** A reported 0 counts only if the source data element
  stores zeros. Then the predictor flags count it (predictors read stored
  values), and the COUNT items count it only if _Include zero data values in
  analytics tables_ is on. The predictor part is not tested with v1.5.
- **Removal:** DHIS2 refuses to delete a data element with stored values
  (E4030, `DataValueChangelog`). Removal then renames it to
  `DQ - (removed) <name> [<UID>]` (out of the app's group), so the same data
  element can be configured again. `POST /api/maintenance/dataPruning/dataElements/<UID>`
  deletes its values and change log; then the data element can be deleted
  (tested on 2.43.2.1).
- **Multi-predictor runs on 2.43.2.1:** a group run, or a scheduler job by
  group or predictor list, stops after the first predictor that writes a
  value; the later ones fail with `could not initialize proxy
[org.hisp.dhis.expression.Expression#…] - no Session`, and the job ends
  COMPLETED. Single-predictor runs work. Reproduced without the app;
  `cacheClear` and a Tomcat restart do not help. Not yet checked in Jira or
  on other versions. The user docs give the check and the workaround.
- **Attribute option combos:** predictors run per option, so outliers are
  assessed per option. Per-option indicator values are not tested.
- **Doris:** no subExpression, so DHIS2-21793 should not apply; not tested.
- **Storage:** about 4 to 5 stored values per facility-period with data.

## Validation trail

- Unit tests: templates, configure, Update (1.0.x, 1.1.0, any, proxy), deletion
  gates with the shared flag, `zeroIsSignificant` on every predictor output.
- 30 November 2026, agent-dqv15 (blank 2.43.2.1), synthetic data: 8 facilities
  in 2 districts, 34 months and 15 quarters, with gaps, a new facility, a
  facility that stopped, a flat series and spikes. Configurations created
  through the UI: monthly no disaggregation, monthly any disaggregation,
  monthly proxy (mean + 3 SD), quarterly, and a monthly "any" configuration
  created with 1.1.0 and updated with 1.2.0. Thresholds, then flags, then
  analytics. Stored thresholds and flags matched an independent calculation
  in every facility-period; the five indicators matched in 280 of 280
  comparisons (two months, two quarters, two years; country and district).
- e2e suite (`e2e/run.sh`) on 2.43.2.1: 30 of 30.
- Not tested: 2.41 and 2.42; per-AOC values; Doris; zeros in the source;
  flags-job runtime at national scale; financial years.
