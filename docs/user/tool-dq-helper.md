# Data Quality Configuration Tool { #tool-dq-helper }

## What the tool is for { #tool-dq-helper-about }

The Data Quality Configuration Tool creates the DHIS2 metadata that monitors the data quality of one data element: outliers, consistency of reporting, and completeness. It is for system administrators who set up data quality dashboards for health facility data.

This documentation does not explain how to interpret the metrics. The method is described in the data quality chapters of the [DHIS2 implementation guide](https://docs.dhis2.org/en/implement/data-quality/overview.html).

## Before you start { #tool-dq-helper-before-you-start }

- The tool supports DHIS2 2.41 and later.
- On DHIS2 2.43, schedule the predictors differently (see [DHIS2 2.43](#tool-dq-helper-schedule-v43)).
- You need a user with the ALL authority (superuser). The tool creates and deletes data elements, predictors, indicators, and their groups, and writes to the data store.
- The data set must have the period type **Monthly** or **Quarterly**.
- The instance must have an indicator type with factor 100 (percentage) and one with factor 1, for example "Number". Most databases already have both.
- You must be able to schedule predictor jobs before analytics, and to run predictors for past periods (see [Schedule the predictor jobs](#tool-dq-helper-schedule)).

> **Warning**
>
> The tool creates and deletes metadata. Try it on a copy of your database before you use it on a production instance.

## Install the tool { #tool-dq-helper-install }

Install the tool in one of two ways:

- Download the zip file from the latest [release of tool-dq-helper](https://github.com/dhis2-utils/tool-dq-helper/releases) on GitHub. In the **App Management** app, upload the zip file.
- Install the tool from the DHIS2 Admin Toolbox app.

The tool is not published on the App Hub.

The first time you open the tool, it asks you to initialize the data store. In the **Initialise data store** dialog, click **Initialise**. If you click **Cancel**, the tool shows the notice **Data store not initialised**: click **Initialise now** to open the dialog again.

The tool creates a user group, the metadata groups it uses to track what it creates, and its configuration in the data store (namespace `dqConfig`).

## What the tool creates { #tool-dq-helper-metadata }

For each data element that you configure, the tool creates predictors, data elements, and indicators:

| Metric       | What it measures                                                                                                                  | Metadata                                    |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Outliers     | Values above an outlier threshold. The threshold is calculated each period for each organisation unit, from the previous periods. | 2 predictors, 2 data elements, 3 indicators |
| Consistency  | Facilities that reported in all of the last periods, out of the facilities that reported in any of them.                          | 2 predictors, 2 data elements, 1 indicator  |
| Completeness | Values reported, out of the reports expected for the data set.                                                                    | 1 indicator                                 |

When you monitor the total of a disaggregated data element (**Total (all disaggregations combined)**), the tool also creates a predictor and a data element that record whether each facility reported the total. In total, a configuration has 4 predictors, 4 data elements, and 5 indicators, or 5 predictors, 5 data elements, and 5 indicators for a total.

### Stored flags { #tool-dq-helper-flags }

The predictors store values for each facility and period. The indicators add them up.

| Predictor and data element            | Value stored for a facility and period                                             |
| ------------------------------------- | ---------------------------------------------------------------------------------- |
| Outlier threshold                     | The threshold, calculated from the previous periods                                |
| Value if outlier                      | The reported value, if it is above the threshold                                   |
| Reported in all of the last 12 months | 1, if the facility reported in each of the previous 12 months (4 quarters)         |
| Reported in any of the last 12 months | 1, if the facility reported in at least one of the previous 12 months (4 quarters) |
| Reported (total), for a total only    | 1, if the facility reported a value for any disaggregation                         |

These flag data elements store a value only when it is true. They never store a zero (`zeroIsSignificant` is false), and no metric depends on zeros reaching analytics. The tool does not add the data elements to a data set. Predictors can write to them without a data set. However, we recommend adding them to a data set of their own, one for each period type, that is not used for data entry. Do not add them to the data set of the source data element, because they then appear in its data entry form.

The number of periods depends on the period type of the data set:

| Period type | Outlier threshold calculated from | Consistency window |
| ----------- | --------------------------------- | ------------------ |
| Monthly     | Previous 12 months                | Last 12 months     |
| Quarterly   | Previous 8 quarters               | Last 4 quarters    |

Quarterly thresholds use 8 quarters because the median of 4 values is not stable.

A facility gets a threshold only when at least half of the window has a value: 6 of the previous 12 months, or 4 of the previous 8 quarters. With fewer values, the threshold rests on a handful of reports and flags many normal values. Until then, no value of the facility can be an outlier.

The tool does not support weekly data sets. Weekly data is mostly disease surveillance, where a sudden increase can be an outbreak, not a data quality problem. Weekly case counts are also often low, and the outlier methods then flag many normal values.

The three outlier indicators are:

- **Values that are outliers (%)**: the share of reported values that are above the threshold.
- **Excluding outliers (%)**: the sum of the values that are not outliers, as a share of the sum of all values.
- **Outlier values**: the reported value itself when it is above the threshold. In a pivot table by facility and period, it lists only the outliers.

### Periods in charts and pivot tables { #tool-dq-helper-periods }

All five indicators are correct in the period type of the data set and in longer periods: quarters, six-month periods, and years. In a longer period, they add up the facility-periods:

- **Completeness**, **Values that are outliers (%)**, and **consistency**: the share of facility-periods in the period. For example, the consistency of a year is the share of facility-months, among the facilities that reported in any of the previous 12 months, where the facility had reported in all of the previous 12 months.
- **Outlier values**: the sum of the outlier values in the period.

The indicators show 0 % where the denominator has a value but nothing is stored in the numerator: for example a month without outliers, or, for completeness, a facility that was expected to report but reported nothing. They are blank where the denominator has no value, for example completeness where no reports were expected.

Do not break the indicators down by the categories of the source data element, for example by age group, as a dimension or as a filter. The stored flags have no disaggregation, so the values for each category option have no meaning:

- DHIS2 refuses every query that combines **Completeness** (or the expected reports and reporting rates of the data set) with a category of the source data element, with error E7154. A pivot table with all five indicators by that category therefore fails as a whole.
- **Outlier values** and consistency are blank. **Values that are outliers (%)** shows 0 % or is blank, and **Excluding outliers (%)** shows 100 % or is blank.

To monitor one disaggregation, configure that disaggregation on its own. Attribute categories (attribute option combinations) work as a dimension and as a filter.

Do not use periods shorter than the period type of the data set. All five indicators are blank in weekly periods of a monthly or quarterly data set, and in monthly and bi-monthly periods of a quarterly data set.

The tool adds every object to its own metadata groups, so that it can find them again when you edit or remove a configuration.

![The Add new tab, before you choose a data set](resources/images/tool-dq-helper/add-new-empty.png)

## Configure a data element { #tool-dq-helper-configure }

Configure a data element in two parts: choose the data element, then set the outlier method.

### Choose the data element { #tool-dq-helper-configure-data-element }

1. Open the **Add new** tab.
2. In **Data set**, choose the data set. Type in the filter box to shorten the list. Data sets with a period type that the tool does not support, for example weekly or yearly, are disabled.

    ![The data set list, filtered](resources/images/tool-dq-helper/filter-data-set.png)

3. In **Data element**, choose the data element. The list shows only numeric data elements. Data elements that are already configured are disabled.

    ![The form after a data set is chosen](resources/images/tool-dq-helper/after-data-set.png)

4. If the data element has disaggregations, choose one in **Disaggregation**:
    - Choose a category option combination to monitor only that disaggregation.
    - Choose **Total (all disaggregations combined)** to monitor the total. Then, in **Disaggregation completeness approach**, choose how completeness is counted:
        - **Use one category option combo as proxy**: a facility counts as reporting when the proxy disaggregation has a value. Choose the proxy in **Disaggregation to use as proxy**.
        - **Count as complete when any category option combo has a value**: a facility counts as reporting when any disaggregation has a value.

    ![Total chosen, with the completeness approach](resources/images/tool-dq-helper/total-completeness.png)

5. In **Organisation unit level**, choose the level where data is entered, usually the facility level. Levels that the data set is not assigned to are disabled.

### Set the outlier method { #tool-dq-helper-configure-outliers }

1. In **Outlier detection method**, choose a method:
    - **Modified Z-score (recommended)**: the threshold is the median plus _k_ times the median absolute deviation divided by 0.6745. The outliers it detects do not distort it.
    - **Standard deviations from mean**: the threshold is the mean plus _k_ standard deviations. Use it for series that rarely change, where the modified Z-score flags every increase.
2. In **Outlier threshold**, enter _k_. The default is 3.5 for the modified Z-score (2.5 to 5.0) and 3.0 for standard deviations (2.0 to 4.0).

    ![The completed form](resources/images/tool-dq-helper/form-complete.png)

3. Click **Preview**.

## Review the preview and import { #tool-dq-helper-import }

The preview lists every data element, predictor, and indicator that the tool creates, with names and expressions, grouped by metric. The **Predictor jobs needed** box at the top explains which predictor jobs the configuration needs (see [Schedule the predictor jobs](#tool-dq-helper-schedule)).

![The preview of the metadata](resources/images/tool-dq-helper/preview.png)

The tool checks whether an object with the same name or short name already exists. Conflicting cells are marked **already exists**, and **Import** is disabled. A conflict usually means that the data element was configured before, and its configuration was removed without deleting the metadata. Delete the old metadata in the **Maintenance** app (in DHIS2 2.43, the **Metadata Management** app), or keep the existing configuration.

![A preview with name conflicts](resources/images/tool-dq-helper/preview-conflicts.png)

> **Warning**
>
> The next step creates metadata in DHIS2.

1. Click **Import**.
2. Click **Import** in the confirmation dialog.

The tool shows the status of each import step.

![The import results](resources/images/tool-dq-helper/import-results.png)

3. Click **Close**. The form keeps its values, so you can configure the next data element by changing only what differs.

## Schedule the predictor jobs { #tool-dq-helper-schedule }

The metrics come from the values that the predictors store. The outlier flag reads the threshold of the same period, so the thresholds must be written first. Run the predictors every night in this order, and finish before the analytics table update:

| Order | Predictors                                    | Relative start                                    |
| ----- | --------------------------------------------- | ------------------------------------------------- |
| 1     | **DQ - Data quality predictors (thresholds)** | -365 days                                         |
| 2     | **DQ - Data quality predictors (flags)**      | -122 days; -183 days if any data set is quarterly |
| 3     | Analytics table update                        |                                                   |

A **Predictor** job runs from today plus the relative start to today. It runs only for the periods that start on or after that start date and end on or before today. So -365 days covers the last 11 to 12 complete months. For the flags, -122 days covers the last three to four complete months: on 16 December, September to November; on 1 December, August to November. -183 days covers the last complete quarter. If data arrive later in your country, make the relative start of the flags longer.

The predictors of every period type run in the same jobs. All flag predictors are in one predictor group, so one flags job serves every configuration. If any configured data set is quarterly, use -183 days for the flags job. The metrics show values after the first run of the thresholds and the flags, followed by an analytics table update.

Scheduled jobs write values for all organisation units. When you run predictors yourself, for example to fill in past periods, they write values only within your data capture organisation units. Use a user who is assigned at the top of the hierarchy, for example the national level.

No DHIS2 version accepts two **Predictor** jobs with the same schedule (error E7000). Give each job its own schedule when you create it. In a job queue, DHIS2 uses only the schedule of the first job, and clears the schedule of the other jobs.

How you schedule the predictors depends on the DHIS2 version.

### DHIS2 2.41 and 2.42 { #tool-dq-helper-schedule-v41-v42 }

1. Open the **Scheduler** app.
2. Add a job of type **Predictor** for the predictor group **DQ - Data quality predictors (thresholds)**. Set the relative start to -365 days and the relative end to 0.
3. Add a job of type **Predictor** for the predictor group **DQ - Data quality predictors (flags)**. Set the relative start to -122 days, or -183 days if any configured data set is quarterly.
4. Give the two jobs different schedules. DHIS2 does not accept a second **Predictor** job with the same schedule (error E7000).
5. Run the jobs every night in this order: thresholds, then flags, then the analytics table update. Put them in one job queue, or schedule each job after the previous one has finished.

### DHIS2 2.43 { #tool-dq-helper-schedule-v43 }

> **Warning**
>
> In DHIS2 2.43 (2.43.0 to at least 2.43.3), a run of several predictors stops after the first predictor that writes values. This happens in a job for a predictor group, in a job with several predictors, and in a group run through the API. Every later predictor fails with the error `could not initialize proxy [org.hisp.dhis.expression.Expression#…] - no Session`. The job still ends as completed, and the API answers "OK". Because new data arrive every day, most predictors of a nightly group job do not run. DHIS2 2.41 and 2.42 are not affected. See [DHIS2-22657](https://dhis2.atlassian.net/browse/DHIS2-22657).

Until DHIS2-22657 is fixed, run one predictor in each job. A job with one predictor always works.

1. Open the **Scheduler** app.
2. For each predictor in the group **DQ - Data quality predictors (thresholds)**, add a job of type **Predictor** with only that predictor. Set the relative start to -365 days and the relative end to 0.
3. For each predictor in the group **DQ - Data quality predictors (flags)**, add a job of type **Predictor** with only that predictor. Set the relative start to -122 days, or -183 days if any configured data set is quarterly.
4. Give each job a different schedule. DHIS2 does not accept a second **Predictor** job with the same schedule (error E7000).
5. Put all the jobs in one job queue: the threshold jobs first, then the flag jobs, then the analytics table update. The queue runs at the schedule of its first job.

A configuration has 4 predictors, or 5 for the total of a disaggregated data element. Add the jobs of each new configuration to the queue. Instead of the jobs, you can use a script that calls `POST /api/predictors/<predictor ID>/run?startDate=…&endDate=…` for each predictor, in the same order.

### Check that every predictor ran { #tool-dq-helper-check-runs }

A job can end as completed while some of its predictors failed. Check a job after it has run:

1. Open `<your server>/api/jobConfigurations?filter=jobType:eq:PREDICTOR&fields=id,name` to find the job ID.
2. Open `<your server>/api/jobConfigurations/<job ID>/progress`.
3. Look for items with `"status": "ERROR"`. If there are none, every predictor ran.

If predictors failed with the error `could not initialize proxy … no Session`, schedule one predictor in each job (see [DHIS2 2.43](#tool-dq-helper-schedule-v43)).

In a job queue, a job starts only if the previous job did not fail. If one job fails, for example a job with one predictor, the rest of the queue does not run, including the analytics table update.

### Fill in past periods { #tool-dq-helper-backfill }

The predictors store values only for the periods that they have run for. A new configuration, or a configuration updated from version 1.1, has no flags for past periods. Until you run the predictors for those periods, past quarters and years are blank or incomplete. Completeness of a total with **Count as complete when any category option combo has a value** shows 0 % for every period without flags, because it counts the stored reported (total) flag. This includes periods outside the window of the flags job. The other completeness approaches count the source data element directly, and are not affected.

> **Warning**
>
> Running predictors for many years at once can overload a national server. A one-off run of thresholds for six years took a national server with about 13,000 facilities down. Run one year at a time, outside working hours.

When you run predictors yourself, they write values only within your data capture organisation units. Use a user who is assigned at the top of the hierarchy, for example the national level.

On DHIS2 2.41 and 2.42:

1. Run the predictor group **DQ - Data quality predictors (thresholds)** for one year, for example from 1 January to 31 December 2024.
2. Run the predictor group **DQ - Data quality predictors (flags)** for the same year.
3. Repeat steps 1 and 2 for each year that you need annual figures for.
4. Run the analytics table update.

You can run a predictor group in the **Data Administration** app, or with the API: `POST /api/predictorGroups/<group ID>/run?startDate=2024-01-01&endDate=2024-12-31`.

On DHIS2 2.43, run the predictors one at a time, because a group run stops early (see [DHIS2 2.43](#tool-dq-helper-schedule-v43)):

1. Run each predictor of the group **DQ - Data quality predictors (thresholds)** for one year: `POST /api/predictors/<predictor ID>/run?startDate=2024-01-01&endDate=2024-12-31`.
2. Run each predictor of the group **DQ - Data quality predictors (flags)** for the same year.
3. Repeat steps 1 and 2 for each year that you need annual figures for.
4. Run the analytics table update.

Find the predictor and group IDs in the **Maintenance** app (in DHIS2 2.43, the **Metadata Management** app), or on the card on the **Configuration** tab (**Show details**).

To check a group run on any version:

1. Note the number of predictions in the answer.
2. Run the group again for the same period.
3. If the number is the same, the first run was complete. If it is higher, the first run stopped early. Run the predictors one at a time.

## Review the configurations { #tool-dq-helper-review }

The **Configuration** tab lists every configured data element. Each card shows the data set and the configured metrics. The outlier metric shows the method and _k_.

![The Configuration tab](resources/images/tool-dq-helper/configuration.png)

Click **Show details** to see the period type and the UID of every metadata object. Click **Hide details** to close them.

![A configuration with its details](resources/images/tool-dq-helper/configuration-details.png)

If an object was deleted outside the tool, the card shows **⚠ missing metadata**. Hover over it to see which objects are missing.

## Change the outlier threshold { #tool-dq-helper-edit }

You can change _k_, but not the method. To change the method, the data element, or the organisation unit level, remove the configuration and configure the data element again.

1. On the **Configuration** tab, click **Edit** on the card.
2. Enter the new threshold.

    ![Editing the outlier threshold](resources/images/tool-dq-helper/edit-threshold.png)

3. Click **Save**.

The tool updates the predictor expression and the names and descriptions of the outlier objects. Thresholds and outlier flags that are already stored keep the old value until the predictor jobs run again for their period. To apply the new threshold to past periods, run the predictor groups again for those periods (see [Fill in past periods](#tool-dq-helper-backfill)).

## Remove a configuration { #tool-dq-helper-remove }

> **Warning**
>
> If you choose **Also delete the generated DHIS2 metadata (only if unreferenced, unmodified, and owned by this app)**, the tool deletes the indicators, the predictors, and the data elements. Charts and dashboards that use the indicators stop working.

1. On the **Configuration** tab, click **Remove** on the card.
2. Optional: choose **Also delete the generated DHIS2 metadata**. If you do not choose it, the tool removes only its own record, and the metadata stays in DHIS2.

    ![The Remove configuration dialog](resources/images/tool-dq-helper/remove-dialog.png)

3. Click **Remove**.

The tool deletes the metadata of a metric only if every object of that metric passes three checks:

- The object still belongs to the tool's metadata groups.
- Nobody edited the object after the import, except through this tool.
- Its name and description still match what the tool created.

If an object fails a check, the tool keeps all the metadata of that metric and says why. If DHIS2 refuses a delete, for example because a dashboard item uses an indicator, the tool reports which object type failed.

DHIS2 does not delete a data element that has stored values, or a change log of stored values. After the predictors have run, this is the case for the threshold and flag data elements. The tool then renames each of them to `DQ - (removed) <old name> [<UID>]`, with a short name that starts with `removed <UID>`, and removes it from the tool's data element group. The message after the removal lists the new names. You can then configure the same data element again.

The tool renames a data element only when stored values are the reason for the refusal. If DHIS2 refuses the delete for another reason, for example because one of your own indicators uses the data element, the tool does not rename it. The message gives the reason from DHIS2.

If the completeness indicator is kept and reads the reported (total) flag, the tool also keeps the data element and the predictor of that flag. The predictor stays in the tool's predictor groups, so the scheduled job continues to update the flag.

The renamed data elements keep their stored values, which analytics still includes. To delete one later:

> **Warning**
>
> The next step deletes all stored values of the data element and their change log. It cannot be undone.

1. Delete its values and change log with the API: `POST /api/maintenance/dataPruning/dataElements/<UID>`.
2. In the **Maintenance** app (in DHIS2 2.43, the **Metadata Management** app), delete the data element.

Find the renamed data elements in the **Maintenance** app or the **Metadata Management** app by searching for `DQ - (removed)`.

For **Count as complete when any category option combo has a value**, the completeness indicator uses the reported (total) data element of the outlier metric. If the completeness indicator is not deleted, the tool also keeps that data element and its predictor, so the indicator keeps working.

## Update configurations from an earlier version { #tool-dq-helper-update }

Configurations created with versions 1.0 and 1.1 calculate the metrics when a chart is opened. Their indicators show no value, or wrong values, in quarters and years. The **Configuration** tab marks them **Outdated configuration**.

The update adds the predictors and data elements of the [stored flags](#tool-dq-helper-flags), and rewrites the numerators and denominators of the indicators to use them. The indicators keep their names and IDs, so charts and dashboards keep working. The outlier threshold predictor and data element are kept, with their stored thresholds.

> **Warning**
>
> The update rewrites the numerators and denominators of the indicators in place. Some values in charts and dashboards that use these indicators change (see [Differences from version 1.1](#tool-dq-helper-differences)). You cannot undo the update, except by restoring a backup of the database. Tell the users of these charts and dashboards.

1. On the **Configuration** tab, click **Update configuration** on the card.
2. Click **Update** in the confirmation dialog.
3. Run the predictor groups for past periods (see [Fill in past periods](#tool-dq-helper-backfill)). Until you do, past quarters and years are blank or incomplete, and completeness of a total with **Count as complete when any category option combo has a value** shows 0 %.

If you have not scheduled the flags job yet, schedule it (see [Schedule the predictor jobs](#tool-dq-helper-schedule)).

### Differences from version 1.1 { #tool-dq-helper-differences }

In the period type of the data set, the values are not the same as in version 1.1:

- **Consistency** has no history check. Version 1.1 left out facilities in their first year (no value). Now they count as not consistent, so consistency is lower where facilities are new. Configurations from before version 1.0 worked the same way.
- **Values that are outliers (%)** counts all reported values in the denominator, including the values of a facility's first months, which have no threshold yet. Version 1.1 counted only values with a threshold. No value can be an outlier without a threshold, so the share is slightly lower for new facilities.
- **Excluding outliers (%)** includes values without a threshold in the numerator and the denominator.
- The indicators show 0 % instead of no value when values were reported but nothing is stored in the numerator. Completeness shows 0 % where reports were expected but nothing was reported.
- Data sets with an attribute combination: thresholds and outliers are calculated for each attribute option. Version 1.1 added the values and the thresholds of the options together.

## Convert a configuration from before version 1.0 { #tool-dq-helper-convert-legacy }

Configurations created with versions of the tool before 1.0, or with the earlier guidance, use up to eight predictors and eight data elements for each data element. They also store flags for each facility and period, like the current version. The tool does not convert them: the objects have stored data values, and charts, dashboards, and other indicators can depend on them. Convert by hand, and test on a copy of the database first.

> **Warning**
>
> Deleting metadata that charts, dashboards, or other indicators use breaks them. Check every object before you delete it.

Hints for the conversion:

- Find the objects. On the **Configuration** tab, click **Show details** on the card to see the UID of every object. If the configuration has no card, the earlier version did not record it in the data store. Find its objects by name: they start with `DQ - ` and the data element name.
- Check where the objects are used. Look for charts, pivot tables, and dashboards that use the indicators and the data elements.
- Convert in one of two ways:
    - Adopt the old objects. This keeps their stored history. Four of the old predictors correspond to the current ones:

        | Old predictor                                      | Current predictor |
        | -------------------------------------------------- | ----------------- |
        | Outliers (`DQ - <name> outliers`)                  | Value if outlier  |
        | Reported in all the last 12 months                 | Reported in all   |
        | Reported in any of the last 12 months              | Reported in any   |
        | Data reported for any disaggregation (totals only) | Reported (total)  |
        1. Change the generator of the old outliers predictor to `if(isNotNull(#{<threshold>}) && #{<source>} > #{<threshold>}, #{<source>}, 0)`. Without `isNotNull`, a missing threshold counts as 0, and every value of a facility's first months is stored as an outlier.
        2. In these four predictors, set the organisation units providing data to include descendants (`DESCENDANTS`). In DHIS2 2.43.2.1 and earlier 2.43 versions, predictors that use only the selected level generate nothing ([DHIS2-21966](https://dhis2.atlassian.net/browse/DHIS2-21966), fixed in 2.43.3).
        3. Rewrite the expressions of the old indicators with the current expressions (see the data quality chapters of the implementation guide), using these data elements.
        4. Put the threshold predictor in the thresholds job, and the four predictors in the flags job (see [Schedule the predictor jobs](#tool-dq-helper-schedule)).
        5. Delete the other old objects (non-outlier count, non-outlier values, outlier count) when nothing depends on them. Delete the data values of a data element before the data element itself.

        Outliers stored before the change still follow the old threshold method until you run the predictors again for those periods. The tool does not track a configuration converted this way.

    - Remove the configuration and its metadata. On the card, click **Remove** and choose **Also delete the generated DHIS2 metadata**, then configure the data element again. The new indicators have new UIDs, so charts and dashboards must be updated. The stored history is lost; fill in past periods again (see [Fill in past periods](#tool-dq-helper-backfill)). The import is blocked while objects with the same names exist. Data elements that DHIS2 cannot delete are renamed (see [Remove a configuration](#tool-dq-helper-remove)).

## Known limitations { #tool-dq-helper-limitations }

- Only monthly and quarterly data sets are supported. Other period types, for example weekly or yearly, are disabled in the form.
- Stored values can go out of date. Late or edited data change the thresholds of the next 12 months (8 quarters), and the consistency flags of the next 12 months (4 quarters). The flags job recalculates only its own window. Outlier and consistency flags of older periods can disagree with the current data and thresholds. If those figures matter, run the predictor groups again for the older periods: after correcting data of one year, run that year and the next. When a run gives no value any more, DHIS2 marks the stored value as deleted, and analytics ignores it.
- The predictors write and delete values only for organisation units at the chosen level. If a facility moves to another level, its stored thresholds and flags stay and keep counting in the totals above it. Delete them, or run the predictors before the move.
- The tool does not need stored zeros, and it does not need zeros in analytics. The flag data elements never store zeros, and no metric depends on them. You do not need to change any zero setting for the tool. A reported 0 in the source data element counts as not reported, because by default DHIS2 does not store it.

    A country can choose to store zeros for a source data element (`zeroIsSignificant` in the data element) and to include them in analytics (the system setting **Include zero data values in analytics tables**). This changes the metrics:

    - With stored zeros, the predictor flags (consistency, and reported (total)) count a reported 0 as reported.
    - The value counts (completeness, and **Values that are outliers (%)** without reported (total)) count a reported 0 only if the system setting is also on.

- Data sets with an attribute combination (for example implementing partners, or nationality) store values for each attribute option. The predictors calculate thresholds and flags for each attribute option. Expected reports exist only where the category options are assigned to the organisation unit, so completeness can be above 100 % where data are entered for an option that is not assigned. The indicators give correct values by attribute option, as a dimension or as a filter, and in total. The preview shows a warning for such data sets.
- Completeness counts every value of the data element, but uses the expected reports of the chosen data set only. If the data element is also collected through another data set, or has values at organisation units that the data set is not assigned to, completeness can be higher than 100 %. The predictors also calculate thresholds and flags for those organisation units.
- Aggregation levels are not supported. If the data element has aggregation levels, the predictors add up the values of all organisation units below the chosen level, but analytics shows the data element from the values stored at each level only. The indicators can then be wrong, or blank above the chosen level. The preview shows a warning for such data elements.
- Thresholds are stored as whole numbers, also for decimal data. A value between the calculated and the rounded threshold can change outlier status, and a threshold below 0.5 is stored as nothing, so no value is assessed. Outlier values are stored to 4 significant digits, so for decimal data, such as rainfall, **Outlier values** and **Excluding outliers (%)** are approximate.
- Completeness without disaggregation, with one disaggregation, or with a proxy counts stored values, not facilities. A facility that has more than one value for the same period counts more than once. This happens when a data element without disaggregation also has values in other category option combinations, for example from an earlier category combination. It also happens when values are stored at organisation units above the chosen level. Completeness can then be higher than 100 %. For a data element with disaggregations, choose **Total (all disaggregations combined)** with **Count as complete when any category option combo has a value**: it counts each facility once. For a data element without disaggregation, move or delete the values in the other category option combinations first.
- With several filter periods, for example the three months of a quarter as filters, a facility that opened or closed during those periods gets its expected reports from the first filter period only.
- The tool refuses a proxy disaggregation that is not a valid combination of the categories of the data element. Such combinations are left behind when the categories of a category combination change. Choose another disaggregation, or repair the category combination first.
- The indicators work with the Doris analytics database. The Doris problem of version 1.1 ([DHIS2-21793](https://dhis2.atlassian.net/browse/DHIS2-21793)) does not apply, because the indicators no longer use `subExpression()`.
- With the modified Z-score, a facility that reported the same value in every period of the window has a threshold equal to that value, so any increase is an outlier. Use standard deviations for such data.
- Each configuration stores 3 to 4 values on average for each facility-month with data, thresholds included. The flag for reported in any of the last 12 months continues for 12 months (4 quarters) after a facility's last report. Measured on DHIS2 2.42.7.1 with 8,783 facilities and two configurations, for one year: the threshold predictor took 41 to 52 seconds, and all flag predictors 19 to 35 seconds. For three months: 14 to 16 seconds, and 12 to 18 seconds. The analytics table update took 48 % longer after the stored values were added. All indicator queries took 2.3 seconds or less. An extrapolation, not a measurement, for about 13,000 facilities and 21 configurations: about 27 to 36 minutes for the nightly predictors (6 to 9 minutes of that for the flags), and 31 to 45 minutes for each year of past periods.
- DHIS2 does not delete data elements with stored values. The tool renames them instead. See [Remove a configuration](#tool-dq-helper-remove).
- In DHIS2 2.43 (2.43.0 to at least 2.43.3), runs of several predictors stop after the first predictor that writes values ([DHIS2-22657](https://dhis2.atlassian.net/browse/DHIS2-22657)). See [DHIS2 2.43](#tool-dq-helper-schedule-v43).
- Configurations cannot be moved between instances. The data store holds UIDs, which differ between instances.
- The tool sets no `code` on the metadata it creates, so it does not check codes for conflicts.
- Configurations created with versions of the tool before 1.0 use a chain of up to eight predictors. They still work, and you can view, edit, and remove them. In DHIS2 2.43.2.1 and earlier 2.43 versions, their consistency and outlier counts stop updating, because predictors that use only the selected organisation unit level generate nothing ([DHIS2-21966](https://dhis2.atlassian.net/browse/DHIS2-21966), fixed in 2.43.3). See [Convert a configuration from before version 1.0](#tool-dq-helper-convert-legacy).
