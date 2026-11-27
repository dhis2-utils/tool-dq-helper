import { defined, fakeApi } from './testUtils'
import type { PlaceholderConfig } from './types'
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

const makeApi = (combo = 'default') => {
    const store = {
        outliers: [{ [DE]: outlierConfig() }],
        consistency: [{ [DE]: consistencyConfig() }],
        completeness: [{ [DE]: completenessConfig() }],
    }
    return fakeApi({
        onGet: (resource, params) => {
            const key = resource.replace('dataStore/dqConfig/', '')
            if (key in store) {
                return store[key as keyof typeof store]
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
        fake.find('post', 'metadata').flatMap(
            (call) =>
                (
                    call.data as {
                        predictors?: { generator: Record<string, string> }[]
                    }
                ).predictors || []
        )[0],
        'predictor POST'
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
    it('adds the monthly guard and the COUNT numerator to a 1.0.x configuration', async () => {
        const fake = makeApi()
        await updateExpressions(fake.api, DE)
        const indicators = posted(fake)
        expect(indicators).toHaveLength(5)
        const byId = Object.fromEntries(indicators.map((i) => [i.id, i]))
        for (const id of [
            'OutProp0001',
            'NoutProp001',
            'OutVal00001',
            'ConsProp001',
        ]) {
            expect(byId[id].denominator).toMatch(
                / \* if\(\[days\] <= 31, 1, 0\)$/
            )
            expect(byId[id].denominator).not.toContain('§')
            expect(byId[id].numerator).not.toContain('§')
        }
        expect(byId.Compl000001.numerator).toBe(
            `#{${DE}}.aggregationType(COUNT)`
        )
        expect(byId.Compl000001.denominator).toBe(`R{${DS}.EXPECTED_REPORTS}`)
        // Names are left alone
        expect(byId.OutProp0001.name).toBe('Indicator OutProp0001')
    })

    it('keeps the any-disaggregation form, guarded, for a disaggregated total', async () => {
        const fake = makeApi('Age and sex')
        await updateExpressions(fake.api, DE)
        const completeness = defined(
            posted(fake).find((i) => i.id === 'Compl000001')
        )
        expect(completeness.numerator).toBe(
            `subExpression(if(isNotNull(#{${DE}}), 1, 0))`
        )
        expect(completeness.denominator).toBe(
            `R{${DS}.EXPECTED_REPORTS} * if([days] <= 31, 1, 0)`
        )
        expect(stored(fake, 'completeness')['§COMPL_FORM§']).toBe('any')
    })

    it('records the version and the edit time from the server', async () => {
        const fake = makeApi()
        await updateExpressions(fake.api, DE)
        for (const key of ['outliers', 'consistency', 'completeness']) {
            expect(stored(fake, key)['§EXPR_VERSION§']).toBe('2')
            expect(stored(fake, key).editedAt).toBe(STAMP)
        }
        expect(stored(fake, 'outliers')['§PERIOD§']).toBe('month')
    })
})

describe('updateExpressions: threshold predictor', () => {
    it('adds the minimum history of 6 months to the generator', async () => {
        const fake = makeApi()
        await updateExpressions(fake.api, DE)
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
    it('flags V2 configurations without the current expression version', () => {
        expect(isOutdated({ outliers: outlierConfig() })).toBe(true)
        expect(
            isOutdated({
                outliers: { ...outlierConfig(), '§EXPR_VERSION§': '2' },
            })
        ).toBe(false)
    })

    it('does not flag legacy (pre-1.0) configurations, which cannot be updated', () => {
        expect(
            isOutdated({ outliers: { '§IN_OUTLIER_PROP§': 'Legacy00001' } })
        ).toBe(false)
    })
})
