# Configuration change: hybrid subExpression templates (V2)

**Applies from:** tool version 1.0 (the App Platform migration), August 2026.
**Affects:** metadata generated for _new_ configurations. Configurations
created with earlier versions keep working and remain viewable, editable
and removable in the app.

## Why the change

The tool previously generated a chain of **predictors** and intermediate
**output data elements** for each configured data element — up to 8
predictors, 8 data elements and 4 indicators per configuration. Predictors
carry real operational cost:

- they only produce values when a **scheduled predictor job** runs, and the
  results only become visible after the _next_ analytics run — two moving
  parts that must both be scheduled, in the right order;
- the outlier predictors must run **in sequence** (threshold first, then the
  four comparison predictors that read it);
- the intermediate data elements accumulate **stored values that go stale**:
  if source data is edited later, old predictions stay wrong until the next
  run, and facilities that stop reporting keep their last predictions
  forever (we found internally impossible values — "reported all 12 months"
  exceeding "reported any of 12 months" — in a real demo database for
  exactly this reason);
- on **DHIS2 v43** (2.43.0 to at least 2.43.2.1, DHIS2-21966) six of the seven generated predictors silently
  produce nothing at all (`organisationUnitDescendants: SELECTED` regression,
  see `bugs/01-predictor-selected-no-predictions/`).

Since DHIS2 **2.40.2** (backported from 2.41.0), indicator `subExpression()`
supports multiple data elements and `periodOffset()` inside the expression.
This lets plain indicators do per-facility logic ("how many facilities
reported?") and 12-month-window logic ("reported in all of the last 12
months?") directly at analytics query time — no predictor, no intermediate
data element, no staleness.

The one thing indicators cannot do well is **order statistics** (median /
MAD), which is the outlier method we prefer. So the new layout is a
_hybrid_: one predictor computes the outlier threshold; everything else is
an indicator.

## What is generated now

Per configured data element:

|                   | Old (pre-platform)                                                                                                        | New (V2 hybrid)                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Predictors        | 7–8 (threshold, 4 outlier comparisons, 2 consistency, 1 completeness for disaggregated)                                   | **1** (outlier threshold only)              |
| Data elements     | 7–8 (threshold, excluding-outliers mirror, outlier/non-outlier counts, outlier values, all-12/any-12, any-disaggregation) | **1** (outlier threshold)                   |
| Indicators        | 4                                                                                                                         | **5** (the four metrics + outlier values)   |
| **Total objects** | **up to 20**                                                                                                              | **7**                                       |
| Scheduled job     | predictor job, ordered chain                                                                                              | predictor job, single independent predictor |

The four metrics are unchanged in name and intent:

1. **Data element completeness (%)** — now
   `subExpression(if(isNotNull(#{DE}), 1, 0)) / EXPECTED_REPORTS`. Because a
   data element referenced inside a subExpression is the facility total
   across disaggregations, this counts _facilities reporting any value_
   directly — the separate "reported for any disaggregation" predictor and
   data element are no longer needed; plain and disaggregated data elements
   use the same template.
2. **Facilities consistently reporting last 12 months (%)** — numerator
   counts facilities with a value in **all** of `periodOffset(-1)` …
   `periodOffset(-12)`, denominator those with a value in **any** of them.
   One indicator; the two consistency predictors and their data elements are
   gone.
3. **Values that are outliers (%)** — numerator counts facilities whose
   value exceeds their threshold, denominator counts facilities that are
   _assessable_ (have both a value and a threshold this month). Compares
   directly against the threshold data element inside a subExpression.
4. **Excluding outliers (%)** — sum of non-outlier values over the sum of
   assessable values.

A fifth indicator replaces the retired outlier-values data element:

5. **Outlier values** — the reported value itself whenever it exceeds the
   threshold, for dashboards and pivot tables that list the outlying
   values. It is blank unless the value is an outlier, so a facility ×
   month pivot shows only outliers, and it aggregates to the **sum** of
   the outlying values.

    Two details in this indicator are load-bearing, and both were verified
    against live analytics (see "Validation trail"):
    - Its indicator type must have **factor 1**. The other four metrics are
      percentages (factor 100); reusing that type here multiplies every
      value by 100 — a raw 8 is reported as 800. The app looks up a
      factor-1 type (`filter=factor:eq:1`, preferring `number: true`) and
      refuses to build the configuration if the instance has none.
    - Its denominator ends in **`.aggregationType(MAX)`**, which is the
      part that is easy to mistake for noise. The denominator is a guarded
      1-or-0 per facility-month; that is what makes DHIS2 render
      non-outliers and unassessable months as **no value**, because a zero
      denominator yields no value. But a subexpression denominator
      aggregates like any other — with the default SUM it becomes "number
      of outliers", and every level above the facility then shows the
      _average_ outlying value instead of the total. `MAX` pins it back to
      1, so those levels sum.

        The three possible designs, measured on the same fixture (four
        outlying facility-months, two of them under district A, expected
        district total 199 and root total 348):

        | denominator                                | facility cells    | district A    | root         |
        | ------------------------------------------ | ----------------- | ------------- | ------------ |
        | guarded + `.aggregationType(MAX)` (chosen) | value / **blank** | **199**       | **348**      |
        | `1`                                        | value / **0**     | 199           | 348          |
        | guarded, default SUM                       | value / blank     | 100 (average) | 87 (average) |

        So the modifier buys exactly one thing: blank instead of 0 in every
        non-outlier and unassessable cell. `denominator: 1` is a legitimate
        simpler alternative if zeros are acceptable — it aggregates
        correctly too — but it fills a facility × month pivot with zeros and
        contradicts the "blank when the inputs are missing" rule the other
        metrics follow. The naive guarded denominator (no modifier) is the
        one option that is simply wrong.

    Known wart, on an unreleased version only: on **2.44-SNAPSHOT** an
    `.aggregationType()` modifier makes
    `POST /api/indicators/expression/description` fail with an internal
    error (`translationCache` NPE) instead of returning the description.
    Every supported version (2.40.12, 2.41.10, 2.42.6, 2.43.1) returns it
    normally, and analytics and metadata import accept the expression on
    all of them including 2.44. The app's live test tolerates that one
    failure explicitly so it keeps passing on 2.44, where the Maintenance
    app would surface the same error when the indicator is opened for
    editing. Worth reporting upstream before 2.44 is released.

### Period profiles (1.1.0)

The windows depend on the data set's period type
(`periodProfile()` in `templates.ts`):

| Period type | Threshold samples | Consistency window | History probe    | Guard (`maxDays`) |
| ----------- | ----------------- | ------------------ | ---------------- | ----------------- |
| Monthly     | 12                | 12                 | offsets -12..-24 | 31                |
| Quarterly   | 8                 | 4                  | offsets -4..-8   | 92                |

- The predictor's `periodType` is the data set's period type, and its
  `sequentialSampleCount` is the threshold sample count.
- Quarterly thresholds use 8 samples: the median and MAD of 4 values are
  unstable.
- **Weekly is not supported** (dropped before 1.1.0 was released). Weekly
  data is mostly IDSR, where a spike is an outbreak signal, not a data
  error; on Lao IDSR data (acute watery diarrhoea, 2025) the MAD was 0 in
  20 % of thresholds and the modified Z-score flagged 10.6 % of values.
- Wording that depends on the period type (`month`, `12 months`,
  `12 mnths`, ...) is in text placeholders (`§PERIOD§`,
  `§CONS_WINDOW§`, ...). The deletion gate turns placeholders into
  wildcards, so it matches every profile and the 1.0.x names. The monthly
  profile produces exactly the 1.0.x metadata.
- New configurations store `§PERIOD_TYPE§` and the text placeholders.
  Configurations without them are monthly.
- Other period types (weekly, bi-weekly, yearly, financial years, ...) are
  disabled in the form and refused by the preview.

### Periods longer than the data set's (1.1.0, `EXPR_VERSION` 2)

`subExpression()` is evaluated per org unit per **query** period: in
2.41–2.43 the inner query groups by the query's dimensions and org unit,
with the period column replaced by the query's period type
(`JdbcSubexpressionQueryGenerator`). In a quarterly or yearly query of a
monthly configuration the metrics are therefore computed on period
totals and give wrong values, not blanks (completeness 22 % instead of
56 % in a quarter; outliers (%) 67 % instead of 17 %). The guard and
the COUNT form were tested on 2.41.11, 2.42.7.1 and 2.43.2.1 with
synthetic data and values computed independently.

- **Period guard.** Every denominator that contains a subExpression is
  multiplied by `if([days] <= maxDays, 1, 0)`. In longer periods the
  denominator is 0 and DHIS2 shows no value. Values in the data set's
  period type are unchanged. `[days]` must stay outside the
  subExpression: inside it the condition is never true.
- **COUNT completeness.** When there is at most one value per facility and
  period (no disaggregation, one disaggregation, or a proxy), the
  numerator is `#{§DE_SOURCE§}.aggregationType(COUNT)`, with no guard. It
  counts facility-periods, so it is correct in every period. It is also
  correct for data sets with an attribute combination, where expected
  reports are per facility × assigned attribute option
  (`DataSetOrganisationUnitCategoryResourceTable`); the subExpression
  form counts facilities and is wrong there even monthly. "Any
  disaggregation" keeps the subExpression numerator (plain COUNT would
  count each disaggregation) and gets the guard. `§COMPL_FORM§` records
  the form.
- **Attribute combinations and thresholds.** The predictor writes one
  threshold per attribute option combo found in its samples, and the
  subExpression adds values and thresholds across options. When an option
  stops reporting, its threshold continues for up to 12 periods and is
  added to the others (probe: 243 instead of 118.5; an outlier of 200 was
  missed). The preview warns for every data set with a non-default
  attribute combination. Viewing the outlier indicators by attribute
  option (category as dimension or filter) finds such outliers; tested on
  2.41.11, 2.42.7.1 and 2.43.2.1. On 2.42+, a new attribute category can
  take two analytics runs before it gets an analytics column: the first run
  after creating it never added the column in our tests, even with a cache
  clear just before; a cache clear followed by a second run did. Until then
  per-option queries return nothing.
- **Updating 1.0.x configurations.** `src/lib/upgrade.ts` regenerates the
  indicators from the templates with the stored placeholder values and
  rewrites numerators, denominators and descriptions in place by UID.
  Names do not change. Each edit time is recorded (`editedAt`, with
  earlier ones in `editHistory`), and the deletion gate accepts a
  `lastUpdated` near any of them.
- Period as a filter: indicators with `periodOffset` are refused (E7152);
  the guarded ones are blank for a filter spanning several months.

### The outlier threshold predictor

The threshold is still a stored, dashboard-visible data element, computed
each period per organisation unit from the previous periods (12 months or
8 quarters). The generator is wrapped in
`if(count(#{§DE_SOURCE§}) >= minSamples, <method>, 0)` (6 of 12 months,
4 of 8 quarters; `minSamples` in the period profile). The 0 is not stored
(`zeroIsSignificant: false`), so a facility with less history is not
assessable. On SL 2.43.2.1 (ANC 1st visit, 2025) half of the thresholds
came from fewer than 6 months of data and flagged 21.6 % of values,
against 4.0 % with 6 or more; the wrapper writes identical thresholds
otherwise. Proposed by a national HMIS review (27 November 2026). Two
methods are offered at configuration time:

- **Modified Z-score (default, k = 3.5)** — `median + k·MAD/0.6745`, the
  method generally recommended for health data. MAD is computed with nested
  `median()` and requires `missingValueStrategy: SKIP_IF_ANY_VALUE_MISSING`
  (with the old default strategy, missing months are zero-filled inside
  composite vector expressions and corrupt the MAD).
- **Mean + k·SD (k = 2.0–4.0)** — the previous method, unchanged:
  `avg + k·stddevPop`. Population SD is deliberate: it matches both the old
  tool verbatim and DHIS2's built-in outlier statistics (`stddev_pop` in the
  analytics outlier columns). Sample SD (`stddevSamp`) is a one-token change
  if ever preferred.

Because the metrics only ever compare against the threshold data element,
the method is defined in exactly one place and can be changed without
touching the indicators. The predictor uses
`organisationUnitDescendants: DESCENDANTS`, which is equivalent to
`SELECTED` at the data-registration level and — unlike `SELECTED` — works
on DHIS2 2.43. Since the only stored (data element) value is the threshold, it also
becomes manageable to calculate this treshold with an external tool and import into
DHIS2. This means other ways of calculating tresholds can be supported as well.

### Other configuration-level changes

- **dataStore format is unchanged** (same `dqConfig` namespace and per-check
  arrays). New configurations self-identify through placeholder keys ending
  in `_V2`; no migration of existing entries is performed or required.
- The app's **threshold edit** now rewrites only the threshold predictor and
  data element (names + generator); the indicators are untouched.
- **Removal** of a V2 configuration deletes 5 indicators, 1 predictor and
  1 data element (the same safety gates apply). Note: on 2.43 the threshold
  data element can be blocked from deletion by the data value changelog of
  past predictor runs — the app reports this cleanly.
- Requirements: DHIS2 **2.40.2 or later** (the app's `minDHIS2Version`
  remains 2.41). A predictor job must still be scheduled, but it only needs
  the threshold predictor group and has no ordering constraints.

## Expected differences in output

Values are **numerically identical** to the old configuration wherever both
produce a value. Validated on a controlled instance (2 facilities × 24
months × plain + disaggregated data elements, both methods set to
mean + 3 SD for comparability): thresholds matched raw-value-for-raw-value,
and all four metrics matched in every comparable cell at facility, district
and national level (see `explorations/subexpression-metadata-simplification.md`
and `explorations/validation-old-vs-new.xlsx`). The differences are
confined to when a value exists at all, governed by one rule:

> **Blank when the metric's required inputs are missing; 0 only when the
> metric is computed and genuinely zero.**

Concretely:

1. **Explicit zeros instead of missing rows.** The old predictors never
   stored zero results (`zeroIsSignificant: false`), so facility-level
   tables silently omitted "not consistent" (0%) and "everything was an
   outlier" (0% excluding outliers). The new indicators show these as
   explicit 0% rows. Aggregated values are unchanged — the old zeros were
   invisible, not absent from the maths.
2. **Outlier percentages only count assessable values.** The old
   configuration counted a facility that reported _nothing_ as a
   "non-outlier" that month (a missing value compared as 0 ≤ threshold),
   diluting outlier rates at aggregated levels. The new denominator counts
   only facility-months with both a value and a threshold. Expect slightly
   _higher_ (more honest) outlier percentages in months where some
   facilities are silent.
3. **A facility's first months are blank, not 100% outlier.** The old
   configuration flagged any value without a threshold (e.g. the first
   month a facility ever reports) as an outlier — a missing threshold was
   compared as 0. The new indicators treat "no threshold" as _unassessable_
   and show nothing. (This fixes a genuine defect that the old and new
   engines otherwise shared: inside subExpressions, DHIS2 replaces missing
   values with 0 except within `isNull`/`isNotNull`, so the guard must be
   explicit.)
4. **Consistency is blank (not 0%) for facilities without 12 months of
   history.** The denominator carries a history probe: a facility only
   counts as assessable if it has at least one report 12-24 months back.
   Facilities in their first year are blank and do not drag down
   aggregated consistency (the old configuration counted them in the
   denominator). A facility _with_ history that reported only some of the
   last 12 months reads a computed 0%. Note the probe's horizon: a
   facility that last reported more than 24 months ago is treated as new
   again if it resumes.

### Caveats to keep in mind

- **One grain per configuration.** Apart from COUNT completeness, the
  indicators show values only in the data set's period type (see "Periods
  longer than the data set's"). The pre-1.0 predictor configuration
  stored facility-month flags, so its metrics summed correctly over
  quarters and years; for annual reviews built on it, V2 gives blanks.
- **Doris analytics backend:** subExpression indicators generated
  PostgreSQL-specific SQL ([DHIS2-21793](https://dhis2.atlassian.net/browse/DHIS2-21793));
  fixed in 2.42.7.1 and 2.43.3. Tested 28 November 2026 with the real-data
  harness (Sierra Leone, 5 configurations): 2.42.7.1 with Doris gives the
  same values as PostgreSQL, also per attribute option; 2.43.2.1 with Doris
  returns HTTP 500 (Doris SQL syntax error) for every subExpression
  indicator, and its analytics job failed. A new attribute category can take
  two analytics runs before Doris has its column (HTTP 500 "Unknown
  column" until then; PostgreSQL returns no rows).
- **Modified-Z degeneracy:** a facility whose 12 window values are all
  identical has MAD = 0, so any increase is flagged. This is inherent to
  the method (the built-in DHIS2 outlier tools share it); the mean+SD
  method is the fallback for such series.
- Query cost moves from a nightly job to analytics query time. Measured
  on the ehr-meta hierarchy with 8,783 facilities and three years of
  monthly data (2.42.7.1): national or province × 12 months under 1 s for
  completeness and outliers, 5–10 s for consistency; facilities × 12
  months 9–20 s for outliers and consistency (about 90,000 cells), under
  1 s for completeness; threshold predictor about 67 s per data element
  for 2 years.

## Validation trail

- Controlled equivalence: `explorations/subexpression-metadata-simplification.md`
  (§7b real-data validation on the Laos HMIS demo; §4 version matrix
  2.40.12–2.43.1), `explorations/validation-old-vs-new.xlsx` and
  `explorations/validation-pivot-old-vs-new.png` (24-month side-by-side).
- Platform issues found on the way: `bugs/` (predictor SELECTED regression
  on 2.43; predictor-written values immutable via data APIs on 2.43; the
  ≤2.42 first-boot import quirk).
- Outlier-values indicator (2026-09-15, DHIS2 2.44-SNAPSHOT on
  play.im.dhis2.org/dev, Sierra Leone demo): four candidate designs were
  built as real indicators over two existing data elements (one standing in
  for the value, one for the threshold) and compared against the raw
  analytics values of 1,216 facility-months in Bo district, which covered
  all four cases (690 above / 475 below / 47 value-without-threshold / 4
  threshold-without-value). Results: the chosen design (factor 1,
  `.aggregationType(MAX)`) returned the exact value in all 690 outlier
  cells, blank in the other 526, and the district total matched the sum of
  the outlying values in all 12 months. A percentage indicator type
  returned every value ×100; a default-SUM guarded denominator returned the
  average instead of the sum (43 where 2,569 was expected); and producing
  blanks by dividing by zero inside the subexpression aborted the whole
  analytics request with `E7132`.
- Outlier-values indicator, **version matrix 2.40 → 2.43** (2026-09-15):
  the same cycle was run on blank instances at **2.40.12, 2.41.10, 2.42.6
  and 2.43.1** — `subexpression-tests/fixture.py`, then the app's own
  import (live suite, 46 tests + gated deletion verified separately), the
  threshold predictor, an analytics run, and a comparison of the three
  candidate denominators against the raw values. **All four versions gave
  identical results**: the value itself on outlying facility-months (100
  against a threshold of 14 — not 10,000), blank elsewhere, district total
  199 and root total 348 where the default-SUM denominator produced the
  averages 100 and 87. `POST /api/indicators/expression/description`
  accepted the `.aggregationType(MAX)` denominator on all four.
  Two setup notes for reproducing it: a blank ≤2.42 instance needs one
  restart before its first metadata import (`bugs/03`), and a blank 2.43
  returns empty analytics until `/api/configuration/dataOutputPeriodTypes`
  is configured (DHIS2-20379).
- Automated: 41 unit tests plus an env-gated live end-to-end test
  (`LIVE_DHIS2=… pnpm run test`) that runs initialise → preview → import →
  predictor run → server-side expression validation → threshold edit →
  gated deletion against a real instance.
