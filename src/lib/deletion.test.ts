import { deleteConfiguration, removedNames } from './deletion'
import { collectTemplateEntries } from './labels'
import {
    COMPLETENESS_TEXT,
    MONTHLY,
    fillTemplate,
    templateHybridCompleteness,
    templateHybridConsistency,
    templateHybridOutlier,
} from './templates'
import type { FakeApi, RecordedCall } from './testUtils'
import { defined, fakeApi } from './testUtils'
import type {
    BaseConfig,
    MetadataBundle,
    MetadataObject,
    PlaceholderConfig,
} from './types'

const DE_SOURCE = 'SrcDe000001'
const GEN_DE = 'GenDe000001'
const GEN_PD = 'GenPd000001'
const GEN_IN = 'GenIn000001'

// Zone-less timestamps, exactly as DHIS2 returns them
const CREATED = '2026-07-16T05:00:00.000'
const TEN_MINUTES_LATER = '2026-07-16T05:10:00.000'

const baseConfig: BaseConfig = {
    userGroup: 'UserGrp0001',
    dataElementGroup: 'DeGrp000001',
    indicatorGroup: 'InGrp000001',
    predictorGroup: 'PdGrp000001',
    predictorGroupThreshold: 'PdGrpThr001',
    predictorGroupAnalysis: 'PdGrpAna001',
    predictorGroupConsistency: 'PdGrpCon001',
}

// Names/descriptions exactly as the templates would have generated them
const templates = collectTemplateEntries()
const substitute = (template: string | null): string =>
    (template || '').replace(/§NAME§/g, 'Foo').replace(/§VAL_STDDEV§/g, '3.0')

interface Scenario {
    lastUpdated?: string
    editedAt?: string
    editHistory?: string
    owned?: boolean
    renamedDataElement?: boolean
}

const makeApi = (scenario: Scenario = {}): FakeApi => {
    const {
        lastUpdated = CREATED,
        editedAt,
        editHistory,
        owned = true,
        renamedDataElement = false,
    } = scenario

    const storedConfig: PlaceholderConfig = {
        '§NAME§': 'Foo',
        '§VAL_STDDEV§': '3.0',
        '§DE_OUTLIER_COUNT§': GEN_DE,
        '§PD_OUTLIER_COUNT§': GEN_PD,
        '§IN_OUTLIER_PROP§': GEN_IN,
    }
    if (editedAt) {
        storedConfig.editedAt = editedAt
    }
    if (editHistory) {
        storedConfig.editHistory = editHistory
    }

    const dataElement = {
        id: GEN_DE,
        name: renamedDataElement
            ? 'Renamed by hand'
            : substitute(templates['§DE_OUTLIER_COUNT§'].name),
        description: substitute(templates['§DE_OUTLIER_COUNT§'].description),
        created: CREATED,
        lastUpdated,
    }
    const predictor = {
        id: GEN_PD,
        name: substitute(templates['§PD_OUTLIER_COUNT§'].name),
        generator: {
            description: substitute(
                templates['§PD_OUTLIER_COUNT§'].description
            ),
        },
        created: CREATED,
        lastUpdated,
    }
    const indicator = {
        id: GEN_IN,
        name: substitute(templates['§IN_OUTLIER_PROP§'].name),
        description: substitute(templates['§IN_OUTLIER_PROP§'].description),
        created: CREATED,
        lastUpdated,
    }

    return fakeApi({
        onGet: (resource, params) => {
            if (resource === 'dataStore/dqConfig/outliers') {
                return [{ [DE_SOURCE]: storedConfig }]
            }
            if (
                resource === 'dataStore/dqConfig/consistency' ||
                resource === 'dataStore/dqConfig/completeness'
            ) {
                return []
            }
            // Group fetches: ownership check asks for members only,
            // removeFromGroup asks for :owner
            if (resource.startsWith('dataElementGroups/')) {
                return { dataElements: owned ? [{ id: GEN_DE }] : [] }
            }
            if (resource.startsWith('indicatorGroups/')) {
                return { indicators: owned ? [{ id: GEN_IN }] : [] }
            }
            if (resource.startsWith('predictorGroups/')) {
                return { predictors: owned ? [{ id: GEN_PD }] : [] }
            }
            // Gate 2/3 metadata fetches
            if (resource === 'dataElements') {
                return { dataElements: [dataElement] }
            }
            if (resource === 'predictors') {
                return { predictors: [predictor] }
            }
            if (resource === 'indicators') {
                return { indicators: [indicator] }
            }
            throw new Error(`Unexpected GET ${resource} ${params}`)
        },
    })
}

const run = (fake: FakeApi, alsoDeleteMetadata: boolean) =>
    deleteConfiguration(fake.api, {
        baseConfig,
        deId: DE_SOURCE,
        deName: 'Foo',
        alsoDeleteMetadata,
    })

const deletePosts = (fake: FakeApi): RecordedCall[] =>
    fake
        .find('post', 'metadata')
        .filter((call) => call.params?.importStrategy === 'DELETE')

describe('deleteConfiguration', () => {
    it('removes only the dataStore entry and group memberships by default', async () => {
        const fake = makeApi()
        const outcome = await run(fake, false)

        expect(outcome.hasWarnings).toBe(false)
        expect(deletePosts(fake)).toHaveLength(0)
        // dataStore arrays rewritten without the entry
        const storePut = fake
            .find('put', 'dataStore/dqConfig')
            .find((call) => call.id === 'outliers')
        expect(storePut?.data).toEqual([])
    })

    it('deletes metadata in dependency order when all gates pass', async () => {
        const fake = makeApi()
        const outcome = await run(fake, true)

        expect(outcome.hasWarnings).toBe(false)
        expect(outcome.message).toContain('Outliers metadata: deleted.')

        const posts = deletePosts(fake)
        expect(
            posts.map((post) => Object.keys(post.data as object)[0])
        ).toEqual(['indicators', 'predictors', 'dataElements'])
        for (const post of posts) {
            expect(post.params?.atomicMode).toBe('ALL')
        }
    })

    it('skips deletion when an object was modified after creation', async () => {
        const fake = makeApi({ lastUpdated: TEN_MINUTES_LATER })
        const outcome = await run(fake, true)

        expect(outcome.hasWarnings).toBe(true)
        expect(outcome.message).toContain('modified after creation')
        expect(deletePosts(fake)).toHaveLength(0)
    })

    it('allows deletion when the modification was an app edit (server-format editedAt)', async () => {
        // editedAt is stored from the server's lastUpdated, so both sides
        // of the gate comparison are zone-less server timestamps
        const fake = makeApi({
            lastUpdated: TEN_MINUTES_LATER,
            editedAt: TEN_MINUTES_LATER,
        })
        const outcome = await run(fake, true)

        expect(outcome.hasWarnings).toBe(false)
        expect(deletePosts(fake)).toHaveLength(3)
    })

    it('rejects an editedAt more than a minute away from lastUpdated', async () => {
        const fake = makeApi({
            lastUpdated: TEN_MINUTES_LATER,
            editedAt: '2026-07-16T05:20:00.000',
        })
        const outcome = await run(fake, true)

        expect(outcome.hasWarnings).toBe(true)
        expect(deletePosts(fake)).toHaveLength(0)
    })

    it('allows deletion when the modification matches an earlier app edit', async () => {
        // A threshold edit, then an expression update: both are app edits
        const fake = makeApi({
            lastUpdated: TEN_MINUTES_LATER,
            editedAt: '2026-08-01T09:00:00.000',
            editHistory: TEN_MINUTES_LATER,
        })
        const outcome = await run(fake, true)

        expect(outcome.hasWarnings).toBe(false)
        expect(deletePosts(fake).length).toBeGreaterThan(0)
    })

    it('skips deletion when objects are not in the app-managed groups', async () => {
        const fake = makeApi({ owned: false })
        const outcome = await run(fake, true)

        expect(outcome.hasWarnings).toBe(true)
        expect(outcome.message).toContain('not owned by app')
        expect(deletePosts(fake)).toHaveLength(0)
    })

    it('skips deletion when an object was renamed outside the app', async () => {
        const fake = makeApi({ renamedDataElement: true })
        const outcome = await run(fake, true)

        expect(outcome.hasWarnings).toBe(true)
        expect(outcome.message).toContain('name no longer matches template')
        expect(deletePosts(fake)).toHaveLength(0)
    })

    it('still removes the dataStore entry when metadata deletion is skipped', async () => {
        const fake = makeApi({ owned: false })
        await run(fake, true)

        const storePut = fake
            .find('put', 'dataStore/dqConfig')
            .find((call) => call.id === 'outliers')
        expect(storePut?.data).toEqual([])
    })
})

// ---------------------------------------------------------------------------
// V2 hybrid configurations: 1 threshold DE + 1 threshold predictor + the
// metric indicators; candidates and gates driven by the _V2 placeholders.

describe('deleteConfiguration (V2 hybrid)', () => {
    const substituteV2 = (template: string | null): string =>
        (template || '')
            .replace(/§NAME§/g, 'Foo')
            .replace(/§THRESHOLD_DESC§/g, 'modified-Z 3.5')

    const makeV2Api = (): FakeApi => {
        const storedConfig: PlaceholderConfig = {
            '§NAME§': 'Foo',
            '§VAL_MODZ§': '3.5',
            '§THRESHOLD_DESC§': 'modified-Z 3.5',
            '§DE_THRESHOLD_V2§': GEN_DE,
            '§PD_THRESHOLD_V2§': GEN_PD,
            '§IN_OUTLIER_PROP_V2§': GEN_IN,
        }
        const dataElement = {
            id: GEN_DE,
            name: substituteV2(templates['§DE_THRESHOLD_V2§'].name),
            description: substituteV2(
                templates['§DE_THRESHOLD_V2§'].description
            ),
            created: CREATED,
            lastUpdated: CREATED,
        }
        const predictor = {
            id: GEN_PD,
            name: substituteV2(templates['§PD_THRESHOLD_V2§'].name),
            generator: {
                description: substituteV2(
                    templates['§PD_THRESHOLD_V2§'].description
                ),
            },
            created: CREATED,
            lastUpdated: CREATED,
        }
        const indicator = {
            id: GEN_IN,
            name: substituteV2(templates['§IN_OUTLIER_PROP_V2§'].name),
            description: substituteV2(
                templates['§IN_OUTLIER_PROP_V2§'].description
            ),
            created: CREATED,
            lastUpdated: CREATED,
        }
        return fakeApi({
            onGet: (resource) => {
                if (resource === 'dataStore/dqConfig/outliers') {
                    return [{ [DE_SOURCE]: storedConfig }]
                }
                if (
                    resource === 'dataStore/dqConfig/consistency' ||
                    resource === 'dataStore/dqConfig/completeness'
                ) {
                    return []
                }
                if (resource.startsWith('dataElementGroups/')) {
                    return { dataElements: [{ id: GEN_DE }] }
                }
                if (resource.startsWith('indicatorGroups/')) {
                    return { indicators: [{ id: GEN_IN }] }
                }
                if (resource.startsWith('predictorGroups/')) {
                    return { predictors: [{ id: GEN_PD }] }
                }
                if (resource === 'dataElements') {
                    return { dataElements: [dataElement] }
                }
                if (resource === 'predictors') {
                    return { predictors: [predictor] }
                }
                if (resource === 'indicators') {
                    return { indicators: [indicator] }
                }
                throw new Error(`Unexpected GET ${resource}`)
            },
        })
    }

    it('passes all gates and deletes in dependency order', async () => {
        const fake = makeV2Api()
        const outcome = await run(fake, true)

        expect(outcome.hasWarnings).toBe(false)
        const posts = deletePosts(fake)
        const kinds = posts.map((call) => Object.keys(call.data as object)[0])
        expect(kinds).toEqual(['indicators', 'predictors', 'dataElements'])
        expect(outcome.message).toContain('Outliers metadata: deleted.')
    })
})

// ---------------------------------------------------------------------------
// Stored flags (1.2): "Total, any disaggregation", where the completeness
// indicator reads the outlier check's "reported" flag.

describe('deleteConfiguration (stored flags)', () => {
    const ids = {
        thrDe: 'ThrDe000001',
        thrPd: 'ThrPd000001',
        outDe: 'OutDe000001',
        outPd: 'OutPd000001',
        repDe: 'RepDe000001',
        repPd: 'RepPd000001',
        allDe: 'AllDe000001',
        allPd: 'AllPd000001',
        anyDe: 'AnyDe000001',
        anyPd: 'AnyPd000001',
        outProp: 'OutProp0001',
        noutProp: 'NoutProp001',
        outVal: 'OutVal00001',
        cons: 'ConsProp001',
        compl: 'Compl000001',
    }
    const flagsBase: BaseConfig = {
        ...baseConfig,
        predictorGroupFlags: 'PdGrpFlg001',
    }
    const text = {
        '§NAME§': 'Foo',
        '§SHORTNAME§': 'Foo',
        '§NAME_DS§': 'DS',
        '§THRESHOLD_DESC§': 'modified-Z 3.5',
        ...MONTHLY.text,
    }
    const outlier: PlaceholderConfig = {
        ...text,
        '§DE_SOURCE§': DE_SOURCE,
        '§DE_THRESHOLD_V2§': ids.thrDe,
        '§PD_THRESHOLD_V2§': ids.thrPd,
        '§IN_OUTLIER_PROP_V2§': ids.outProp,
        '§IN_NOUTLIER_PROP_V2§': ids.noutProp,
        '§IN_OUTLIER_VAL_V2§': ids.outVal,
        '§DE_OUTLIERS_V3§': ids.outDe,
        '§PD_OUTLIERS_V3§': ids.outPd,
        '§DE_REPORTED_V3§': ids.repDe,
        '§PD_REPORTED_V3§': ids.repPd,
    }
    const consistency: PlaceholderConfig = {
        ...text,
        '§DE_SOURCE§': DE_SOURCE,
        '§IN_CONS_PROP_V2§': ids.cons,
        '§DE_CONS_ALL_V3§': ids.allDe,
        '§PD_CONS_ALL_V3§': ids.allPd,
        '§DE_CONS_ANY_V3§': ids.anyDe,
        '§PD_CONS_ANY_V3§': ids.anyPd,
    }
    const completeness: PlaceholderConfig = {
        ...text,
        ...COMPLETENESS_TEXT.any,
        '§DE_SOURCE§': DE_SOURCE,
        '§IN_COMPL_V2§': ids.compl,
        '§DE_REPORTED_V3§': ids.repDe,
    }

    /** The objects as the current templates generate them. */
    const objects = (renamed: string | null): MetadataBundle => {
        const parts = [
            fillTemplate(templateHybridOutlier(), outlier),
            fillTemplate(templateHybridConsistency(), consistency),
            fillTemplate(templateHybridCompleteness('any'), completeness),
        ]
        const stamp = (object: MetadataObject): MetadataObject => ({
            ...object,
            name: object.id === renamed ? 'Renamed by hand' : object.name,
            created: CREATED,
            lastUpdated: CREATED,
        })
        return {
            dataElements: parts.flatMap((p) => p.dataElements || []).map(stamp),
            predictors: parts.flatMap((p) => p.predictors || []).map(stamp),
            indicators: parts.flatMap((p) => p.indicators || []).map(stamp),
        }
    }

    // The error the data engine throws for a refused delete (HTTP 409).
    // DHIS2 uses E4030 for every refusal and names the blocking object.
    const refusal = (blocker: string): Error =>
        Object.assign(new Error('Conflict'), {
            details: {
                message:
                    'One or more errors occurred, please see full details in import report.',
                response: {
                    typeReports: [
                        {
                            objectReports: [
                                {
                                    errorReports: [
                                        {
                                            errorCode: 'E4030',
                                            message: `Object could not be deleted because it is associated with another object: ${blocker}`,
                                        },
                                    ],
                                },
                            ],
                        },
                    ],
                },
            },
        })

    const makeFlagsApi = (
        renamed: string | null = null,
        // Data elements DHIS2 refuses to delete because of stored values
        undeletable: string[] = [],
        // Data elements DHIS2 refuses to delete because an indicator uses them
        inUse: string[] = []
    ): FakeApi => {
        const bundle = objects(renamed)
        const byFilter = (
            list: MetadataObject[] | undefined,
            filter: unknown
        ): MetadataObject[] =>
            (list || []).filter((object) => String(filter).includes(object.id))
        return fakeApi({
            onGet: (resource, params) => {
                const stores: Record<string, unknown> = {
                    'dataStore/dqConfig/outliers': [{ [DE_SOURCE]: outlier }],
                    'dataStore/dqConfig/consistency': [
                        { [DE_SOURCE]: consistency },
                    ],
                    'dataStore/dqConfig/completeness': [
                        { [DE_SOURCE]: completeness },
                    ],
                }
                if (resource in stores) {
                    return JSON.parse(JSON.stringify(stores[resource]))
                }
                if (resource.startsWith('dataElementGroups/')) {
                    return { dataElements: bundle.dataElements }
                }
                if (resource.startsWith('indicatorGroups/')) {
                    return { indicators: bundle.indicators }
                }
                if (resource.startsWith('predictorGroups/')) {
                    return { predictors: bundle.predictors }
                }
                if (resource === 'dataElements') {
                    return {
                        dataElements: byFilter(
                            bundle.dataElements,
                            params?.filter
                        ),
                    }
                }
                if (resource === 'predictors') {
                    return {
                        predictors: byFilter(bundle.predictors, params?.filter),
                    }
                }
                if (resource === 'indicators') {
                    return {
                        indicators: byFilter(bundle.indicators, params?.filter),
                    }
                }
                throw new Error(`Unexpected GET ${resource}`)
            },
            onPost: (resource, data, params) => {
                const posted = (
                    (data as { dataElements?: { id: string }[] })
                        .dataElements || []
                ).map((item) => item.id)
                if (
                    resource === 'metadata' &&
                    params?.importStrategy === 'DELETE'
                ) {
                    if (posted.some((id) => inUse.includes(id))) {
                        throw refusal('Indicator (My own indicator)')
                    }
                    if (posted.some((id) => undeletable.includes(id))) {
                        throw refusal('DataValueChangelog')
                    }
                }
                return { status: 'OK' }
            },
        })
    }

    const runFlags = (fake: FakeApi) =>
        deleteConfiguration(fake.api, {
            baseConfig: flagsBase,
            deId: DE_SOURCE,
            deName: 'Foo',
            alsoDeleteMetadata: true,
        })

    const deletedIds = (fake: FakeApi): string[] =>
        deletePosts(fake).flatMap((call) =>
            Object.values(call.data as Record<string, { id: string }[]>)
                .flat()
                .map((object) => object.id)
        )

    it('deletes every object, the completeness indicator first', async () => {
        const fake = makeFlagsApi()
        const outcome = await runFlags(fake)
        expect(outcome.hasWarnings).toBe(false)
        expect(new Set(deletedIds(fake))).toEqual(new Set(Object.values(ids)))
        expect(deletedIds(fake)[0]).toBe(ids.compl)
    })

    it('removes the flag predictors from the flag group', async () => {
        const fake = makeFlagsApi()
        await runFlags(fake)
        const flagPuts = fake
            .find('put', 'predictorGroups')
            .filter((call) => call.id === flagsBase.predictorGroupFlags)
        // One PUT per check; the fake group holds every predictor
        const members = flagPuts.map((call) =>
            (call.data as { predictors: { id: string }[] }).predictors.map(
                (member) => member.id
            )
        )
        expect(members).toHaveLength(2)
        expect(members[0]).not.toContain(ids.outPd)
        expect(members[0]).not.toContain(ids.repPd)
        expect(members[1]).not.toContain(ids.allPd)
        expect(members[1]).not.toContain(ids.anyPd)
    })

    it('renames the data elements that DHIS2 does not delete', async () => {
        const fake = makeFlagsApi(null, [ids.outDe, ids.thrDe])
        const outcome = await runFlags(fake)
        expect(outcome.hasWarnings).toBe(true)
        expect(outcome.message).toContain(
            'Outliers metadata: deleted, except 2'
        )
        expect(outcome.message).toContain(
            `'DQ - (removed) Foo value if outlier [${ids.outDe}]'`
        )
        // The other outlier data element was deleted one by one
        expect(deletedIds(fake)).toContain(ids.repDe)
        const renames = fake
            .find('post', 'metadata')
            .filter((call) => call.params?.importStrategy === undefined)
            .flatMap(
                (call) =>
                    (call.data as { dataElements?: MetadataObject[] })
                        .dataElements || []
            )
        expect(renames.map((object) => object.id).toSorted()).toEqual(
            [ids.outDe, ids.thrDe].toSorted()
        )
        for (const object of renames) {
            expect(object.name.startsWith('DQ - (removed) Foo')).toBe(true)
            expect(object.shortName?.startsWith(`removed ${object.id}`)).toBe(
                true
            )
        }
        // Consistency data elements were deleted as usual
        expect(outcome.message).toContain('Consistency metadata: deleted.')
    })

    it('does not rename a data element that an indicator uses', async () => {
        const fake = makeFlagsApi(null, [ids.thrDe], [ids.outDe])
        const outcome = await runFlags(fake)
        expect(outcome.hasWarnings).toBe(true)
        expect(outcome.message).toContain('Outliers metadata: delete failed')
        expect(outcome.message).toContain(
            `${ids.outDe}: Object could not be deleted because it is associated with another object: Indicator (My own indicator)`
        )
        // The data element with stored values is still renamed, and reported
        expect(outcome.message).toContain(
            '1 data element(s) with stored values were renamed to'
        )
        const renames = fake
            .find('post', 'metadata')
            .filter((call) => call.params?.importStrategy === undefined)
            .flatMap(
                (call) =>
                    (call.data as { dataElements?: MetadataObject[] })
                        .dataElements || []
            )
        expect(renames.map((object) => object.id)).toEqual([ids.thrDe])
    })

    it('keeps the reported flag when the completeness indicator stays', async () => {
        const fake = makeFlagsApi(ids.compl)
        const outcome = await runFlags(fake)
        expect(outcome.hasWarnings).toBe(true)
        const deleted = deletedIds(fake)
        expect(deleted).not.toContain(ids.compl)
        expect(deleted).not.toContain(ids.repDe)
        expect(deleted).not.toContain(ids.repPd)
        expect(deleted).toContain(ids.outDe)
        expect(deleted).toContain(ids.allDe)
        // The kept predictor goes back into the flags group, so the
        // scheduled job keeps updating the flag
        const lastFlagsPut = fake
            .find('put', 'predictorGroups')
            .findLast((call) => call.id === flagsBase.predictorGroupFlags)
        const members = (
            (lastFlagsPut?.data as { predictors: { id: string }[] } | undefined)
                ?.predictors || []
        ).map((member) => member.id)
        expect(members).toContain(ids.repPd)
    })

    it('leaves the reported predictor out of the groups when everything is deleted', async () => {
        const fake = makeFlagsApi()
        await runFlags(fake)
        const flagPuts = fake
            .find('put', 'predictorGroups')
            .filter((call) => call.id === flagsBase.predictorGroupFlags)
        expect(flagPuts).toHaveLength(2)
    })
})

describe('removedNames', () => {
    it('keeps names within the limits and unique by UID', () => {
        const long = {
            id: 'AbcDe000001',
            name: `DQ - ${'X'.repeat(240)}`,
            shortName: 'Y'.repeat(50),
        }
        const names = removedNames(long)
        expect(names.name.length).toBeLessThanOrEqual(230)
        expect(names.name.startsWith('DQ - (removed) XXX')).toBe(true)
        expect(names.name.endsWith(' [AbcDe000001]')).toBe(true)
        expect(names.shortName.length).toBeLessThanOrEqual(50)
        expect(names.shortName.startsWith('removed AbcDe000001 YYY')).toBe(true)
        const other = removedNames({ ...long, id: 'AbcDe000002' })
        expect(other.name).not.toBe(names.name)
        expect(other.shortName).not.toBe(names.shortName)
    })
})

// The total and one disaggregation of the same data element are two
// configurations: removing one must leave the other's completeness entry.
describe('deleteConfiguration (two configurations of one data element)', () => {
    const OPERAND = `${DE_SOURCE}.Coc00000001`
    const entry = (key: string, indicator: string) => ({
        [key]: { '§NAME§': 'Foo', '§IN_COMPL_V2§': indicator },
    })
    const makeTwoConfigApi = (): FakeApi => {
        const stores: Record<string, unknown> = {
            outliers: [
                entry(OPERAND, 'OutInCoc001'),
                entry(DE_SOURCE, 'OutInTot001'),
            ],
            consistency: [],
            // The operand entry first, so a match by base ID finds it first
            completeness: [
                entry(OPERAND, 'ComplCoc001'),
                entry(DE_SOURCE, 'ComplTot001'),
            ],
        }
        return fakeApi({
            onGet: (resource) => {
                const key = resource.replace('dataStore/dqConfig/', '')
                if (key in stores) {
                    return stores[key]
                }
                if (resource.includes('Groups/')) {
                    return { dataElements: [], indicators: [], predictors: [] }
                }
                throw new Error(`Unexpected GET ${resource}`)
            },
        })
    }
    const completenessPut = (fake: FakeApi) =>
        defined(
            fake
                .find('put', 'dataStore/dqConfig')
                .find((call) => call.id === 'completeness'),
            'completeness PUT'
        ).data as Record<string, PlaceholderConfig>[]

    it('keeps the completeness entry of the disaggregation when the total is removed', async () => {
        const fake = makeTwoConfigApi()
        await deleteConfiguration(fake.api, {
            baseConfig,
            deId: DE_SOURCE,
            deName: 'Foo',
            alsoDeleteMetadata: false,
        })
        expect(completenessPut(fake)).toEqual([entry(OPERAND, 'ComplCoc001')])
    })

    it('keeps the completeness entry of the total when the disaggregation is removed', async () => {
        const fake = makeTwoConfigApi()
        await deleteConfiguration(fake.api, {
            baseConfig,
            deId: OPERAND,
            deName: 'Foo',
            alsoDeleteMetadata: false,
        })
        expect(completenessPut(fake)).toEqual([entry(DE_SOURCE, 'ComplTot001')])
    })

    it('still removes a completeness entry stored under an operand ID of the same configuration', async () => {
        // Proxy completeness from earlier versions: stored under the proxy
        // operand, while the outlier entry uses the bare data element ID
        const fake = fakeApi({
            onGet: (resource) => {
                const key = resource.replace('dataStore/dqConfig/', '')
                const stores: Record<string, unknown> = {
                    outliers: [entry(DE_SOURCE, 'OutInTot001')],
                    consistency: [],
                    completeness: [entry(OPERAND, 'ComplPrx001')],
                }
                if (key in stores) {
                    return stores[key]
                }
                return { dataElements: [], indicators: [], predictors: [] }
            },
        })
        await deleteConfiguration(fake.api, {
            baseConfig,
            deId: DE_SOURCE,
            deName: 'Foo',
            alsoDeleteMetadata: false,
        })
        expect(completenessPut(fake)).toEqual([])
    })
})
