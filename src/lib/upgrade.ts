// Updating configurations created with 1.0.x and 1.1.0 to the current
// layout (EXPR_VERSION 3, "v1.5"): adds the flag predictors and data
// elements, and rewrites the indicators in place by UID, so favourites and
// dashboards keep working; names do not change. The threshold data element
// and predictor are kept. The edit time is recorded so the deletion safety
// gate still recognises the indicators as the app's own.
//
// Stored flags exist only from the first run of the flag predictors: past
// periods stay blank until the user runs the predictor groups backwards
// (documented, no app action).
import type { D2Api } from './api'
import { generateUids, shareMetadata } from './configure'
import { recordEdit } from './edits'
import { addToGroup } from './importer'
import { completenessKeyFor } from './overview'
import type {
    CompletenessForm,
    OutlierVariant,
    PeriodProfile,
} from './templates'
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
    BaseConfig,
    CheckType,
    MetadataBundle,
    MetadataObject,
    PlaceholderConfig,
    StoreEntry,
} from './types'

/** A V2 configuration has keys ending in _V2; legacy ones cannot be updated. */
const isV2 = (config: PlaceholderConfig | undefined): boolean =>
    Boolean(config && Object.keys(config).some((key) => key.endsWith('_V2§')))

/** True if any V2 configuration of the element has an older layout. */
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

/**
 * 'total' when the outlier check monitors the total of a disaggregated
 * data element: completeness "any disaggregation", or a proxy (the
 * completeness source is one disaggregation of the outlier source).
 */
const outlierVariant = (
    outlierConfig: PlaceholderConfig,
    complConfig: PlaceholderConfig | undefined,
    form: CompletenessForm | null
): OutlierVariant => {
    if (!complConfig) {
        return 'plain'
    }
    const outlierSource = outlierConfig['§DE_SOURCE§'] as string
    const complSource = complConfig['§DE_SOURCE§'] as string
    const proxy = complSource.includes('.') && !outlierSource.includes('.')
    return form === 'any' || proxy ? 'total' : 'plain'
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
    profile: PeriodProfile
): Promise<void> => {
    const method = config['§VAL_MODZ§'] ? 'modZ' : 'sd'
    const k = (config['§VAL_MODZ§'] || config['§VAL_STDDEV§']) as string
    const generator = thresholdGenerator(method, k, profile)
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

/** Placeholder keys of the flag objects each template adds. */
const FLAG_KEYS = {
    outlier: ['§DE_OUTLIERS_V3§', '§PD_OUTLIERS_V3§'],
    reported: ['§DE_REPORTED_V3§', '§PD_REPORTED_V3§'],
    consistency: [
        '§DE_CONS_ALL_V3§',
        '§PD_CONS_ALL_V3§',
        '§DE_CONS_ANY_V3§',
        '§PD_CONS_ANY_V3§',
    ],
}

/**
 * Give the flag keys a UID where the configuration has none yet. A
 * configuration keeps the UIDs of an earlier, interrupted update, so a
 * retry updates the same objects instead of creating duplicates.
 */
const assignUids = async (
    api: D2Api,
    config: PlaceholderConfig,
    keys: string[]
): Promise<void> => {
    const missing = keys.filter((key) => !config[key])
    if (missing.length === 0) {
        return
    }
    const uids = await generateUids(api, missing.length)
    for (const [index, key] of missing.entries()) {
        config[key] = uids[index]
    }
}

/** The objects of a filled bundle whose UIDs are among `ids`. */
const objectsWithIds = (
    bundle: MetadataBundle,
    ids: string[]
): MetadataBundle => ({
    dataElements: (bundle.dataElements || []).filter((object) =>
        ids.includes(object.id)
    ),
    predictors: (bundle.predictors || []).filter((object) =>
        ids.includes(object.id)
    ),
})

/** Import the flag objects and add them to the app-managed groups. */
const createFlagObjects = async (
    api: D2Api,
    bundle: MetadataBundle,
    baseConfig: BaseConfig
): Promise<void> => {
    shareMetadata(bundle, baseConfig.userGroup)
    await api.post('metadata', bundle)
    const dataElements = bundle.dataElements || []
    const predictors = bundle.predictors || []
    await addToGroup(api, {
        groupKind: 'dataElementGroups',
        groupId: baseConfig.dataElementGroup,
        members: dataElements,
    })
    await addToGroup(api, {
        groupKind: 'predictorGroups',
        groupId: baseConfig.predictorGroup,
        members: predictors,
    })
    if (baseConfig.predictorGroupFlags) {
        await addToGroup(api, {
            groupKind: 'predictorGroups',
            groupId: baseConfig.predictorGroupFlags,
            members: predictors,
        })
    }
}

interface Job {
    located: Located
    storeKey: 'outliers' | 'consistency' | 'completeness'
    // Filled bundle of the current templates
    bundle: MetadataBundle
    // Placeholder keys of the flag objects to create
    flagKeys: string[]
    extra: PlaceholderConfig
}

const saveStores = (api: D2Api, jobs: Job[]): Promise<unknown[]> => {
    const stores = new Map<string, StoreEntry[]>()
    for (const job of jobs) {
        stores.set(job.storeKey, job.located.store)
    }
    return Promise.all(
        [...stores.entries()].map(([storeKey, store]) =>
            api.put('dataStore/dqConfig', storeKey, store)
        )
    )
}

/** The data elements, configurations and settings an update needs. */
interface UpdateContext {
    outlier: Located | null
    cons: Located | null
    compl: Located | null
    profile: PeriodProfile
    periodType: string
    form: CompletenessForm | null
}

const loadContext = async (
    api: D2Api,
    deId: string
): Promise<UpdateContext> => {
    const [outliers, consistency, completeness] = await Promise.all([
        api.get<StoreEntry[]>('dataStore/dqConfig/outliers'),
        api.get<StoreEntry[]>('dataStore/dqConfig/consistency'),
        api.get<StoreEntry[]>('dataStore/dqConfig/completeness'),
    ])
    const outlier = locate(outliers, (key) => key === deId)
    const cons = locate(consistency, (key) => key === deId)
    const complKey = completenessKeyFor(completeness, deId, [
        outliers,
        consistency,
    ])
    const compl = locate(completeness, (key) => key === complKey)
    // 1.0.x configurations are monthly; the outlier configuration records
    // the period type from 1.1.0.
    const profile = outlier ? profileOf(outlier.config, MONTHLY) : MONTHLY
    const periodType =
        (outlier?.config['§PERIOD_TYPE§'] as string | undefined) || 'Monthly'
    const form =
        compl && isV2(compl.config)
            ? await completenessForm(api, compl.config)
            : null
    return { outlier, cons, compl, profile, periodType, form }
}

/** Build the update jobs, with UIDs for the new flag objects. */
const planJobs = async (api: D2Api, context: UpdateContext): Promise<Job[]> => {
    const { outlier, cons, compl, profile, periodType, form } = context
    const text = profile.text
    const jobs: Job[] = []
    if (!outlier || !isV2(outlier.config)) {
        throw new Error(
            'The outlier configuration is missing; this configuration cannot be updated.'
        )
    }
    // The consistency predictors need the org unit level and the default
    // category option combo, which only the outlier configuration records.
    const shared = {
        '§OU_LEVEL§': outlier.config['§OU_LEVEL§'],
        '§COC_DEFAULT§': outlier.config['§COC_DEFAULT§'],
    } as PlaceholderConfig

    const variant = outlierVariant(outlier.config, compl?.config, form)
    const outlierKeys = [
        ...FLAG_KEYS.outlier,
        ...(variant === 'total' ? FLAG_KEYS.reported : []),
    ]
    await assignUids(api, outlier.config, outlierKeys)
    jobs.push({
        located: outlier,
        storeKey: 'outliers',
        flagKeys: outlierKeys,
        extra: { ...text },
        bundle: fillTemplate(
            templateHybridOutlier(profile, periodType, variant),
            { ...text, ...outlier.config }
        ),
    })

    if (cons && isV2(cons.config)) {
        await assignUids(api, cons.config, FLAG_KEYS.consistency)
        jobs.push({
            located: cons,
            storeKey: 'consistency',
            flagKeys: FLAG_KEYS.consistency,
            extra: { ...text, ...shared },
            bundle: fillTemplate(
                templateHybridConsistency(profile, periodType),
                {
                    ...text,
                    ...shared,
                    ...cons.config,
                }
            ),
        })
    }

    if (compl && form) {
        const formText = COMPLETENESS_TEXT[form]
        const reported: PlaceholderConfig =
            form === 'any'
                ? { '§DE_REPORTED_V3§': outlier.config['§DE_REPORTED_V3§'] }
                : {}
        jobs.push({
            located: compl,
            storeKey: 'completeness',
            flagKeys: [],
            extra: { ...text, ...formText, ...reported },
            bundle: fillTemplate(templateHybridCompleteness(form), {
                ...text,
                ...compl.config,
                ...formText,
                ...reported,
            }),
        })
    }
    return jobs
}

/**
 * Update one configured data element to the current layout. Creates the
 * flag objects first and saves their UIDs, then rewrites the indicators.
 */
export const updateExpressions = async (
    api: D2Api,
    deId: string,
    baseConfig: BaseConfig
): Promise<void> => {
    const context = await loadContext(api, deId)
    const jobs = await planJobs(api, context)

    // 1. Create the flag objects and record their UIDs, so a failure
    // later on leaves no unrecorded objects.
    const flags: MetadataBundle = { dataElements: [], predictors: [] }
    for (const job of jobs) {
        const ids = job.flagKeys.map((key) => job.located.config[key] as string)
        const objects = objectsWithIds(job.bundle, ids)
        flags.dataElements?.push(...(objects.dataElements || []))
        flags.predictors?.push(...(objects.predictors || []))
    }
    await saveStores(api, jobs)
    await createFlagObjects(api, flags, baseConfig)

    // 2. Rewrite the indicators and the threshold predictor.
    for (const job of jobs) {
        const indicators = job.bundle.indicators || []
        // oxlint-disable-next-line no-await-in-loop -- one check at a time, so a failure leaves the others' stored state consistent
        await rewriteIndicators(api, indicators)
        if (job.storeKey === 'outliers') {
            // oxlint-disable-next-line no-await-in-loop -- see above
            await rewriteThresholdPredictor(
                api,
                job.located.config,
                context.profile
            )
        }
        const { config } = job.located
        for (const [key, value] of Object.entries(job.extra)) {
            if (!config[key]) {
                config[key] = value
            }
        }
        if (job.storeKey === 'completeness') {
            // The completeness text placeholders follow the form just used.
            Object.assign(config, job.extra)
        }
        config['§EXPR_VERSION§'] = EXPR_VERSION
        if (indicators[0]) {
            // oxlint-disable-next-line no-await-in-loop -- see above
            recordEdit(config, await stampFrom(api, indicators[0].id))
        }
    }

    await saveStores(api, jobs)
}
