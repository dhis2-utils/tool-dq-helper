// Removal of a configuration: dataStore + group membership cleanup, and
// optional deletion of the generated metadata guarded by four safety
// gates (ownership, edit-time, template match, dry-run references).
import type { D2Api } from './api'
import { errorMessage } from './api'
import { editTimes } from './edits'
import { addToGroup, removeFromGroup } from './importer'
import {
    CHECK_TYPES,
    labelMapsByCheck,
    checkTypeLabel,
    collectTemplateEntries,
    kindFromPlaceholder,
    labelForPlaceholder,
    templateToRegex,
} from './labels'
import { updateObjects } from './threshold'
import type {
    BaseConfig,
    CheckType,
    MetadataKind,
    MetadataObject,
    PlaceholderConfig,
    StoreEntry,
} from './types'

interface Candidate {
    id: string
    placeholderKey: string
    kind: MetadataKind
}

interface GateFailure extends Candidate {
    reason: string
}

interface CheckEvaluation {
    ok: boolean
    failures: GateFailure[]
    candidates: Candidate[]
    deleted?: boolean
    deleteError?: string
    // Data elements DHIS2 would not delete, renamed (new names)
    renamed?: string[]
}

const ENDPOINT_BY_KIND: Record<MetadataKind, string> = {
    dataElement: 'dataElements',
    predictor: 'predictors',
    indicator: 'indicators',
}

const entryConfig = (
    entry: StoreEntry | undefined,
    key: string
): PlaceholderConfig | null => (entry ? entry[key] || null : null)

/**
 * Build candidate metadata lists per check type from the stored config.
 * Only values that look like real UIDs (11 chars) are included.
 */
interface CandidateSource {
    outlierEntry: StoreEntry | undefined
    consistencyEntry: StoreEntry | undefined
    completenessEntry: StoreEntry | undefined
    deId: string
}

const buildCandidateSets = (
    source: CandidateSource
): Partial<Record<CheckType, Candidate[]>> => {
    const { outlierEntry, consistencyEntry, completenessEntry, deId } = source
    const sets: Partial<Record<CheckType, Candidate[]>> = {}
    const configs: Record<CheckType, PlaceholderConfig | null> = {
        outliers: entryConfig(outlierEntry, deId),
        consistency: entryConfig(consistencyEntry, deId),
        // The completeness entry may be keyed by an operand id
        completeness: completenessEntry
            ? completenessEntry[Object.keys(completenessEntry)[0]]
            : null,
    }

    for (const checkType of CHECK_TYPES) {
        const config = configs[checkType]
        if (!config) {
            continue
        }
        const labelMap = labelMapsByCheck()[checkType]
        const candidates: Candidate[] = []
        for (const placeholderKey of Object.keys(labelMap)) {
            const value = config[placeholderKey]
            if (typeof value === 'string' && value.length === 11) {
                const kind = kindFromPlaceholder(placeholderKey)
                if (kind) {
                    candidates.push({ id: value, placeholderKey, kind })
                }
            }
        }
        if (candidates.length > 0) {
            sets[checkType] = candidates
        }
    }
    return sets
}

/**
 * Fetch the member IDs of each app-managed group, bucketed by kind.
 */
const fetchOwnedIds = async (
    api: D2Api,
    config: BaseConfig
): Promise<Record<MetadataKind, Set<string>>> => {
    const owned: Record<MetadataKind, Set<string>> = {
        dataElement: new Set(),
        predictor: new Set(),
        indicator: new Set(),
    }

    try {
        const deGroup = await api.get<{ dataElements?: { id: string }[] }>(
            `dataElementGroups/${config.dataElementGroup}`,
            { fields: 'dataElements[id]', paging: false }
        )
        for (const member of deGroup.dataElements || []) {
            owned.dataElement.add(member.id)
        }
    } catch (error) {
        console.warn('fetchOwnedIds: failed to fetch dataElementGroup', error)
    }

    try {
        const inGroup = await api.get<{ indicators?: { id: string }[] }>(
            `indicatorGroups/${config.indicatorGroup}`,
            { fields: 'indicators[id]', paging: false }
        )
        for (const member of inGroup.indicators || []) {
            owned.indicator.add(member.id)
        }
    } catch (error) {
        console.warn('fetchOwnedIds: failed to fetch indicatorGroup', error)
    }

    const predictorGroupIds = [
        config.predictorGroup,
        config.predictorGroupThreshold,
        config.predictorGroupAnalysis,
        config.predictorGroupConsistency,
        config.predictorGroupFlags,
    ].filter(Boolean) as string[]
    const uniquePredictorGroupIds = [...new Set(predictorGroupIds)]
    const pdGroups = await Promise.all(
        uniquePredictorGroupIds.map((groupId) =>
            api
                .get<{ predictors?: { id: string }[] }>(
                    `predictorGroups/${groupId}`,
                    { fields: 'predictors[id]', paging: false }
                )
                .catch((error: unknown) => {
                    console.warn(
                        'fetchOwnedIds: failed to fetch predictorGroup ' +
                            groupId,
                        error
                    )
                    return { predictors: [] }
                })
        )
    )
    for (const pdGroup of pdGroups) {
        for (const member of pdGroup.predictors || []) {
            owned.predictor.add(member.id)
        }
    }

    return owned
}

/**
 * Evaluate one check type's candidates against the safety gates.
 */
interface EvaluationSpec {
    candidates: Candidate[]
    ownedIds: Record<MetadataKind, Set<string>>
    templateMap: ReturnType<typeof collectTemplateEntries>
    // When the app itself modified this check's metadata (threshold edits,
    // expression updates) — such modifications must not trip the edit-time
    // gate
    editTimes: string[]
}

type FetchedByKind = Partial<
    Record<MetadataKind, Record<string, MetadataObject>>
>

/** Gate 1: Ownership - each candidate must be in the app-managed group. */
const ownershipFailures = (
    candidates: Candidate[],
    ownedIds: Record<MetadataKind, Set<string>>
): GateFailure[] =>
    candidates
        .filter((candidate) => !ownedIds[candidate.kind]?.has(candidate.id))
        .map((candidate) => ({ ...candidate, reason: 'not owned by app' }))

/**
 * Batch-fetch the candidates for gates 2 and 3. Predictor descriptions
 * live in generator.description, not top-level. Candidates deleted
 * out-of-band fail the gate.
 */
const fetchCandidates = async (
    api: D2Api,
    candidates: Candidate[]
): Promise<{ fetchedByKind: FetchedByKind; failures: GateFailure[] }> => {
    const fieldsByKind: Record<MetadataKind, string> = {
        dataElement: 'id,name,description,created,lastUpdated',
        predictor: 'id,name,generator[description],created,lastUpdated',
        indicator: 'id,name,description,created,lastUpdated',
    }
    const kindsPresent = [...new Set(candidates.map((c) => c.kind))]
    const idsOfKind = (kind: MetadataKind): string[] =>
        candidates
            .filter((candidate) => candidate.kind === kind)
            .map((candidate) => candidate.id)
    const results = await Promise.all(
        kindsPresent.map((kind) =>
            api.get<Record<string, MetadataObject[]>>(ENDPOINT_BY_KIND[kind], {
                filter: `id:in:[${idsOfKind(kind).join(',')}]`,
                fields: fieldsByKind[kind],
                paging: false,
            })
        )
    )
    const fetchedByKind: FetchedByKind = {}
    for (const [index, kind] of kindsPresent.entries()) {
        const itemMap: Record<string, MetadataObject> = {}
        for (const item of results[index][ENDPOINT_BY_KIND[kind]] || []) {
            itemMap[item.id] = item
        }
        fetchedByKind[kind] = itemMap
    }
    const failures = candidates
        .filter((candidate) => !fetchedByKind[candidate.kind]?.[candidate.id])
        .map((candidate) => ({ ...candidate, reason: 'no longer exists' }))
    return { fetchedByKind, failures }
}

/**
 * Gate 2: Edit-time - lastUpdated within 5 s of created (never modified
 * after the import created it), or close to one of the app's own edits.
 */
const editTimeFailures = (
    candidates: Candidate[],
    fetchedByKind: FetchedByKind,
    appEditTimes: string[]
): GateFailure[] => {
    const appEdits = appEditTimes.map((time) => new Date(time).getTime())
    return candidates
        .filter((candidate) => {
            const item = (fetchedByKind[candidate.kind] || {})[candidate.id]
            const created = new Date(item.created as string).getTime()
            const lastUpdated = new Date(item.lastUpdated as string).getTime()
            const untouchedSinceImport = lastUpdated - created < 5000
            // Threshold edits made by this app update the metadata too; the
            // dataStore records when, so accept a lastUpdated near that time.
            // Renames outside the app are still caught by the template gate.
            const editedByApp = appEdits.some(
                (time) => Math.abs(lastUpdated - time) < 60_000
            )
            return !untouchedSinceImport && !editedByApp
        })
        .map((candidate) => ({
            ...candidate,
            reason: 'modified after creation',
        }))
}

/** Why one candidate fails the template gate, or null if it passes. */
const templateMismatch = (
    candidate: Candidate,
    item: MetadataObject,
    template: ReturnType<typeof collectTemplateEntries>[string] | undefined
): string | null => {
    if (!template || !template.name) {
        return 'no template found for placeholder'
    }
    if (!templateToRegex(template.name).test(item.name || '')) {
        return 'name no longer matches template'
    }
    if (!template.description) {
        return null
    }
    const currentDescription =
        candidate.kind === 'predictor'
            ? item.generator?.description || ''
            : item.description || ''
    return templateToRegex(template.description).test(currentDescription)
        ? null
        : 'description no longer matches template'
}

/**
 * Gate 3: Template match - name and description must still match the
 * template the object was generated from.
 */
const templateFailures = (
    candidates: Candidate[],
    fetchedByKind: FetchedByKind,
    templateMap: ReturnType<typeof collectTemplateEntries>
): GateFailure[] =>
    candidates.flatMap((candidate) => {
        const reason = templateMismatch(
            candidate,
            (fetchedByKind[candidate.kind] || {})[candidate.id],
            templateMap[candidate.placeholderKey]
        )
        return reason ? [{ ...candidate, reason }] : []
    })

const evaluateCheckForDeletion = async (
    api: D2Api,
    spec: EvaluationSpec
): Promise<CheckEvaluation> => {
    const { candidates, ownedIds, templateMap, editTimes: appEdits } = spec
    const failed = (failures: GateFailure[]): CheckEvaluation => ({
        ok: false,
        failures,
        candidates,
    })

    const notOwned = ownershipFailures(candidates, ownedIds)
    if (notOwned.length > 0) {
        return failed(notOwned)
    }
    const { fetchedByKind, failures: missing } = await fetchCandidates(
        api,
        candidates
    )
    if (missing.length > 0) {
        return failed(missing)
    }
    const edited = editTimeFailures(candidates, fetchedByKind, appEdits)
    if (edited.length > 0) {
        return failed(edited)
    }
    const mismatched = templateFailures(candidates, fetchedByKind, templateMap)
    if (mismatched.length > 0) {
        return failed(mismatched)
    }

    // NOTE: earlier versions had a fourth gate — a DELETE import with
    // dryRun=true to detect external references. DHIS2 (verified on
    // 2.41.9) IGNORES dryRun for importStrategy=DELETE and actually
    // deletes the objects, so that "gate" was destructive and has been
    // removed. External references are instead caught by the real delete
    // (atomicMode=ALL per object type, in dependency order): a referenced
    // object makes its delete request fail atomically, which is reported
    // to the user as "delete failed".

    return { ok: true, failures: [], candidates }
}

/** Name prefix for data elements that removal could not delete. */
export const REMOVED_PREFIX = 'DQ - (removed) '
const NAME_MAX = 230
const SHORT_NAME_MAX = 50

/**
 * The new name and short name of a data element that removal could not
 * delete. The UID keeps both unique, also when the same data element is
 * configured and removed again; the old text is cut to fit the limits.
 */
export const removedNames = (object: {
    id: string
    name: string
    shortName?: string
}): { name: string; shortName: string } => {
    const rest = object.name.startsWith('DQ - ')
        ? object.name.slice('DQ - '.length)
        : object.name
    const suffix = ` [${object.id}]`
    const name =
        REMOVED_PREFIX +
        rest.slice(0, NAME_MAX - REMOVED_PREFIX.length - suffix.length) +
        suffix
    const shortName = `removed ${object.id} ${object.shortName || ''}`
        .trim()
        .slice(0, SHORT_NAME_MAX)
    return { name, shortName }
}

interface ImportErrorDetails {
    details?: {
        response?: {
            typeReports?: {
                objectReports?: { errorReports?: { message?: string }[] }[]
            }[]
        }
    }
}

/** The error report messages of a refused metadata import. */
const refusalMessages = (error: unknown): string[] => {
    const typeReports =
        (error as ImportErrorDetails)?.details?.response?.typeReports || []
    const messages = typeReports
        .flatMap((typeReport) => typeReport.objectReports || [])
        .flatMap((objectReport) => objectReport.errorReports || [])
        .map((report) => report.message || '')
        .filter(Boolean)
    return messages.length > 0 ? messages : [errorMessage(error)]
}

/**
 * True when DHIS2 refused a delete because of stored values. DHIS2 uses
 * E4030 for every refused delete and names the blocking object in the
 * message: "... associated with another object: DataValueChangelog"
 * for stored values, "...: Indicator (name)" for an indicator that
 * uses the data element.
 */
export const refusedForStoredValues = (error: unknown): boolean =>
    refusalMessages(error).some((message) =>
        message.includes('associated with another object: DataValue')
    )

interface DeleteOrRenameResult {
    // New names of the data elements that were renamed
    renamed: string[]
    // One message for each data element that was neither deleted nor renamed
    failed: string[]
}

/**
 * Delete data elements one by one. DHIS2 refuses to delete a data element
 * that has stored values or a change log of them, which is the case for
 * every flag after the predictors have run. Such data elements are
 * renamed instead, so that the source data element can be configured
 * again; the caller has already removed them from the app's groups. A
 * data element that DHIS2 refuses to delete for another reason (for
 * example, an indicator uses it) is left as it is and reported.
 */
const deleteOrRenameDataElements = async (
    api: D2Api,
    ids: string[]
): Promise<DeleteOrRenameResult> => {
    const kept: string[] = []
    const failed: string[] = []
    for (const id of ids) {
        try {
            // oxlint-disable-next-line no-await-in-loop -- one data element at a time, so one refusal does not block the others
            await api.post(
                'metadata',
                { dataElements: [{ id }] },
                { importStrategy: 'DELETE', atomicMode: 'ALL' }
            )
        } catch (error) {
            if (refusedForStoredValues(error)) {
                kept.push(id)
            } else {
                failed.push(`${id}: ${refusalMessages(error).join('; ')}`)
            }
        }
    }
    if (kept.length === 0) {
        return { renamed: [], failed }
    }
    const renamed: string[] = []
    await updateObjects(api, {
        endpoint: 'dataElements',
        ids: kept,
        mutate: (object) => {
            const names = removedNames(object)
            object.name = names.name
            object.shortName = names.shortName
            renamed.push(names.name)
        },
    })
    return { renamed, failed }
}

const configIds = (config: PlaceholderConfig, keys: string[]): string[] =>
    keys
        .map((key) => config[key])
        .filter((value): value is string => Boolean(value))

/**
 * The outlier check's "reported" flag (data element and predictor), when
 * the completeness indicator reads it ("Total, any disaggregation").
 */
const sharedFlagIds = (
    request: DeleteRequest,
    entries: FoundEntries
): string[] => {
    const completeness = entries.completenessEntry
        ? Object.values(entries.completenessEntry)[0]
        : undefined
    const outlier = entries.outlierEntry?.[request.deId]
    if (!completeness?.['§DE_REPORTED_V3§'] || !outlier) {
        return []
    }
    return configIds(outlier, ['§DE_REPORTED_V3§', '§PD_REPORTED_V3§'])
}

/**
 * When the completeness indicator stays, the "reported" flag that it
 * reads stays too. Put the flag's predictor back in the predictor groups
 * that the group cleanup took it out of, so that the scheduled jobs keep
 * updating the flag.
 */
const restoreKeptFlagPredictor = async (
    api: D2Api,
    removal: {
        request: DeleteRequest
        entries: FoundEntries
        perCheckResults: CheckResults
    }
): Promise<void> => {
    const { request, entries, perCheckResults } = removal
    const completeness = perCheckResults.completeness
    const outlier = entries.outlierEntry?.[request.deId]
    if (
        sharedFlagIds(request, entries).length === 0 ||
        !outlier ||
        !perCheckResults.outliers?.ok ||
        !completeness ||
        completeness.deleted
    ) {
        return
    }
    const members = configIds(outlier, ['§PD_REPORTED_V3§']).map((id) => ({
        id,
    }))
    const groupIds = [
        request.baseConfig.predictorGroup,
        request.baseConfig.predictorGroupFlags,
    ].filter((groupId): groupId is string => Boolean(groupId))
    if (members.length === 0) {
        return
    }
    for (const groupId of groupIds) {
        // oxlint-disable-next-line no-await-in-loop -- two groups, one after the other
        await addToGroup(api, {
            groupKind: 'predictorGroups',
            groupId,
            members,
        })
    }
}

export interface DeleteOutcome {
    message: string
    hasWarnings: boolean
}

/**
 * Remove the configuration for a data element: group membership,
 * dataStore entries, and (optionally, gated) the generated metadata.
 */
export interface DeleteRequest {
    baseConfig: BaseConfig
    deId: string
    deName: string
    alsoDeleteMetadata: boolean
}

interface FoundEntries {
    outlierEntry?: StoreEntry
    consistencyEntry?: StoreEntry
    completenessEntry?: StoreEntry
}

type CheckResults = Partial<Record<CheckType, CheckEvaluation>>

/** Run the safety gates for every check that has metadata. */
const evaluateGates = async (
    api: D2Api,
    request: DeleteRequest,
    entries: FoundEntries
): Promise<CheckResults> => {
    const { baseConfig, deId } = request
    const { outlierEntry, consistencyEntry, completenessEntry } = entries
    const candidateSets = buildCandidateSets({
        outlierEntry,
        consistencyEntry,
        completenessEntry,
        deId,
    })
    const ownedIds = await fetchOwnedIds(api, baseConfig)
    const templateMap = collectTemplateEntries()
    const completenessKey = completenessEntry
        ? Object.keys(completenessEntry)[0]
        : deId
    const editTimesByCheck: Record<CheckType, string[]> = {
        outliers: editTimes(outlierEntry?.[deId]),
        consistency: editTimes(consistencyEntry?.[deId]),
        completeness: editTimes(completenessEntry?.[completenessKey]),
    }

    const evaluate = async (
        checkType: CheckType,
        candidates: Candidate[]
    ): Promise<CheckEvaluation> => {
        try {
            return await evaluateCheckForDeletion(api, {
                candidates,
                ownedIds,
                templateMap,
                editTimes: editTimesByCheck[checkType],
            })
        } catch (evalError) {
            return {
                ok: false,
                failures: [
                    {
                        id: 'N/A',
                        placeholderKey: 'N/A',
                        kind: 'dataElement',
                        reason: 'evaluation error: ' + errorMessage(evalError),
                    },
                ],
                candidates,
            }
        }
    }
    // The gates only read, so the checks are evaluated in parallel.
    const checkTypes = CHECK_TYPES.filter(
        (checkType) => candidateSets[checkType]
    )
    const results = await Promise.all(
        checkTypes.map((checkType) =>
            evaluate(checkType, candidateSets[checkType] as Candidate[])
        )
    )
    const perCheckResults: CheckResults = {}
    checkTypes.forEach((checkType, index) => {
        perCheckResults[checkType] = results[index]
    })
    return perCheckResults
}

/** Remove the generated objects from the app-managed groups. */
const removeGroupMemberships = async (
    api: D2Api,
    request: DeleteRequest,
    entries: FoundEntries
): Promise<void> => {
    const { baseConfig, deId } = request
    const { outlierEntry, consistencyEntry, completenessEntry } = entries
    const removeIfAny = async (
        groupKind: 'dataElementGroups' | 'indicatorGroups' | 'predictorGroups',
        groupId: string,
        memberIds: string[]
    ): Promise<void> => {
        if (memberIds.length > 0) {
            await removeFromGroup(api, { groupKind, groupId, memberIds })
        }
    }

    if (outlierEntry) {
        const config = outlierEntry[deId]
        const thresholdPdIds = configIds(config, [
            '§PD_THRESHOLD§',
            '§PD_THRESHOLD_V2§',
        ])
        // Before 1.0: the comparison predictors, in the analysis group
        const analysisPdIds = configIds(config, [
            '§PD_NOUTLIER_COUNT§',
            '§PD_NOUTLIER_VAL§',
            '§PD_OUTLIER_COUNT§',
            '§PD_OUTLIER_VAL§',
        ])
        // From 1.2: the flag predictors, in the flags group
        const flagPdIds = configIds(config, [
            '§PD_OUTLIERS_V3§',
            '§PD_REPORTED_V3§',
        ])
        const pdIds = [...analysisPdIds, ...thresholdPdIds, ...flagPdIds]

        await removeIfAny(
            'dataElementGroups',
            baseConfig.dataElementGroup,
            configIds(config, [
                '§DE_NOUTLIER_COUNT§',
                '§DE_NOUTLIER_VAL§',
                '§DE_OUTLIER_COUNT§',
                '§DE_OUTLIER_VAL§',
                '§DE_THRESHOLD§',
                '§DE_THRESHOLD_V2§',
                '§DE_OUTLIERS_V3§',
                '§DE_REPORTED_V3§',
            ])
        )
        await removeIfAny(
            'indicatorGroups',
            baseConfig.indicatorGroup,
            configIds(config, [
                '§IN_NOUTLIER_PROP§',
                '§IN_OUTLIER_PROP§',
                '§IN_NOUTLIER_PROP_V2§',
                '§IN_OUTLIER_PROP_V2§',
                '§IN_OUTLIER_VAL_V2§',
            ])
        )
        await removeIfAny('predictorGroups', baseConfig.predictorGroup, pdIds)
        await removeIfAny(
            'predictorGroups',
            baseConfig.predictorGroupThreshold,
            thresholdPdIds
        )
        await removeIfAny(
            'predictorGroups',
            baseConfig.predictorGroupAnalysis,
            analysisPdIds
        )
        await removeIfAny(
            'predictorGroups',
            baseConfig.predictorGroupFlags || '',
            flagPdIds
        )
    }

    if (consistencyEntry) {
        const config = consistencyEntry[deId]
        // Before 1.0: in the consistency group. From 1.2: in the flags group.
        const legacyPdIds = configIds(config, [
            '§PD_CONS_ALL§',
            '§PD_CONS_ANY§',
        ])
        const flagPdIds = configIds(config, [
            '§PD_CONS_ALL_V3§',
            '§PD_CONS_ANY_V3§',
        ])
        const pdIds = [...legacyPdIds, ...flagPdIds]

        await removeIfAny(
            'dataElementGroups',
            baseConfig.dataElementGroup,
            configIds(config, [
                '§DE_CONS_ALL§',
                '§DE_CONS_ANY§',
                '§DE_CONS_ALL_V3§',
                '§DE_CONS_ANY_V3§',
            ])
        )
        await removeIfAny(
            'indicatorGroups',
            baseConfig.indicatorGroup,
            configIds(config, ['§IN_CONS_PROP§', '§IN_CONS_PROP_V2§'])
        )
        await removeIfAny('predictorGroups', baseConfig.predictorGroup, pdIds)
        await removeIfAny(
            'predictorGroups',
            baseConfig.predictorGroupConsistency,
            legacyPdIds
        )
        await removeIfAny(
            'predictorGroups',
            baseConfig.predictorGroupFlags || '',
            flagPdIds
        )
    }

    if (completenessEntry) {
        const key = Object.keys(completenessEntry)[0]
        const config = completenessEntry[key]
        await removeIfAny(
            'indicatorGroups',
            baseConfig.indicatorGroup,
            configIds(config, ['§IN_COMPL§', '§IN_COMPL_ANY§', '§IN_COMPL_V2§'])
        )
    }
}

/**
 * Delete the metadata of every check where all gates passed, and record
 * the outcome on its result.
 */
const deleteCheckedMetadata = async (
    api: D2Api,
    perCheckResults: CheckResults,
    // Outlier-check objects that the completeness indicator reads (the
    // "reported" flag of "any disaggregation")
    sharedIds: string[]
): Promise<void> => {
    // Real delete per check where all gates passed. Delete in dependency
    // order: indicators first (leaf objects), then predictors (reference
    // DEs as output), then data elements — otherwise DHIS2 rejects DE
    // deletes because the referencing objects still exist.
    const deleteOrder: MetadataKind[] = [
        'indicator',
        'predictor',
        'dataElement',
    ]
    // Completeness first: its indicator can read the outlier check's
    // "reported" flag. If that indicator stays (gates failed or delete
    // failed), the flag stays too, so the indicator keeps working.
    const checkOrder: CheckType[] = ['completeness', 'consistency', 'outliers']
    for (const checkType of checkOrder) {
        const result = perCheckResults[checkType]
        if (!result || !result.ok) {
            continue
        }
        const completeness = perCheckResults.completeness
        const keepShared =
            checkType === 'outliers' &&
            completeness !== undefined &&
            !completeness.deleted
        const candidates = keepShared
            ? result.candidates.filter(
                  (candidate) => !sharedIds.includes(candidate.id)
              )
            : result.candidates
        let deleteFailed = false
        let deleteFailReason = ''
        for (const kind of deleteOrder) {
            if (deleteFailed) {
                break
            }
            const idsForKind = candidates
                .filter((candidate) => candidate.kind === kind)
                .map((candidate) => ({ id: candidate.id }))
            if (idsForKind.length === 0) {
                continue
            }
            try {
                // oxlint-disable-next-line no-await-in-loop -- deletes must run in deleteOrder and stop at the first failure
                await api.post(
                    'metadata',
                    { [kind + 's']: idsForKind },
                    { importStrategy: 'DELETE', atomicMode: 'ALL' }
                )
            } catch (deleteError) {
                if (kind === 'dataElement') {
                    try {
                        // oxlint-disable-next-line no-await-in-loop -- see above
                        const outcome = await deleteOrRenameDataElements(
                            api,
                            idsForKind.map((item) => item.id)
                        )
                        result.renamed = outcome.renamed
                        if (outcome.failed.length === 0) {
                            continue
                        }
                        deleteFailReason =
                            kind + 's: ' + outcome.failed.join('; ')
                    } catch (renameError) {
                        deleteFailReason =
                            kind + 's: ' + errorMessage(renameError)
                    }
                } else {
                    deleteFailReason = kind + 's: ' + errorMessage(deleteError)
                }
                deleteFailed = true
            }
        }
        result.deleted = !deleteFailed
        if (deleteFailed) {
            result.deleteError = deleteFailReason
        }
    }
}

/** The message shown after a removal with metadata deletion. */
const summarise = (perCheckResults: CheckResults): DeleteOutcome => {
    const summaryParts = ['Config removed.']
    let hasWarnings = false
    for (const checkType of CHECK_TYPES) {
        const result = perCheckResults[checkType]
        if (!result) {
            continue
        }
        const label = checkTypeLabel(checkType)
        if (result.deleted && result.renamed && result.renamed.length > 0) {
            hasWarnings = true
            summaryParts.push(
                `${label} metadata: deleted, except ${result.renamed.length} data element(s) with stored values, renamed to: ${result.renamed.map((name) => `'${name}'`).join(', ')}.`
            )
        } else if (result.deleted) {
            summaryParts.push(`${label} metadata: deleted.`)
        } else if (result.deleteError) {
            hasWarnings = true
            const renamedNote =
                result.renamed && result.renamed.length > 0
                    ? ` ${result.renamed.length} data element(s) with stored values were renamed to: ${result.renamed.map((name) => `'${name}'`).join(', ')}.`
                    : ''
            summaryParts.push(
                `${label} metadata: delete failed (${result.deleteError}).${renamedNote}`
            )
        } else {
            hasWarnings = true
            if (result.failures.length > 0) {
                const firstFailure = result.failures[0]
                const failLabel = labelForPlaceholder(
                    firstFailure.placeholderKey
                )
                summaryParts.push(
                    `${label} metadata: skipped (${failLabel} '${firstFailure.id}' ${firstFailure.reason}).`
                )
            } else {
                summaryParts.push(`${label} metadata: skipped.`)
            }
        }
    }

    return { message: summaryParts.join(' '), hasWarnings }
}

export const deleteConfiguration = async (
    api: D2Api,
    request: DeleteRequest
): Promise<DeleteOutcome> => {
    const { deId, deName, alsoDeleteMetadata } = request
    const [outliers, consistency, completeness] = await Promise.all([
        api.get<StoreEntry[]>('dataStore/dqConfig/outliers'),
        api.get<StoreEntry[]>('dataStore/dqConfig/consistency'),
        api.get<StoreEntry[]>('dataStore/dqConfig/completeness'),
    ])

    const deIdBase = deId.split('.')[0]

    const entries: FoundEntries = {
        outlierEntry: outliers.find((item) => Object.keys(item)[0] === deId),
        consistencyEntry: consistency.find(
            (item) => Object.keys(item)[0] === deId
        ),
        // Completeness — dual match: overview cards are normalised to the
        // bare DE id, so a bare deId must still match entries stored under
        // an operand id (deId.cocId) and vice versa.
        completenessEntry: completeness.find((item) => {
            const key = Object.keys(item)[0]
            return key === deId || key.split('.')[0] === deIdBase
        }),
    }

    // --- Metadata-deletion safety gates ---
    // These MUST be evaluated before the group-membership cleanup below:
    // the ownership gate checks membership of the app-managed groups,
    // which the cleanup removes. (Evaluating after the cleanup made the
    // ownership gate always fail — a bug in the pre-platform tool.)
    const perCheckResults = alsoDeleteMetadata
        ? await evaluateGates(api, request, entries)
        : {}

    await removeGroupMemberships(api, request, entries)

    // Remove entries from the dataStore arrays
    const newOutliers = outliers.filter((item) => Object.keys(item)[0] !== deId)
    const newConsistency = consistency.filter(
        (item) => Object.keys(item)[0] !== deId
    )
    const newCompleteness = completeness.filter((item) => {
        const key = Object.keys(item)[0]
        return !(key === deId || key.split('.')[0] === deIdBase)
    })

    await api.put('dataStore/dqConfig', 'outliers', newOutliers)
    await api.put('dataStore/dqConfig', 'consistency', newConsistency)
    await api.put('dataStore/dqConfig', 'completeness', newCompleteness)

    if (!alsoDeleteMetadata) {
        return {
            message: `Configuration for '${deName}' removed successfully.`,
            hasWarnings: false,
        }
    }

    await deleteCheckedMetadata(
        api,
        perCheckResults,
        sharedFlagIds(request, entries)
    )
    await restoreKeptFlagPredictor(api, { request, entries, perCheckResults })

    return summarise(perCheckResults)
}
