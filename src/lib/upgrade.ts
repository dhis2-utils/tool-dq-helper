// Updating the indicator expressions of existing configurations to the
// current templates (EXPR_VERSION): the period guard and the COUNT
// completeness numerator, added in 1.1.0. Indicators are rewritten in
// place by UID, so favourites and dashboards keep working; names do not
// change. The edit time is recorded so the deletion safety gate still
// recognises the indicators as the app's own.
import type { D2Api } from './api'
import { recordEdit } from './edits'
import type { CompletenessForm, PeriodProfile } from './templates'
import {
    COMPLETENESS_TEXT,
    EXPR_VERSION,
    MONTHLY,
    fillTemplate,
    periodProfile,
    templateHybridCompleteness,
    templateHybridConsistency,
    templateHybridOutlier,
    thresholdGenerator,
} from './templates'
import { updateObjects } from './threshold'
import type {
    CheckType,
    MetadataObject,
    PlaceholderConfig,
    StoreEntry,
} from './types'

/** A V2 configuration has keys ending in _V2; legacy ones cannot be updated. */
const isV2 = (config: PlaceholderConfig | undefined): boolean =>
    Boolean(config && Object.keys(config).some((key) => key.endsWith('_V2§')))

/** True if any V2 configuration of the element has older expressions. */
export const isOutdated = (
    configs: Partial<Record<CheckType, PlaceholderConfig>>
): boolean =>
    Object.values(configs).some(
        (config) => isV2(config) && config?.['§EXPR_VERSION§'] !== EXPR_VERSION
    )

/**
 * The completeness form of a configuration. 1.1.0 stores it; for 1.0.x:
 * an operand source (one disaggregation or a proxy) counts values, and so
 * does a data element whose effective category combination in the data
 * set is the default; otherwise it is "any disaggregation".
 */
const completenessForm = async (
    api: D2Api,
    config: PlaceholderConfig
): Promise<CompletenessForm> => {
    if (
        config['§COMPL_FORM§'] === 'count' ||
        config['§COMPL_FORM§'] === 'any'
    ) {
        return config['§COMPL_FORM§']
    }
    const source = config['§DE_SOURCE§'] as string
    if (source.includes('.')) {
        return 'count'
    }
    const dataSet = await api.get<{
        dataSetElements: {
            dataElement: { id: string; categoryCombo?: { name: string } }
            categoryCombo?: { name: string }
        }[]
    }>(`dataSets/${config['§DS_SOURCE§']}`, {
        fields: 'dataSetElements[dataElement[id,categoryCombo[name]],categoryCombo[name]]',
    })
    const element = dataSet.dataSetElements.find(
        (dse) => dse.dataElement.id === source
    )
    const combo =
        element?.categoryCombo?.name || element?.dataElement.categoryCombo?.name
    return combo === 'default' ? 'count' : 'any'
}

const profileOf = (
    config: PlaceholderConfig,
    fallback: PeriodProfile
): PeriodProfile =>
    periodProfile((config['§PERIOD_TYPE§'] as string) || '') || fallback

/** Copy expressions and descriptions from the generated indicators. */
const rewriteIndicators = async (
    api: D2Api,
    generated: MetadataObject[]
): Promise<void> => {
    const byId = new Map(
        generated.map((indicator) => [indicator.id, indicator])
    )
    await updateObjects(api, {
        endpoint: 'indicators',
        ids: [...byId.keys()],
        mutate: (indicator) => {
            const fresh = byId.get(indicator.id)
            if (!fresh) {
                return
            }
            indicator.numerator = fresh.numerator
            indicator.denominator = fresh.denominator
            indicator.numeratorDescription = fresh.numeratorDescription
            indicator.denominatorDescription = fresh.denominatorDescription
            indicator.description = fresh.description
        },
    })
}

/** The threshold generator of the current version (minimum samples). */
const rewriteThresholdPredictor = async (
    api: D2Api,
    config: PlaceholderConfig,
    fallback: PeriodProfile
): Promise<void> => {
    const method = config['§VAL_MODZ§'] ? 'modZ' : 'sd'
    const k = (config['§VAL_MODZ§'] || config['§VAL_STDDEV§']) as string
    const generator = thresholdGenerator(method, k, profileOf(config, fallback))
    await updateObjects(api, {
        endpoint: 'predictors',
        ids: [config['§PD_THRESHOLD_V2§'] as string],
        mutate: (predictor) => {
            if (predictor.generator) {
                predictor.generator.expression = generator.expression
                    .split('§DE_SOURCE§')
                    .join(config['§DE_SOURCE§'] as string)
                predictor.generator.missingValueStrategy = generator.strategy
            }
        },
    })
}

const stampFrom = async (api: D2Api, indicatorId: string): Promise<string> =>
    (
        await api.get<{ lastUpdated: string }>(`indicators/${indicatorId}`, {
            fields: 'lastUpdated',
        })
    ).lastUpdated

interface Located {
    store: StoreEntry[]
    index: number
    key: string
    config: PlaceholderConfig
}

const locate = (
    store: StoreEntry[],
    match: (key: string) => boolean
): Located | null => {
    const index = store.findIndex((entry) => match(Object.keys(entry)[0]))
    if (index === -1) {
        return null
    }
    const key = Object.keys(store[index])[0]
    return { store, index, key, config: store[index][key] }
}

/** Update the expressions of one configured data element. */
export const updateExpressions = async (
    api: D2Api,
    deId: string
): Promise<void> => {
    const [outliers, consistency, completeness] = await Promise.all([
        api.get<StoreEntry[]>('dataStore/dqConfig/outliers'),
        api.get<StoreEntry[]>('dataStore/dqConfig/consistency'),
        api.get<StoreEntry[]>('dataStore/dqConfig/completeness'),
    ])
    const outlier = locate(outliers, (key) => key === deId)
    const cons = locate(consistency, (key) => key === deId)
    const compl = locate(
        completeness,
        (key) => key === deId || key.split('.')[0] === deId.split('.')[0]
    )
    // 1.0.x configurations are monthly; the outlier configuration records
    // the period type from 1.1.0.
    const profile = outlier ? profileOf(outlier.config, MONTHLY) : MONTHLY

    const jobs: {
        located: Located
        bundle: () => Promise<MetadataObject[]>
        extra: PlaceholderConfig
    }[] = []
    if (outlier && isV2(outlier.config)) {
        const p = profileOf(outlier.config, profile)
        jobs.push({
            located: outlier,
            extra: { ...p.text },
            bundle: () => {
                const periodType =
                    (outlier.config['§PERIOD_TYPE§'] as string) || 'Monthly'
                const values = { ...p.text, ...outlier.config }
                return Promise.resolve(
                    fillTemplate(templateHybridOutlier(p, periodType), values)
                        .indicators || []
                )
            },
        })
    }
    if (cons && isV2(cons.config)) {
        const p = profileOf(cons.config, profile)
        jobs.push({
            located: cons,
            extra: { ...p.text },
            bundle: () =>
                Promise.resolve(
                    fillTemplate(templateHybridConsistency(p), {
                        ...p.text,
                        ...cons.config,
                    }).indicators || []
                ),
        })
    }
    if (compl && isV2(compl.config)) {
        const p = profileOf(compl.config, profile)
        const form = await completenessForm(api, compl.config)
        const text = COMPLETENESS_TEXT[form]
        jobs.push({
            located: compl,
            extra: { ...p.text, ...text },
            bundle: () =>
                Promise.resolve(
                    fillTemplate(templateHybridCompleteness(p, form), {
                        ...p.text,
                        ...compl.config,
                        ...text,
                    }).indicators || []
                ),
        })
    }

    for (const job of jobs) {
        // oxlint-disable-next-line no-await-in-loop -- one check at a time, so a failure leaves the others' stored state consistent
        const indicators = await job.bundle()
        // oxlint-disable-next-line no-await-in-loop -- see above
        await rewriteIndicators(api, indicators)
        if (job.located === outlier) {
            // oxlint-disable-next-line no-await-in-loop -- see above
            await rewriteThresholdPredictor(api, outlier.config, profile)
        }
        const { config } = job.located
        for (const [key, value] of Object.entries(job.extra)) {
            if (!config[key]) {
                config[key] = value
            }
        }
        if (job.located === compl) {
            // The completeness text placeholders follow the form just used.
            Object.assign(config, job.extra)
        }
        config['§EXPR_VERSION§'] = EXPR_VERSION
        if (indicators[0]) {
            // oxlint-disable-next-line no-await-in-loop -- see above
            recordEdit(config, await stampFrom(api, indicators[0].id))
        }
    }

    await Promise.all(
        (
            [
                ['outliers', outlier],
                ['consistency', cons],
                ['completeness', compl],
            ] as const
        )
            .filter(
                ([, located]) =>
                    located && jobs.some((job) => job.located === located)
            )
            .map(([storeKey, located]) =>
                api.put(
                    'dataStore/dqConfig',
                    storeKey,
                    (located as Located).store
                )
            )
    )
}
