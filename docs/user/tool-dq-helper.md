# Data Quality Configuration Tool { #tool-dq-helper }

## What the tool is for { #tool-dq-helper-about }

The Data Quality Configuration Tool creates the DHIS2 metadata that monitors the data quality of one data element: outliers, consistency of reporting and completeness. It is for system administrators who set up data quality dashboards for health facility data.

This documentation does not explain how to interpret the metrics. The method is described in the data quality chapters of the [DHIS2 implementation guide](https://docs.dhis2.org/en/implement/data-quality/overview.html).

## Before you start { #tool-dq-helper-before-you-start }

- The tool supports DHIS2 v41 and later.
- You need a user who can create and delete data elements, predictors, indicators and their groups, and who can write to the data store. In practice this is a superuser.
- The data set must have the period type **Monthly**.
- The instance must have an indicator type with factor 1, for example "Number". Most databases already have one.

> **Warning**
>
> The tool creates and deletes metadata. Try it on a copy of your database before you use it on a production instance.

## Install the tool { #tool-dq-helper-install }

Install the tool in one of two ways:

- **From GitHub:** download the zip file from the latest [release of tool-dq-helper](https://github.com/dhis2-utils/tool-dq-helper/releases). In the **App Management** app, upload the zip file.
- **From the toolbox:** install the tool from the DHIS2 Admin Toolbox app. <!-- VERIFY: tool-dq-helper is listed in tool-box tools.json -->

The tool is not published on the App Hub.

The first time you open the tool, it asks you to initialize the data store:

1. Click **Initialise**.

The tool creates a user group, the metadata groups it uses to track what it creates, and its configuration in the data store (namespace `dqConfig`).

## What the tool creates { #tool-dq-helper-metadata }

For each data element that you configure, the tool creates seven metadata objects:

| Metric       | What it measures                                                                                                                   | Metadata                                  |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Outliers     | Values above an outlier threshold. The threshold is calculated each month for each organisation unit, from the previous 12 months. | 1 predictor, 1 data element, 3 indicators |
| Consistency  | Facilities that reported in all of the last 12 months, out of the facilities that reported in any of them.                         | 1 indicator                               |
| Completeness | Facilities that reported a value, out of the reports expected for the data set.                                                    | 1 indicator                               |

The three outlier indicators are:

- **Values that are outliers (%)**: the share of values that are above the threshold.
- **Excluding outliers (%)**: the sum of the values that are not outliers, as a share of the sum of all values.
- **Outlier values**: the reported value itself when it is above the threshold. In a pivot table by facility and month, it lists only the outliers.

Only the outlier threshold is a stored value, written by a predictor. All the other metrics are indicators, which DHIS2 calculates when you open a chart or a pivot table. They do not need a scheduled job, and they do not go out of date when data is edited later.

The tool adds every object to its own metadata groups, so that it can find them again when you edit or remove a configuration.

![The Add new tab, before you choose a data set](resources/images/tool-dq-helper/add-new-empty.png)

## Configure a data element { #tool-dq-helper-configure }

1. Open the **Add new** tab.
2. In **Data set**, choose the data set. Type in the filter box to shorten the list.

    ![The data set list, filtered](resources/images/tool-dq-helper/filter-data-set.png)

3. In **Data element**, choose the data element. The list shows only numeric data elements. Data elements that are already configured are disabled.

    ![The form after a data set is selected](resources/images/tool-dq-helper/after-data-set.png)

4. If the data element has disaggregations, choose one in **Disaggregation**:
    - Choose a category option combination to monitor only that disaggregation.
    - Choose **Total (all disaggregations combined)** to monitor the total. Then, in **Disaggregation completeness approach**, choose how completeness is counted:
        - **Use one category option combo as proxy**: a facility counts as reporting when the proxy disaggregation has a value. Choose the proxy in **Disaggregation to use as proxy**.
        - **Count as complete when any category option combo has a value**: a facility counts as reporting when any disaggregation has a value.

    ![Total selected, with the completeness approach](resources/images/tool-dq-helper/total-completeness.png)

5. In **Organisation unit level**, choose the level where data is entered, usually the facility level. Levels that the data set is not assigned to are disabled.
6. In **Outlier detection method**, choose a method:
    - **Modified Z-score (recommended)**: the threshold is the median plus _k_ times the median absolute deviation divided by 0.6745. The outliers it detects do not distort it.
    - **Standard deviations from mean**: the threshold is the mean plus _k_ standard deviations. Use it for series that rarely change, where the modified Z-score flags every increase.
7. In **Outlier threshold**, enter _k_. The default is 3.5 for the modified Z-score (2.5 to 5.0) and 3.0 for standard deviations (2.0 to 4.0).

    ![The completed form](resources/images/tool-dq-helper/form-complete.png)

8. Click **Preview**.

## Review the preview and import { #tool-dq-helper-import }

The preview lists every data element, predictor and indicator that the tool will create, with names and expressions, grouped by metric.

![The preview of the metadata](resources/images/tool-dq-helper/preview.png)

The tool checks whether an object with the same name or short name already exists. Conflicting cells are marked **already exists**, and **Import** is disabled. A conflict usually means that the data element was configured before, and its configuration was removed without deleting the metadata. Delete the old metadata in the **Maintenance** app, or keep the existing configuration.

![A preview with name conflicts](resources/images/tool-dq-helper/preview-conflicts.png)

> **Warning**
>
> The next step creates metadata in DHIS2.

1. Click **Import**.
2. Click **Import** in the confirmation dialog.

The tool shows the status of each import step.

![The import results](resources/images/tool-dq-helper/import-results.png)

3. Click **Close**. The form keeps its values, so you can configure the next data element by changing only what differs.

## Schedule the threshold predictor { #tool-dq-helper-schedule }

The consistency and completeness indicators work after the next analytics table update. The outlier indicators also need the threshold predictor to run.

1. Open the **Scheduler** app.
2. Add a job of type **Predictor** for the predictor group **DQ - Data quality predictors (thresholds)**. Schedule it to run every night.
3. Schedule the analytics table update to run after the predictor job.

The outlier metrics show values after the first predictor run followed by an analytics table update.

## Review the configurations { #tool-dq-helper-review }

The **Configuration** tab lists every configured data element. Each card shows the data set and the configured metrics. The outlier metric shows the method and _k_.

![The Configuration tab](resources/images/tool-dq-helper/configuration.png)

1. Click **Show details** to see the UID of every metadata object.

    ![A configuration with its details](resources/images/tool-dq-helper/configuration-details.png)

If an object was deleted outside the tool, the card shows **⚠ missing metadata**. Hover over it to see which objects are missing.

## Change the outlier threshold { #tool-dq-helper-edit }

You can change _k_, but not the method. To change the method, the data element or the organisation unit level, remove the configuration and configure the data element again.

1. On the **Configuration** tab, click **Edit** on the card.
2. Enter the new threshold.

    ![Editing the outlier threshold](resources/images/tool-dq-helper/edit-threshold.png)

3. Click **Save**.

The tool updates the predictor expression and the names and descriptions of the outlier objects. Thresholds that are already stored keep the old value until the predictor job runs again.

## Remove a configuration { #tool-dq-helper-remove }

> **Warning**
>
> If you tick **Also delete the generated DHIS2 metadata**, the tool deletes the indicators, the predictor and the data element. Charts and dashboards that use the indicators stop working.

1. On the **Configuration** tab, click **Remove** on the card.
2. Optional: tick **Also delete the generated DHIS2 metadata**. If you leave it unticked, the tool removes only its own record, and the metadata stays in DHIS2.

    ![The Remove configuration dialog](resources/images/tool-dq-helper/remove-dialog.png)

3. Click **Remove**.

The tool deletes the metadata of a metric only if every object of that metric passes three checks:

- The object still belongs to the tool's metadata groups.
- Nobody edited the object after the import, except through this tool.
- Its name and description still match what the tool created.

If an object fails a check, the tool keeps all the metadata of that metric and says why. If DHIS2 refuses a delete, for example because a dashboard item uses an indicator, the tool reports which object type failed.

## Known limitations { #tool-dq-helper-limitations }

- Only monthly data sets are supported. For other period types, the tool shows a warning, and you must correct the generated expressions by hand.
- Use the indicators only with monthly periods. The 12-month windows follow the period type of the chart: in a quarterly chart, the consistency indicator means "the last 12 quarters".
- Instances that use the Doris analytics database are not supported yet ([DHIS2-21793](https://dhis2.atlassian.net/browse/DHIS2-21793)).
- With the modified Z-score, a facility that reported the same value in all 12 months has a threshold equal to that value, so any increase is an outlier. Use standard deviations for such data.
- A facility needs reports 12 to 24 months back before it has a consistency value. Facilities in their first year show no value.
- On DHIS2 v43, the threshold data element can be impossible to delete after the predictor has run, because of the data value change log. The tool deletes the other objects and reports the failure.
- Configurations cannot be moved between instances. The data store holds UIDs, which differ between instances.
- The tool sets no `code` on the metadata it creates, so it does not check codes for conflicts.
- Configurations created with versions of the tool before 1.0 use a chain of up to eight predictors. They still work, and you can view, edit and remove them. On DHIS2 2.43.0 and 2.43.1 their consistency and outlier counts stop updating; remove them and configure the data element again.
