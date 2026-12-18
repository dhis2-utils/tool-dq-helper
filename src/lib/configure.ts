// Builds the metadata bundles for a new configuration (the "Preview"
// step): substitutes §PLACEHOLDER§ tokens in the templates, applies
// sharing, and checks for name/shortName conflicts with existing
// metadata.
import i18n from '@dhis2/d2-i18n'
import type { D2Api } from './api'
import type {
    CompletenessForm,
    OutlierVariant,
    PeriodProfile,
} from './templates'
import {
    COMPLETENESS_TEXT,
    EXPR_VERSION,
    periodProfile,
    templateHybridCompleteness,
    templateHybridConsistency,
    templateHybridOutlier,
    thresholdGenerator,
} from './templates'
import type {
    CheckImport,
    MetadataBundle,
    NamedRef,
    PlaceholderConfig,
    PendingImport,
} from './types'

type WarningHandler = (message: string) => void

export const generateUids = async (
    api: D2Api,
    count: number
): Promise<string[]> => {
    const data = await api.get<{ codes: string[] }>('system/id', {
        limit: count,
    })
    return data.codes
}

// Cached lookups — avoid repeated API calls and duplicate warnings.
// Module-level caches are safe: these ids never change within a session.
let cachedDefaultCocId: string | null = null
let cachedPercentIndicatorTypeId: string | null = null
let cachedNumberIndicatorTypeId: string | null = null

const defaultCocId = async (
    api: D2Api,
    onWarning: WarningHandler
): Promise<string> => {
    if (cachedDefaultCocId) {
        return cachedDefaultCocId
    }
    const data = await api.get<{ categoryOptionCombos: { id: string }[] }>(
        'categoryOptionCombos',
        { filter: 'name:eq:default', fields: 'id' }
    )
    const cocs = data.categoryOptionCombos
    if (cocs.length > 1) {
        onWarning(
            'Duplicate default categoryOptionCombos found. Using ' + cocs[0].id
        )
    }
    cachedDefaultCocId = cocs[0].id
    return cachedDefaultCocId
}

const percentIndicatorTypeId = async (
    api: D2Api,
    onWarning: WarningHandler
): Promise<string> => {
    if (cachedPercentIndicatorTypeId) {
        return cachedPercentIndicatorTypeId
    }
    const data = await api.get<{ indicatorTypes: { id: string }[] }>(
        'indicatorTypes',
        {
            fields: 'id',
            filter: ['factor:eq:100', 'number:eq:false'],
        }
    )
    const indicatorTypes = data.indicatorTypes
    if (indicatorTypes.length === 0) {
        throw new Error(
            i18n.t(
                'No indicator type with factor 100 found. The percentage indicators need one (for example "Per cent"). Create it in the Maintenance app or, in DHIS2 v43, the Metadata Management app, and try again.'
            )
        )
    }
    if (indicatorTypes.length > 1) {
        onWarning(
            'Duplicate percentage indicator types found. Using the first match.'
        )
    }
    cachedPercentIndicatorTypeId = indicatorTypes[0].id
    return cachedPercentIndicatorTypeId
}

/**
 * Indicator type with factor 1, for the outlier-values indicator, which
 * reports the reported value itself rather than a percentage.
 */
const numberIndicatorTypeId = async (
    api: D2Api,
    onWarning: WarningHandler
): Promise<string> => {
    if (cachedNumberIndicatorTypeId) {
        return cachedNumberIndicatorTypeId
    }
    const data = await api.get<{
        indicatorTypes: { id: string; number: boolean }[]
    }>('indicatorTypes', {
        fields: 'id,number',
        filter: 'factor:eq:1',
    })
    const indicatorTypes = data.indicatorTypes
    if (indicatorTypes.length === 0) {
        throw new Error(
            i18n.t(
                'No indicator type with factor 1 found. The outlier values indicator needs one (for example "Number"). Create it in the Maintenance app or, in DHIS2 v43, the Metadata Management app, and try again.'
            )
        )
    }
    if (indicatorTypes.length > 1) {
        onWarning(
            'Duplicate number indicator types found. Using the first match.'
        )
    }
    // A plain number type is the intended match; fall back to any
    // factor-1 type if the instance labels it differently.
    const numberType =
        indicatorTypes.find((indicatorType) => indicatorType.number) ||
        indicatorTypes[0]
    cachedNumberIndicatorTypeId = numberType.id
    return cachedNumberIndicatorTypeId
}

/** Restrict visibility to the app's admin user group. */
export const shareMetadata = (
    metadata: MetadataBundle,
    groupId: string
): void => {
    for (const objects of Object.values(metadata)) {
        for (const object of objects) {
            object.sharing = {
                public: 'r-------',
                userGroups: {
                    [groupId]: {
                        access: 'rw------',
                        id: groupId,
                    },
                },
            }
        }
    }
}

/**
 * Fill a template: every falsy placeholder gets a generated UID, then all
 * placeholders are substituted through the stringified template.
 */
interface TemplateSpec {
    template: MetadataBundle
    config: PlaceholderConfig
    uidCount: number
    userGroupId: string
}

const buildFromTemplate = async (
    api: D2Api,
    spec: TemplateSpec
): Promise<CheckImport> => {
    const { template, config, uidCount, userGroupId } = spec
    const uids = await generateUids(api, uidCount)
    let templateText = JSON.stringify(template)

    for (const placeholder of Object.keys(config)) {
        if (!config[placeholder]) {
            config[placeholder] = uids.pop() as string
        }
        templateText = templateText
            .split(placeholder)
            .join(config[placeholder] as string)
    }

    const metadata = JSON.parse(templateText) as MetadataBundle
    shareMetadata(metadata, userGroupId)
    return { metadata, config }
}

const truncated = (value: string, maxLength: number): string =>
    value.length > maxLength ? value.slice(0, maxLength) : value

// Quirk preserved from the original tool: outlier shortNames over 34
// chars are cut to 35 (not 34). Changing this would alter generated
// shortNames vs metadata created by earlier versions, breaking the
// pre-import conflict check for re-created configurations.
const truncatedOutlierShortName = (value: string): string =>
    value.length > 34 ? value.slice(0, 35) : value

export type OutlierMethod = 'modZ' | 'sd'

interface ConfigureInputs {
    dataElement: NamedRef // may be a data element or a data element operand
    // 'total' for the total of a disaggregated data element (stores the
    // "reported" flag)
    variant: OutlierVariant
    dataSet: NamedRef
    // the data set's period type, and the windows that go with it
    periodType: string
    profile: PeriodProfile
    ouLevelId: string
    outlierMethod: OutlierMethod
    threshold: string // the method's k value
    userGroupId: string
}

interface SystemIds {
    inTypeId: string
    // factor 1, for the outlier-values indicator
    inTypeNumberId: string
    cocDefaultId: string
}

/**
 * The period type and the period wording, stored with the configuration
 * so that it records which windows it uses. 1.0.x configurations have
 * none of these keys and are monthly.
 */
const periodText = (inputs: ConfigureInputs): PlaceholderConfig => ({
    '§PERIOD_TYPE§': inputs.periodType,
    '§EXPR_VERSION§': EXPR_VERSION,
    ...inputs.profile.text,
})

const configureOutlierMetadata = (
    api: D2Api,
    inputs: ConfigureInputs,
    ids: SystemIds
): Promise<CheckImport> => {
    const { inTypeId, inTypeNumberId, cocDefaultId } = ids
    const generator = thresholdGenerator(
        inputs.outlierMethod,
        inputs.threshold,
        inputs.profile
    )
    const methodValueKey =
        inputs.outlierMethod === 'modZ' ? '§VAL_MODZ§' : '§VAL_STDDEV§'
    const config: PlaceholderConfig = {
        // Substitution is sequential over the template text: the generator
        // expression is inserted first and still contains §DE_SOURCE§
        // tokens, which the later entries then resolve.
        '§GEN_THRESHOLD§': generator.expression,
        '§THRESHOLD_DESC§': generator.description,
        '§MISSING_STRATEGY§': generator.strategy,
        '§NAME§': inputs.dataElement.name,
        '§SHORTNAME§': truncatedOutlierShortName(inputs.dataElement.shortName),
        '§DE_SOURCE§': inputs.dataElement.id,
        '§COC_DEFAULT§': cocDefaultId,
        '§IN_TYPE§': inTypeId,
        '§IN_TYPE_NUM§': inTypeNumberId,
        '§OU_LEVEL§': inputs.ouLevelId,
        [methodValueKey]: inputs.threshold,
        ...periodText(inputs),
        '§DE_THRESHOLD_V2§': false,
        '§PD_THRESHOLD_V2§': false,
        '§IN_OUTLIER_PROP_V2§': false,
        '§IN_NOUTLIER_PROP_V2§': false,
        '§IN_OUTLIER_VAL_V2§': false,
        '§DE_OUTLIERS_V3§': false,
        '§PD_OUTLIERS_V3§': false,
        ...(inputs.variant === 'total'
            ? { '§DE_REPORTED_V3§': false, '§PD_REPORTED_V3§': false }
            : {}),
    }
    return buildFromTemplate(api, {
        template: templateHybridOutlier(
            inputs.profile,
            inputs.periodType,
            inputs.variant
        ),
        config,
        uidCount: 9,
        userGroupId: inputs.userGroupId,
    })
}

const configureConsistencyMetadata = (
    api: D2Api,
    inputs: ConfigureInputs,
    ids: SystemIds
): Promise<CheckImport> => {
    const config: PlaceholderConfig = {
        '§NAME§': inputs.dataElement.name,
        '§SHORTNAME§': truncated(inputs.dataElement.shortName, 28),
        '§DE_SOURCE§': inputs.dataElement.id,
        '§IN_TYPE§': ids.inTypeId,
        '§COC_DEFAULT§': ids.cocDefaultId,
        '§OU_LEVEL§': inputs.ouLevelId,
        ...periodText(inputs),
        '§IN_CONS_PROP_V2§': false,
        '§DE_CONS_ALL_V3§': false,
        '§PD_CONS_ALL_V3§': false,
        '§DE_CONS_ANY_V3§': false,
        '§PD_CONS_ANY_V3§': false,
    }
    return buildFromTemplate(api, {
        template: templateHybridConsistency(inputs.profile, inputs.periodType),
        config,
        uidCount: 5,
        userGroupId: inputs.userGroupId,
    })
}

const configureCompletenessMetadata = (
    api: D2Api,
    inputs: ConfigureInputs & {
        form: CompletenessForm
        // the outlier check's "reported" flag, for the 'any' form
        reportedId?: string
    },
    inTypeId: string
): Promise<CheckImport> => {
    const config: PlaceholderConfig = {
        // Set first: an empty value would get a new UID
        ...(inputs.form === 'any'
            ? { '§DE_REPORTED_V3§': inputs.reportedId as string }
            : {}),
        '§NAME§': inputs.dataElement.name,
        '§SHORTNAME§': truncated(inputs.dataElement.shortName, 30),
        '§NAME_DS§': inputs.dataSet.name,
        '§DE_SOURCE§': inputs.dataElement.id,
        '§DS_SOURCE§': inputs.dataSet.id,
        '§IN_TYPE§': inTypeId,
        ...periodText(inputs),
        ...COMPLETENESS_TEXT[inputs.form],
        '§IN_COMPL_V2§': false,
    }
    return buildFromTemplate(api, {
        template: templateHybridCompleteness(inputs.form),
        config,
        uidCount: 1,
        userGroupId: inputs.userGroupId,
    })
}

/**
 * Query one endpoint for existing objects whose <field> matches any of
 * the given values. DHIS2 `in:[…]` filters split on commas, so values
 * containing a comma are checked with individual `eq:` queries instead.
 */
const findExistingValues = async (
    api: D2Api,
    query: { endpoint: string; field: 'name' | 'shortName'; values: string[] }
): Promise<string[]> => {
    const { endpoint, field, values } = query
    const plain = values.filter((value) => !value.includes(','))
    const withComma = values.filter((value) => value.includes(','))

    const filters: string[] = []
    if (plain.length > 0) {
        filters.push(`${field}:in:[${plain.join(',')}]`)
    }
    for (const value of withComma) {
        filters.push(`${field}:eq:${value}`)
    }

    const results = await Promise.all(
        filters.map((filter) =>
            api.get<Record<string, Record<string, string>[]>>(endpoint, {
                filter,
                fields: field,
                paging: false,
            })
        )
    )
    return results.flatMap((result) =>
        (result[endpoint] || []).map((object) => object[field])
    )
}

/**
 * Check whether any generated name/shortName already exists on the
 * server. Returns a set of "name:<value>" / "shortName:<value>" strings.
 */
const checkMetadataConflicts = async (
    api: D2Api,
    metadata: MetadataBundle
): Promise<Set<string>> => {
    const checks = ['dataElements', 'predictors', 'indicators'] as const
    const fields = ['name', 'shortName'] as const

    // One lookup per endpoint and field. A failed lookup only means that
    // conflicts there are not shown; the import itself still validates.
    const lookups = checks.flatMap((endpoint) =>
        fields.map(async (field) => {
            const values = (metadata[endpoint] || [])
                .map((item) => item[field])
                .filter(Boolean) as string[]
            if (values.length === 0) {
                return []
            }
            try {
                const existing = await findExistingValues(api, {
                    endpoint,
                    field,
                    values,
                })
                return existing.map((value) => `${field}:${value}`)
            } catch (error) {
                console.warn(
                    `Conflict check for ${endpoint} ${field}s failed:`,
                    error
                )
                return []
            }
        })
    )
    return new Set((await Promise.all(lookups)).flat())
}

export type CompletenessApproach = 'standard' | 'proxy' | 'anyValue'

export interface PreviewRequest {
    // data element id, or operand id (deId.cocId) for a specific disaggregation
    deSourceId: string
    dataSetId: string
    ouLevelId: string
    outlierMethod: OutlierMethod
    threshold: string // the outlier method's k value
    completenessApproach: CompletenessApproach
    // operand id to use when completenessApproach === 'proxy'
    proxyOperandId?: string
    userGroupId: string
}

const fetchNamedRef = async (api: D2Api, id: string): Promise<NamedRef> => {
    // Operand ids are "deId.cocId" (23 chars); operands can't be fetched
    // by path, only via filter.
    if (id.length === 23) {
        const result = await api.get<{ dataElementOperands: NamedRef[] }>(
            'dataElementOperands',
            { filter: `id:eq:${id}`, fields: 'name,shortName,id' }
        )
        return result.dataElementOperands[0]
    }
    return api.get<NamedRef>(`dataElements/${id}`, {
        fields: 'name,shortName,id',
    })
}

/**
 * The proxy disaggregation as an operand. DHIS2 lists no operand for a
 * category option combination that is linked to the category combination
 * but is not a valid combination of its categories (left behind when the
 * categories changed). Refuse it with a reason instead of failing later.
 */
const fetchProxyOperand = async (
    api: D2Api,
    operandId: string
): Promise<NamedRef> => {
    const result = await api.get<{ dataElementOperands: NamedRef[] }>(
        'dataElementOperands',
        { filter: `id:eq:${operandId}`, fields: 'name,shortName,id' }
    )
    const [operand] = result.dataElementOperands as (NamedRef | undefined)[]
    if (operand) {
        return operand
    }
    const cocId = operandId.split('.')[1]
    const coc = await api.get<Partial<NamedRef>>(
        `categoryOptionCombos/${cocId}`,
        { fields: 'name' }
    )
    throw new Error(
        i18n.t(
            'The disaggregation {{- name}} ({{id}}) is not a valid combination of the categories of this data element. Choose another disaggregation, or repair the category combination first (data integrity checks in the Data Administration app).',
            { name: coc?.name || '', id: cocId }
        )
    )
}

/**
 * Build all three metadata bundles for the selected configuration and
 * check for conflicts. This is the "Preview" action.
 */
export const buildPendingImport = async (
    api: D2Api,
    request: PreviewRequest,
    onWarning: WarningHandler
): Promise<PendingImport> => {
    const dataElement = await fetchNamedRef(api, request.deSourceId)
    const dataSet = await api.get<
        NamedRef & { periodType: string; categoryCombo?: { name: string } }
    >(`dataSets/${request.dataSetId}`, {
        fields: 'name,shortName,id,periodType,categoryCombo[name]',
    })
    const profile = periodProfile(dataSet.periodType)
    if (!profile) {
        throw new Error(
            i18n.t(
                'The data set has the period type {{periodType}}. The tool supports only monthly and quarterly data sets.',
                { periodType: dataSet.periodType }
            )
        )
    }

    // Data sets with an attribute combination store values, thresholds
    // and flags per attribute option. Expected reports exist only where
    // the options are assigned to the org unit.
    const attributeCombo = dataSet.categoryCombo?.name
    if (attributeCombo && attributeCombo !== 'default') {
        onWarning(
            i18n.t(
                'The data set has the attribute combination {{- combo}}. Thresholds and flags are calculated for each attribute option. Completeness can be above 100 % where data are entered for an option that is not assigned to the org unit.',
                { combo: attributeCombo }
            )
        )
    }

    // Analytics shows a data element with aggregation levels from the
    // values stored at each level only; the predictors add up all values
    // below the configured level. The indicators then mix the two.
    const [sourceDeId] = request.deSourceId.split('.')
    const { aggregationLevels } = await api.get<{
        aggregationLevels?: number[]
    }>(`dataElements/${sourceDeId}`, { fields: 'aggregationLevels' })
    if (aggregationLevels?.length) {
        onWarning(
            i18n.t(
                'The data element has aggregation levels ({{levels}}). The tool does not support them: the predictors add up the values of all org units below the chosen level, but analytics shows the data element from the values stored at each level. The indicators can then be wrong, or blank above the chosen level.',
                { levels: aggregationLevels.join(', '), nsSeparator: '-:-' }
            )
        )
    }

    const inTypeId = await percentIndicatorTypeId(api, onWarning)
    const inTypeNumberId = await numberIndicatorTypeId(api, onWarning)
    const cocId = await defaultCocId(api, onWarning)

    // The total of a disaggregated data element: "any disaggregation" or
    // "one disaggregation as proxy".
    const variant: OutlierVariant =
        request.completenessApproach === 'standard' ? 'plain' : 'total'
    const inputs: ConfigureInputs = {
        variant,
        dataElement,
        dataSet,
        periodType: dataSet.periodType,
        profile,
        ouLevelId: request.ouLevelId,
        outlierMethod: request.outlierMethod,
        threshold: request.threshold,
        userGroupId: request.userGroupId,
    }

    const ids: SystemIds = { inTypeId, inTypeNumberId, cocDefaultId: cocId }
    const outlier = await configureOutlierMetadata(api, inputs, ids)
    const consistency = await configureConsistencyMetadata(api, inputs, ids)

    // At most one value per facility and period (no disaggregation, one
    // disaggregation, or a proxy): count values. "Any disaggregation" sums
    // the outlier check's "reported" flag (see CompletenessForm).
    const form: CompletenessForm =
        request.completenessApproach === 'anyValue' ? 'any' : 'count'
    let completeness
    if (request.completenessApproach === 'proxy') {
        // Use one specific disaggregation (operand) as proxy for the whole DE
        const proxyOperand = await fetchProxyOperand(
            api,
            request.proxyOperandId as string
        )
        completeness = await configureCompletenessMetadata(
            api,
            { ...inputs, dataElement: proxyOperand, form },
            inTypeId
        )
    } else {
        completeness = await configureCompletenessMetadata(
            api,
            {
                ...inputs,
                form,
                reportedId: outlier.config['§DE_REPORTED_V3§'] as string,
            },
            inTypeId
        )
    }

    const allMetadata = {
        dataElements: [
            ...(outlier.metadata.dataElements || []),
            ...(consistency.metadata.dataElements || []),
            ...(completeness.metadata.dataElements || []),
        ],
        predictors: [
            ...(outlier.metadata.predictors || []),
            ...(consistency.metadata.predictors || []),
            ...(completeness.metadata.predictors || []),
        ],
        indicators: [
            ...(outlier.metadata.indicators || []),
            ...(consistency.metadata.indicators || []),
            ...(completeness.metadata.indicators || []),
        ],
    }
    const conflicts = await checkMetadataConflicts(api, allMetadata)

    return { outlier, consistency, completeness, conflicts }
}
