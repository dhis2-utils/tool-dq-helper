// "Add new" tab: select a data set, data element, (disaggregation),
// org unit level and outlier threshold; preview the generated metadata;
// import it.
import { useConfig } from '@dhis2/app-runtime'
import i18n from '@dhis2/d2-i18n'
import {
    Button,
    ButtonStrip,
    Modal,
    ModalActions,
    ModalContent,
    ModalTitle,
    NoticeBox,
    Radio,
    SingleSelectField,
    SingleSelectOption,
} from '@dhis2/ui'
import type { UseQueryResult } from '@tanstack/react-query'
import { useQueryClient } from '@tanstack/react-query'
import React, { useRef, useState } from 'react'
import styles from './ConfigurePage.module.css'
import { ImportResultsTable } from '@/components/ImportResultsTable'
import { LoadingLayer } from '@/components/LoadingLayer'
import { Panel } from '@/components/Panel'
import { PreviewSection } from '@/components/PreviewSection'
import type { OutlierMethod } from '@/components/ThresholdField'
import {
    ThresholdField,
    defaultThreshold,
    isValidThreshold,
} from '@/components/ThresholdField'
import type {
    DataElementOption,
    DataSetListItem,
    OuLevelOption,
} from '@/hooks/queries'
import { useDataElements, useDataSets, useOuLevels } from '@/hooks/queries'
import { useApi } from '@/hooks/useApi'
import { useAppAlerts } from '@/hooks/useAppAlerts'
import { errorMessage } from '@/lib/api'
import type { CompletenessApproach } from '@/lib/configure'
import { buildPendingImport } from '@/lib/configure'
import { runImport } from '@/lib/importer'
import { formatOuLevelName } from '@/lib/labels'
import { periodProfile } from '@/lib/templates'
import type { BaseConfig, ImportResultRow, PendingImport } from '@/lib/types'

const TOTAL = '__total__'

interface SelectProps {
    selected?: string
    onChange: (selected: string) => void
}

const DataSetField = ({
    query,
    selected,
    onChange,
}: SelectProps & { query: UseQueryResult<DataSetListItem[], Error> }) => (
    <div className={styles.formField}>
        <SingleSelectField
            label={i18n.t('Data set')}
            filterable
            noMatchText={i18n.t('No data sets match the filter')}
            loading={query.isLoading}
            error={Boolean(query.error)}
            validationText={
                query.error
                    ? i18n.t('Failed to load data sets ({{- message}})', {
                          message: errorMessage(query.error),
                      })
                    : undefined
            }
            helpText={i18n.t(
                'Only monthly and quarterly data sets are supported. Other data sets are disabled.'
            )}
            selected={selected}
            onChange={({ selected: value }) => onChange(value)}
        >
            {(query.data || []).map((dataSet) => (
                <SingleSelectOption
                    key={dataSet.id}
                    value={dataSet.id}
                    label={dataSet.displayName}
                    disabled={!periodProfile(dataSet.periodType || '')}
                />
            ))}
        </SingleSelectField>
    </div>
)

const DataElementField = ({
    query,
    dataSetId,
    selected,
    onChange,
}: SelectProps & {
    query: UseQueryResult<DataElementOption[], Error>
    dataSetId?: string
}) => (
    <div className={styles.formField}>
        <SingleSelectField
            label={i18n.t('Data element')}
            filterable
            noMatchText={i18n.t('No data elements match the filter')}
            loading={Boolean(dataSetId) && query.isLoading}
            disabled={!dataSetId}
            selected={selected}
            error={Boolean(query.error)}
            validationText={
                query.error
                    ? i18n.t('Failed to load data elements ({{- message}})', {
                          message: errorMessage(query.error),
                      })
                    : undefined
            }
            helpText={i18n.t(
                'Only numeric data elements are listed. Data elements that are already configured are disabled.'
            )}
            onChange={({ selected: value }) => onChange(value)}
        >
            {(query.data || []).map((dataElement) => (
                <SingleSelectOption
                    key={dataElement.id}
                    value={dataElement.id}
                    label={dataElement.name}
                    disabled={dataElement.alreadyConfigured}
                />
            ))}
        </SingleSelectField>
    </div>
)

const DisaggregationField = ({
    dataElement,
    selected,
    onChange,
}: SelectProps & { dataElement: DataElementOption }) => {
    const overrideSuffix =
        dataElement.catComboSource === 'data set override'
            ? i18n.t(' — from data set override')
            : ''
    return (
        <div className={styles.formField}>
            <SingleSelectField
                label={i18n.t('Disaggregation')}
                filterable
                noMatchText={i18n.t('No disaggregations match the filter')}
                selected={selected}
                onChange={({ selected: value }) => onChange(value)}
            >
                <SingleSelectOption
                    value={TOTAL}
                    label={
                        i18n.t('Total (all disaggregations combined)') +
                        overrideSuffix
                    }
                />
                {dataElement.cocs.map((coc) => (
                    <SingleSelectOption
                        key={coc.id}
                        value={coc.id}
                        label={coc.name + overrideSuffix}
                    />
                ))}
            </SingleSelectField>
        </div>
    )
}

const OuLevelField = ({
    query,
    dataSetId,
    selected,
    onChange,
}: SelectProps & {
    query: UseQueryResult<OuLevelOption[], Error>
    dataSetId?: string
}) => (
    <div className={styles.formField}>
        <SingleSelectField
            label={i18n.t('Organisation unit level')}
            filterable
            noMatchText={i18n.t('No levels match the filter')}
            loading={Boolean(dataSetId) && query.isLoading}
            disabled={!dataSetId}
            error={Boolean(query.error)}
            validationText={
                query.error
                    ? i18n.t(
                          'Failed to load organisation unit levels ({{- message}})',
                          { message: errorMessage(query.error) }
                      )
                    : undefined
            }
            selected={selected}
            onChange={({ selected: value }) => onChange(value)}
        >
            {(query.data || []).map((level) => (
                <SingleSelectOption
                    key={level.id}
                    value={level.id}
                    disabled={!level.assigned}
                    label={
                        formatOuLevelName(level.level, level.displayName) +
                        (level.assigned
                            ? ''
                            : i18n.t(' (not assigned to data set)'))
                    }
                />
            ))}
        </SingleSelectField>
    </div>
)

type Approach = 'proxy' | 'anyValue'

const CompletenessApproachField = ({
    dataElement,
    approach,
    proxyOperandId,
    onChange,
}: {
    dataElement: DataElementOption
    approach: Approach
    proxyOperandId?: string
    onChange: (approach: Approach, proxyOperandId?: string) => void
}) => (
    <div className={styles.formField}>
        <p className={styles.tableLabel}>
            {i18n.t('Disaggregation completeness approach')}
        </p>
        <div className={styles.radioGroup}>
            <Radio
                label={i18n.t('Use one category option combo as proxy')}
                checked={approach === 'proxy'}
                onChange={() => onChange('proxy', proxyOperandId)}
            />
            <Radio
                label={i18n.t(
                    'Count as complete when any category option combo has a value'
                )}
                checked={approach === 'anyValue'}
                onChange={() => onChange('anyValue', undefined)}
            />
        </div>
        {approach === 'proxy' && (
            <SingleSelectField
                label={i18n.t('Disaggregation to use as proxy')}
                filterable
                noMatchText={i18n.t('No disaggregations match the filter')}
                selected={proxyOperandId}
                onChange={({ selected }) => onChange('proxy', selected)}
            >
                {dataElement.cocs.map((coc) => (
                    <SingleSelectOption
                        key={coc.id}
                        value={`${dataElement.id}.${coc.id}`}
                        label={coc.name}
                    />
                ))}
            </SingleSelectField>
        )}
    </div>
)

const OutlierFields = ({
    method,
    threshold,
    onChange,
}: {
    method: OutlierMethod
    threshold: string
    onChange: (method: OutlierMethod, threshold: string) => void
}) => (
    <>
        <div className={styles.formField}>
            <SingleSelectField
                label={i18n.t('Outlier detection method')}
                selected={method}
                onChange={({ selected }) => {
                    const newMethod = selected as OutlierMethod
                    onChange(newMethod, defaultThreshold(newMethod))
                }}
            >
                <SingleSelectOption
                    value="modZ"
                    label={i18n.t('Modified Z-score (recommended)')}
                />
                <SingleSelectOption
                    value="sd"
                    label={i18n.t('Standard deviations from mean')}
                />
            </SingleSelectField>
        </div>

        <div className={styles.formField}>
            <ThresholdField
                label={
                    method === 'modZ'
                        ? i18n.t('Outlier threshold (modified Z-score)')
                        : i18n.t(
                              'Outlier threshold (standard deviations from mean)'
                          )
                }
                method={method}
                value={threshold}
                onChange={(value) => onChange(method, value)}
            />
        </div>
    </>
)

/**
 * What the configuration stores and which jobs it needs. Shown with the
 * preview, so it is read before the import.
 */
const StoredFlagsNotice = () => {
    const { serverVersion } = useConfig()
    // DHIS2-22657: on 2.43 a run of several predictors stops after the first
    const isV43 = serverVersion?.minor === 43
    return (
        <NoticeBox title={i18n.t('Predictor jobs needed')}>
            <p>
                {i18n.t(
                    'The predictors store an outlier threshold and flags (outlier values, reported, reported in all and in any of the last periods) for each org unit and period. The indicators add up the flags, so they are correct in any period: months, quarters and years.',
                    // The text contains ": ", which i18next reads as a namespace separator
                    { nsSeparator: '-:-' }
                )}
            </p>
            <p>
                {i18n.t(
                    'Schedule two predictor jobs that run every night before analytics: first the threshold group ({{- thresholdGroup}}, relative start -365 days), then the flag group ({{- flagsGroup}}, relative start -122 days, or -183 days if any configured data set is quarterly).',
                    {
                        thresholdGroup:
                            'DQ - Data quality predictors (thresholds)',
                        flagsGroup: 'DQ - Data quality predictors (flags)',
                        nsSeparator: '-:-',
                    }
                )}
            </p>
            {isV43 && (
                <p>
                    {i18n.t(
                        'On DHIS2 2.43, a predictor group job stops after the first predictor (DHIS2-22657). Create one job for each predictor; see the user guide.'
                    )}
                </p>
            )}
            <p>
                {i18n.t(
                    'Flags exist only for periods the predictors have run for. To get values for past quarters and years, run both groups for past periods, one year at a time, outside working hours.'
                )}
            </p>
            <p>
                {i18n.t(
                    'Until you fill in past periods, completeness of a total with "Count as complete when any category option combo has a value" shows 0 %.'
                )}
            </p>
        </NoticeBox>
    )
}

const PreviewPanel = ({
    pending,
    busy,
    panelRef,
    onImport,
}: {
    pending: PendingImport
    busy: boolean
    panelRef: React.RefObject<HTMLDivElement | null>
    onImport: () => void
}) => {
    const hasConflicts = pending.conflicts.size > 0
    return (
        <div ref={panelRef} className={styles.section}>
            <Panel>
                <h3>{i18n.t('Preview')}</h3>
                <StoredFlagsNotice />
                <PreviewSection pending={pending} />
                <div className={styles.actions}>
                    <Button
                        primary
                        disabled={hasConflicts || busy}
                        onClick={onImport}
                    >
                        {i18n.t('Import')}
                    </Button>
                    {hasConflicts && (
                        <span className={styles.conflictLegend}>
                            ⚠ {i18n.t('already exists')}
                        </span>
                    )}
                </div>
            </Panel>
        </div>
    )
}

const ImportResultsPanel = ({
    results,
    onClose,
}: {
    results: ImportResultRow[]
    onClose: () => void
}) => (
    <div className={styles.section}>
        <Panel>
            <h3>{i18n.t('Import results')}</h3>
            <ImportResultsTable results={results} />
            <div className={styles.actions}>
                <Button secondary onClick={onClose}>
                    {i18n.t('Close')}
                </Button>
            </div>
        </Panel>
    </div>
)

const ConfirmImportModal = ({
    name,
    busy,
    onCancel,
    onImport,
}: {
    name: string
    busy: boolean
    onCancel: () => void
    onImport: () => void
}) => (
    <Modal position="middle" onClose={onCancel}>
        <ModalTitle>{i18n.t('Confirm import')}</ModalTitle>
        <ModalContent>
            {i18n.t(
                "Configure data quality metrics metadata for '{{- name}}'?",
                { name }
            )}
        </ModalContent>
        <ModalActions>
            <ButtonStrip end>
                <Button secondary onClick={onCancel}>
                    {i18n.t('Cancel')}
                </Button>
                <Button primary disabled={busy} onClick={onImport}>
                    {i18n.t('Import')}
                </Button>
            </ButtonStrip>
        </ModalActions>
    </Modal>
)

/** What the form selections add up to, and whether Preview is possible. */
const deriveSelection = (form: {
    dataSetId?: string
    dataElement?: DataElementOption
    disaggregation?: string
    completenessApproach: Approach
    proxyOperandId?: string
    ouLevelId?: string
    thresholdValid: boolean
}) => {
    const { dataElement, disaggregation } = form
    const isDisaggregated = Boolean(
        dataElement && dataElement.catComboName.toLowerCase() !== 'default'
    )
    const showCompletenessChoice = isDisaggregated && disaggregation === TOTAL
    // Effective source: operand id (deId.cocId) when a single
    // disaggregation was picked, otherwise the bare data element id
    const singleDisaggregation =
        isDisaggregated && disaggregation && disaggregation !== TOTAL
    const effectiveDeSourceId =
        dataElement && singleDisaggregation
            ? `${dataElement.id}.${disaggregation}`
            : dataElement?.id
    const completenessReady =
        !showCompletenessChoice ||
        form.completenessApproach !== 'proxy' ||
        Boolean(form.proxyOperandId)
    const canPreview = Boolean(
        form.dataSetId &&
        dataElement &&
        (!isDisaggregated || disaggregation) &&
        form.ouLevelId &&
        form.thresholdValid &&
        completenessReady
    )
    return {
        isDisaggregated,
        showCompletenessChoice,
        effectiveDeSourceId,
        canPreview,
    }
}

export const ConfigurePage = ({ baseConfig }: { baseConfig: BaseConfig }) => {
    const api = useApi()
    const alerts = useAppAlerts()
    const queryClient = useQueryClient()

    const [dataSetId, setDataSetId] = useState<string>()
    const [dataElementId, setDataElementId] = useState<string>()
    const [disaggregation, setDisaggregation] = useState<string>()
    const [completenessApproach, setCompletenessApproach] = useState<
        'proxy' | 'anyValue'
    >('proxy')
    const [proxyOperandId, setProxyOperandId] = useState<string>()
    const [ouLevelId, setOuLevelId] = useState<string>()
    const [outlierMethod, setOutlierMethod] = useState<OutlierMethod>('modZ')
    const [threshold, setThreshold] = useState(defaultThreshold('modZ'))

    const [busy, setBusy] = useState(false)
    const [pending, setPending] = useState<PendingImport | null>(null)
    const [confirmOpen, setConfirmOpen] = useState(false)
    const [importResults, setImportResults] = useState<
        ImportResultRow[] | null
    >(null)

    const previewRef = useRef<HTMLDivElement>(null)

    const dataSets = useDataSets()
    const dataElements = useDataElements(dataSetId)
    const ouLevels = useOuLevels(dataSetId)

    const selectedDataElement: DataElementOption | undefined =
        dataElements.data?.find((option) => option.id === dataElementId)
    const {
        isDisaggregated,
        showCompletenessChoice,
        effectiveDeSourceId,
        canPreview,
    } = deriveSelection({
        dataSetId,
        dataElement: selectedDataElement,
        disaggregation,
        completenessApproach,
        proxyOperandId,
        ouLevelId,
        thresholdValid: isValidThreshold(threshold, outlierMethod),
    })

    const clearPreview = () => {
        setPending(null)
        setImportResults(null)
    }

    const onPreview = async () => {
        setBusy(true)
        clearPreview()
        try {
            const result = await buildPendingImport(
                api,
                {
                    deSourceId: effectiveDeSourceId as string,
                    dataSetId: dataSetId as string,
                    ouLevelId: ouLevelId as string,
                    outlierMethod,
                    threshold,
                    completenessApproach: showCompletenessChoice
                        ? (completenessApproach as CompletenessApproach)
                        : 'standard',
                    proxyOperandId,
                    userGroupId: baseConfig.userGroup,
                },
                alerts.showWarning
            )
            setPending(result)
            if (result.conflicts.size > 0) {
                alerts.showWarning(
                    result.conflicts.size === 1
                        ? i18n.t(
                              '1 name/shortName conflict found — highlighted in preview.'
                          )
                        : i18n.t(
                              '{{total}} name/shortName conflicts found — highlighted in preview.',
                              { total: result.conflicts.size }
                          )
                )
            }
            setTimeout(() => {
                previewRef.current?.scrollIntoView({
                    behavior: 'smooth',
                    block: 'start',
                })
            }, 100)
        } catch (error) {
            console.error('Preview configuration failed:', error)
            alerts.showError(
                i18n.t('Failed to preview configuration ({{- message}})', {
                    message: errorMessage(error),
                })
            )
        } finally {
            setBusy(false)
        }
    }

    const onImport = async () => {
        if (!pending || busy) {
            return
        }
        setConfirmOpen(false)
        setBusy(true)
        try {
            const results = await runImport(api, pending, baseConfig)
            setImportResults(results)
            setPending(null)
            // New config affects the overview and the disabled DEs
            await queryClient.invalidateQueries({ queryKey: ['overview'] })
            await queryClient.invalidateQueries({ queryKey: ['dataElements'] })
        } catch (error) {
            alerts.showError(
                i18n.t('Import failed ({{- message}})', {
                    message: errorMessage(error),
                })
            )
        } finally {
            setBusy(false)
        }
    }

    return (
        <div>
            {busy && <LoadingLayer />}

            <Panel narrow>
                <h2>{i18n.t('Configure data quality metadata')}</h2>
                <NoticeBox>
                    {i18n.t(
                        'All fields are required. Select a data set to begin.'
                    )}
                </NoticeBox>

                <DataSetField
                    query={dataSets}
                    selected={dataSetId}
                    onChange={(selected) => {
                        setDataSetId(selected)
                        setDataElementId(undefined)
                        setDisaggregation(undefined)
                        setProxyOperandId(undefined)
                        setOuLevelId(undefined)
                        clearPreview()
                    }}
                />

                <DataElementField
                    query={dataElements}
                    dataSetId={dataSetId}
                    selected={dataElementId}
                    onChange={(selected) => {
                        setDataElementId(selected)
                        setDisaggregation(undefined)
                        setProxyOperandId(undefined)
                        clearPreview()
                    }}
                />

                {isDisaggregated && selectedDataElement && (
                    <DisaggregationField
                        dataElement={selectedDataElement}
                        selected={disaggregation}
                        onChange={(selected) => {
                            setDisaggregation(selected)
                            setProxyOperandId(undefined)
                            clearPreview()
                        }}
                    />
                )}

                {showCompletenessChoice && selectedDataElement && (
                    <CompletenessApproachField
                        dataElement={selectedDataElement}
                        approach={completenessApproach}
                        proxyOperandId={proxyOperandId}
                        onChange={(approach, proxy) => {
                            setCompletenessApproach(approach)
                            setProxyOperandId(proxy)
                            clearPreview()
                        }}
                    />
                )}

                <OuLevelField
                    query={ouLevels}
                    dataSetId={dataSetId}
                    selected={ouLevelId}
                    onChange={(selected) => {
                        setOuLevelId(selected)
                        clearPreview()
                    }}
                />

                <OutlierFields
                    method={outlierMethod}
                    threshold={threshold}
                    onChange={(method, value) => {
                        setOutlierMethod(method)
                        setThreshold(value)
                        clearPreview()
                    }}
                />

                <Button
                    primary
                    disabled={!canPreview || busy}
                    onClick={onPreview}
                >
                    {i18n.t('Preview')}
                </Button>
            </Panel>

            {pending && (
                <PreviewPanel
                    pending={pending}
                    busy={busy}
                    panelRef={previewRef}
                    onImport={() => setConfirmOpen(true)}
                />
            )}

            {importResults && (
                <ImportResultsPanel
                    results={importResults}
                    onClose={() => setImportResults(null)}
                />
            )}

            {confirmOpen && pending && (
                <ConfirmImportModal
                    name={pending.outlier.config['§NAME§'] as string}
                    busy={busy}
                    onCancel={() => setConfirmOpen(false)}
                    onImport={onImport}
                />
            )}
        </div>
    )
}
