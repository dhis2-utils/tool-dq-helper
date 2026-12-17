import { useConfig } from '@dhis2/app-runtime'
import i18n from '@dhis2/d2-i18n'
import React from 'react'
import styles from './InstructionsPage.module.css'
import { Panel } from '@/components/Panel'

export const InstructionsPage = () => {
    const { serverVersion } = useConfig()
    // DHIS2-22657: on 2.43 a run of several predictors stops after the first
    const isV43 = serverVersion?.minor === 43
    return (
        <Panel narrow className={styles.content}>
            <h2>{i18n.t('Instructions')}</h2>
            <p>
                {i18n.t(
                    'This app helps you set up automated data quality checks for your DHIS2 data elements. It creates three types of quality metrics:'
                )}
            </p>
            <ul>
                <li>
                    <strong>{i18n.t('Outliers')}</strong>
                    {': '}
                    {i18n.t(
                        'Identifies values that deviate significantly from the average'
                    )}
                </li>
                <li>
                    <strong>{i18n.t('Consistency')}</strong>
                    {': '}
                    {i18n.t(
                        'Checks if reported values are consistent across periods'
                    )}
                </li>
                <li>
                    <strong>{i18n.t('Completeness')}</strong>
                    {': '}
                    {i18n.t('Monitors if data is being reported as expected')}
                </li>
            </ul>
            <h3>{i18n.t('How to use')}</h3>
            <ol>
                <li>
                    {i18n.t(
                        'Select a data set to filter available data elements'
                    )}
                </li>
                <li>
                    {i18n.t(
                        'Choose the data element you want to configure quality checks for'
                    )}
                </li>
                <li>
                    {i18n.t(
                        'For disaggregated data elements, choose how to handle completeness:'
                    )}
                    <ul>
                        <li>
                            {i18n.t(
                                'Use one category option as a proxy for all'
                            )}
                        </li>
                        <li>
                            {i18n.t(
                                'Count as complete when any category has data'
                            )}
                        </li>
                    </ul>
                </li>
                <li>
                    {i18n.t(
                        'Select the organisation unit level where data is collected'
                    )}
                </li>
                <li>
                    {i18n.t(
                        'Choose the outlier detection method (modified Z-score or standard deviations from mean) and set its threshold'
                    )}
                </li>
                <li>
                    {i18n.t(
                        'Click Preview to review the configuration before importing'
                    )}
                </li>
            </ol>
            <h3>{i18n.t('After importing')}</h3>
            <p>
                {i18n.t(
                    'The metrics come from values that predictors store for each org unit and period: an outlier threshold, and flags for outliers and reporting. Schedule two predictor jobs that run every night, in this order, and finish before analytics:',
                    // The text contains ": ", which i18next reads as a namespace separator
                    { nsSeparator: '-:-' }
                )}
            </p>
            <ol>
                <li>
                    {i18n.t(
                        'The threshold group, DQ - Data quality predictors (thresholds), with relative start -365 days'
                    )}
                </li>
                <li>
                    {i18n.t(
                        'The flag group, DQ - Data quality predictors (flags), with relative start -122 days (-183 days if any configured data set is quarterly)'
                    )}
                </li>
            </ol>
            {isV43 && (
                <p>
                    {i18n.t(
                        'On DHIS2 2.43, a predictor group job stops after the first predictor (DHIS2-22657). Create one job for each predictor; see the user guide.'
                    )}
                </p>
            )}
            <p>
                {i18n.t(
                    'To get values for past quarters and years, run the threshold group and then the flag group for past periods, one year at a time, outside working hours.'
                )}
            </p>
        </Panel>
    )
}
