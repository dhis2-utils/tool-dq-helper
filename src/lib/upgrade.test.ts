import { defined, fakeApi, fakeUids } from './testUtils'
import type { BaseConfig, MetadataObject, PlaceholderConfig } from './types'
import { isOutdated, updateExpressions } from './upgrade'

const DE = 'SrcDe000001'
const DS = 'SrcDs000001'
const STAMP = '2026-11-27T10:00:00.000'

// A configuration as 1.0.x stored it: no period type, no expression version
const outlierConfig = (): PlaceholderConfig => ({
    '§GEN_THRESHOLD§': `median(#{§DE_SOURCE§})`,
    '§THRESHOLD_DESC§': 'modified-Z 3.5',
    '§MISSING_STRATEGY§': 'SKIP_IF_ANY_VALUE_MISSING',
    '§NAME§': 'Malaria cases',
    '§SHORTNAME§': 'Malaria cases',
    '§DE_SOURCE§': DE,
    '§COC_DEFAULT§': 'DefaultCoc1',
    '§IN_TYPE§': 'IndType0001',
    '§IN_TYPE_NUM§': 'IndTypeNum1',
    '§OU_LEVEL§': 'OuLevel0001',
    '§VAL_MODZ§': '3.5',
    '§DE_THRESHOLD_V2§': 'ThrDe000001',
    '§PD_THRESHOLD_V2§': 'ThrPd000001',
    '§IN_OUTLIER_PROP_V2§': 'OutProp0001',
    '§IN_NOUTLIER_PROP_V2§': 'NoutProp001',
    '§IN_OUTLIER_VAL_V2§': 'OutVal00001',
})
const consistencyConfig = (): PlaceholderConfig => ({
    '§NAME§': 'Malaria cases',
    '§SHORTNAME§': 'Malaria cases',
    '§DE_SOURCE§': DE,
    '§IN_TYPE§': 'IndType0001',
    '§IN_CONS_PROP_V2§': 'ConsProp001',
})
const completenessConfig = (): PlaceholderConfig => ({
    '§NAME§': 'Malaria cases',
    '§SHORTNAME§': 'Malaria cases',
    '§NAME_DS§': 'Malaria',
    '§DE_SOURCE§': DE,
    '§DS_SOURCE§': DS,
    '§IN_TYPE§': 'IndType0001',
    '§IN_COMPL_V2§': 'Compl000001',
})

const BASE: BaseConfig = {
    userGroup: 'UserGrp0001',
    dataElementGroup: 'DeGrp000001',
    indicatorGroup: 'InGrp000001',
    predictorGroup: 'PdGrp000001',
    predictorGroupThreshold: 'PdGrpThr001',
    predictorGroupAnalysis: 'PdGrpAna001',
    predictorGroupConsistency: 'PdGrpCon001',
    predictorGroupFlags: 'PdGrpFlg001',
}

const makeApi = (
    combo = 'default',
    complOverride?: Partial<PlaceholderConfig>,
    // Key of another configuration of the same data element (DE.COC),
    // stored before this one
    otherKey?: string
) => {
    const compl = { ...completenessConfig(), ...complOverride }
    let uidCalls = 0
    const other = (config: PlaceholderConfig) =>
        otherKey ? [{ [otherKey]: { ...config, '§DE_SOURCE§': otherKey } }] : []
    const store = {
        outliers: [...other(outlierConfig()), { [DE]: outlierConfig() }],
        consistency: [
            ...other(consistencyConfig()),
            { [DE]: consistencyConfig() },
        ],
        completeness: [
            ...other({
                ...completenessConfig(),
                '§IN_COMPL_V2§': 'ComplCoc001',
            }),
            { [compl['§DE_SOURCE§'] as string]: compl },
        ],
    }
    return fakeApi({
        onGet: (resource, params) => {
            const key = resource.replace('dataStore/dqConfig/', '')
            if (key in store) {
                return store[key as keyof typeof store]
            }
            if (resource === 'system/id') {
                // Unique across calls
                const count = Number(params?.limit) || 1
                uidCalls += 1
                return {
                    codes: fakeUids(count).map((uid) =>
                        uid.replace('Uid', `U${uidCalls}d`).slice(0, 11)
                    ),
                }
            }
            if (resource.startsWith('dataElementGroups/')) {
                return { dataElements: [] }
            }
            if (resource.startsWith('predictorGroups/')) {
                return { predictors: [] }
            }
            if (resource === 'indicators') {
                const ids = String(params?.filter)
                    .replace(/^id:in:\[|\]$/g, '')
                    .split(',')
                return {
                    indicators: ids.map((id) => ({
                        id,
                        name: `Indicator ${id}`,
                        numerator: 'old',
                        denominator: 'old',
                    })),
                }
            }
            if (resource === 'predictors') {
                return {
                    predictors: [
                        {
                            id: 'ThrPd000001',
                            name: 'DQ - Malaria cases outlier threshold (modified-Z 3.5)',
                            generator: {
                                expression: 'old',
                                missingValueStrategy: 'NEVER_SKIP',
                            },
                        },
                    ],
                }
            }
            if (resource.startsWith('indicators/')) {
                return { lastUpdated: STAMP }
            }
            if (resource === `dataSets/${DS}`) {
                return {
                    dataSetElements: [
                        {
                            dataElement: {
                                id: DE,
                                categoryCombo: { name: combo },
                            },
                        },
                    ],
                }
            }
            throw new Error(`unexpected GET ${resource}`)
        },
    })
}

/** The flag objects created by the update (one metadata POST). */
const created = (fake: ReturnType<typeof makeApi>) =>
    defined(
        fake
            .find('post', 'metadata')
            .map(
                (call) =>
                    call.data as {
                        dataElements?: MetadataObject[]
                        predictors?: MetadataObject[]
                    }
            )
            .find((data) => (data.dataElements || []).length > 0),
        'flag objects POST'
    )

const posted = (fake: ReturnType<typeof makeApi>) =>
    fake
        .find('post', 'metadata')
        .flatMap(
            (call) =>
                (call.data as { indicators?: Record<string, string>[] })
                    .indicators || []
        )

const postedPredictor = (fake: ReturnType<typeof makeApi>) =>
    defined(
        fake
            .find('post', 'metadata')
            .flatMap(
                (call) =>
                    (
                        call.data as {
                            predictors?: {
                                id: string
                                generator: Record<string, string>
                            }[]
                        }
                    ).predictors || []
            )
            .find((predictor) => predictor.id === 'ThrPd000001'),
        'threshold predictor POST'
    )

const stored = (
    fake: ReturnType<typeof makeApi>,
    key: string
): PlaceholderConfig =>
    (
        defined(
            fake
                .find('put', 'dataStore/dqConfig')
                .find((call) => call.id === key),
            `${key} PUT`
        ).data as Record<string, PlaceholderConfig>[]
    )[0][DE]

describe('updateExpressions', () => {
    it('adds the flag objects and rewrites the indicators of a 1.0.x configuration', async () => {
        const fake = makeApi()
        await updateExpressions(fake.api, DE, BASE)
        // No disaggregation: outlier, all and any flags; no reported flag
        const flags = created(fake)
        expect(flags.dataElements).toHaveLength(3)
        expect(flags.predictors).toHaveLength(3)
        for (const object of [
            ...(flags.dataElements || []),
            ...(flags.predictors || []),
        ]) {
            expect(JSON.stringify(object)).not.toContain('§')
            expect(object.sharing).toBeDefined()
        }
        for (const predictor of flags.predictors || []) {
            expect(predictor.organisationUnitLevels).toEqual([
                { id: 'OuLevel0001' },
            ])
            expect(predictor.outputCombo).toEqual({ id: 'DefaultCoc1' })
            expect(predictor.periodType).toBe('Monthly')
        }

        const indicators = posted(fake)
        expect(indicators).toHaveLength(5)
        const byId = Object.fromEntries(indicators.map((i) => [i.id, i]))
        const outliers = stored(fake, 'outliers')['§DE_OUTLIERS_V3§']
        expect(byId.OutProp0001.numerator).toBe(
            `firstNonNull(#{${outliers}}.aggregationType(COUNT), 0)`
        )
        expect(byId.OutProp0001.denominator).toBe(
            `#{${DE}}.aggregationType(COUNT)`
        )
        expect(byId.OutVal00001.numerator).toBe(`#{${outliers}}`)
        const cons = stored(fake, 'consistency')
        expect(byId.ConsProp001.numerator).toBe(
            `firstNonNull(#{${cons['§DE_CONS_ALL_V3§']}}, 0)`
        )
        expect(byId.ConsProp001.denominator).toBe(
            `#{${cons['§DE_CONS_ANY_V3§']}}`
        )
        expect(byId.Compl000001.numerator).toBe(
            `firstNonNull(#{${DE}}.aggregationType(COUNT), 0)`
        )
        for (const indicator of indicators) {
            expect(JSON.stringify(indicator)).not.toMatch(
                /§|subExpression|\[days\]/
            )
        }
        // Names and the threshold objects are left alone
        expect(byId.OutProp0001.name).toBe('Indicator OutProp0001')
        expect(stored(fake, 'outliers')['§DE_THRESHOLD_V2§']).toBe(
            'ThrDe000001'
        )
    })

    it('adds the flag predictors to the flag group', async () => {
        const fake = makeApi()
        await updateExpressions(fake.api, DE, BASE)
        const flagIds = (created(fake).predictors || []).map(
            (predictor) => predictor.id
        )
        const flagPut = defined(
            fake
                .find('put', 'predictorGroups')
                .find((call) => call.id === BASE.predictorGroupFlags)
        )
        expect(
            (flagPut.data as { predictors: { id: string }[] }).predictors.map(
                (member) => member.id
            )
        ).toEqual(flagIds)
    })

    it('adds the reported flag for a disaggregated total', async () => {
        const fake = makeApi('Age and sex')
        await updateExpressions(fake.api, DE, BASE)
        const reported = stored(fake, 'outliers')['§DE_REPORTED_V3§']
        expect(reported).toBeTruthy()
        expect(created(fake).dataElements).toHaveLength(4)
        const byId = Object.fromEntries(posted(fake).map((i) => [i.id, i]))
        expect(byId.Compl000001.numerator).toBe(
            `firstNonNull(#{${reported}}, 0)`
        )
        expect(byId.OutProp0001.denominator).toBe(`#{${reported}}`)
        expect(stored(fake, 'completeness')['§COMPL_FORM§']).toBe('any')
        expect(stored(fake, 'completeness')['§DE_REPORTED_V3§']).toBe(reported)
    })

    it('adds the reported flag for a proxy, and counts the proxy for completeness', async () => {
        const proxy = `${DE}.Coc00000001`
        const fake = makeApi('Age and sex', {
            '§DE_SOURCE§': proxy,
            '§COMPL_FORM§': 'count',
            '§EXPR_VERSION§': '2',
        })
        await updateExpressions(fake.api, DE, BASE)
        const reported = stored(fake, 'outliers')['§DE_REPORTED_V3§']
        const byId = Object.fromEntries(posted(fake).map((i) => [i.id, i]))
        expect(byId.OutProp0001.denominator).toBe(`#{${reported}}`)
        expect(byId.Compl000001.numerator).toBe(
            `firstNonNull(#{${proxy}}.aggregationType(COUNT), 0)`
        )
    })

    it('updates the completeness entry of this configuration only', async () => {
        const operand = `${DE}.Coc00000001`
        const fake = makeApi('Age and sex', undefined, operand)
        await updateExpressions(fake.api, DE, BASE)
        const entries = defined(
            fake
                .find('put', 'dataStore/dqConfig')
                .find((call) => call.id === 'completeness'),
            'completeness PUT'
        ).data as Record<string, PlaceholderConfig>[]
        const byKey = Object.assign({}, ...entries) as Record<
            string,
            PlaceholderConfig
        >
        expect(byKey[DE]['§EXPR_VERSION§']).toBe('3')
        expect(byKey[operand]['§EXPR_VERSION§']).toBeUndefined()
        const byId = Object.fromEntries(posted(fake).map((i) => [i.id, i]))
        expect(byId.Compl000001).toBeDefined()
        expect(byId.ComplCoc001).toBeUndefined()
    })

    it('records the version and the edit time from the server', async () => {
        const fake = makeApi()
        await updateExpressions(fake.api, DE, BASE)
        for (const key of ['outliers', 'consistency', 'completeness']) {
            expect(stored(fake, key)['§EXPR_VERSION§']).toBe('3')
            expect(stored(fake, key).editedAt).toBe(STAMP)
        }
        expect(stored(fake, 'outliers')['§PERIOD§']).toBe('month')
    })
})

describe('updateExpressions: threshold predictor', () => {
    it('adds the minimum history of 6 months to the generator', async () => {
        const fake = makeApi()
        await updateExpressions(fake.api, DE, BASE)
        const { generator } = postedPredictor(fake)
        expect(
            generator.expression.startsWith(`if(count(#{${DE}}) >= 6, `)
        ).toBe(true)
        expect(generator.expression).toContain('median(')
        expect(generator.expression).not.toContain('§')
        expect(generator.missingValueStrategy).toBe('SKIP_IF_ANY_VALUE_MISSING')
    })
})

describe('isOutdated', () => {
    it('flags 1.0.x and 1.1.0 configurations', () => {
        expect(isOutdated({ outliers: outlierConfig() })).toBe(true)
        expect(
            isOutdated({
                outliers: { ...outlierConfig(), '§EXPR_VERSION§': '2' },
            })
        ).toBe(true)
        expect(
            isOutdated({
                outliers: { ...outlierConfig(), '§EXPR_VERSION§': '3' },
            })
        ).toBe(false)
    })

    it('does not flag legacy (pre-1.0) configurations, which cannot be updated', () => {
        expect(
            isOutdated({ outliers: { '§IN_OUTLIER_PROP§': 'Legacy00001' } })
        ).toBe(false)
    })
})
