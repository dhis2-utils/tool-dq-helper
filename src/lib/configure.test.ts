import type { QueryParams } from './api'
import type { PreviewRequest } from './configure'
import { buildPendingImport } from './configure'
import type { FakeApi } from './testUtils'
import { fakeApi, fakeUids } from './testUtils'

const DE_ID = 'SrcDe000001'
const DS_ID = 'SrcDs000001'
const USER_GROUP = 'UserGrp0001'

const baseRequest: PreviewRequest = {
    deSourceId: DE_ID,
    dataSetId: DS_ID,
    ouLevelId: 'OuLevel0001',
    outlierMethod: 'sd',
    threshold: '3.5',
    completenessApproach: 'standard',
    userGroupId: USER_GROUP,
}

/** The one valid operand; DHIS2 lists none for an orphaned combination. */
const operandsFor = (params?: QueryParams) => ({
    dataElementOperands: String(params?.filter).includes('Coc00000001')
        ? [
              {
                  id: `${DE_ID}.Coc00000001`,
                  name: 'Measles new 0-11m',
                  shortName: 'Measles new 0-11m',
              },
          ]
        : [],
})

/** Fake serving everything buildPendingImport needs; no existing conflicts. */
const makeApi = (overrides?: {
    deName?: string
    deShortName?: string
    existingNames?: string[]
}): FakeApi =>
    fakeApi({
        onGet: (resource: string, params?: QueryParams) => {
            if (resource === 'system/id') {
                return { codes: fakeUids(Number(params?.limit) || 1) }
            }
            if (resource === `dataElements/${DE_ID}`) {
                return {
                    id: DE_ID,
                    name: overrides?.deName || 'Measles new',
                    shortName: overrides?.deShortName || 'Measles new',
                }
            }
            if (resource === 'dataElementOperands') {
                return operandsFor(params)
            }
            if (resource === `dataSets/${DS_ID}`) {
                return {
                    id: DS_ID,
                    name: 'Morbidity',
                    shortName: 'Morbidity',
                    periodType: 'Monthly',
                }
            }
            if (resource === 'indicatorTypes') {
                // The app looks up two types: percentage (factor 100) for
                // the three ratio metrics, and factor 1 for outlier values
                // "factor:eq:1" exactly — not the "factor:eq:100" of the
                // percentage lookup, which shares the prefix
                return /factor:eq:1(?!\d)/.test(String(params?.filter))
                    ? {
                          indicatorTypes: [{ id: 'IndTypeNum1', number: true }],
                      }
                    : { indicatorTypes: [{ id: 'IndType0001' }] }
            }
            if (resource === 'categoryOptionCombos') {
                return { categoryOptionCombos: [{ id: 'DefaultCoc1' }] }
            }
            // Conflict checks against dataElements/predictors/indicators:
            // report a conflict when a probed name is in existingNames
            const filter = String(params?.filter || '')
            const existing = (overrides?.existingNames || []).filter((name) =>
                filter.includes(name)
            )
            return { [resource]: existing.map((name) => ({ name })) }
        },
    })

describe('buildPendingImport', () => {
    it('substitutes every placeholder and applies sharing', async () => {
        const { api } = makeApi()
        const pending = await buildPendingImport(api, baseRequest, () => {})

        for (const check of [
            pending.outlier,
            pending.consistency,
            pending.completeness,
        ]) {
            expect(JSON.stringify(check.metadata)).not.toContain('§')
            for (const objects of Object.values(check.metadata)) {
                for (const object of objects) {
                    expect(object.sharing).toEqual({
                        public: 'r-------',
                        userGroups: {
                            [USER_GROUP]: {
                                access: 'rw------',
                                id: USER_GROUP,
                            },
                        },
                    })
                }
            }
        }
    })

    it('generates the expected object counts per check', async () => {
        const { api } = makeApi()
        const pending = await buildPendingImport(api, baseRequest, () => {})

        // No disaggregation: threshold and outlier flag; consistency
        // all/any flags; completeness counts values (indicator only)
        expect(pending.outlier.metadata.dataElements).toHaveLength(2)
        expect(pending.outlier.metadata.predictors).toHaveLength(2)
        expect(pending.outlier.metadata.indicators).toHaveLength(3)
        expect(pending.consistency.metadata.dataElements).toHaveLength(2)
        expect(pending.consistency.metadata.predictors).toHaveLength(2)
        expect(pending.consistency.metadata.indicators).toHaveLength(1)
        expect(pending.completeness.metadata.dataElements).toBeUndefined()
        expect(pending.completeness.metadata.predictors).toBeUndefined()
        expect(pending.completeness.metadata.indicators).toHaveLength(1)
    })

    it('adds the reported flag for the total of a disaggregated element', async () => {
        for (const approach of ['anyValue', 'proxy'] as const) {
            const { api } = makeApi()
            // oxlint-disable-next-line no-await-in-loop -- two cases, each with its own fake
            const pending = await buildPendingImport(
                api,
                {
                    ...baseRequest,
                    completenessApproach: approach,
                    proxyOperandId: `${DE_ID}.Coc00000001`,
                },
                () => {}
            )
            expect(pending.outlier.metadata.dataElements).toHaveLength(3)
            expect(pending.outlier.metadata.predictors).toHaveLength(3)
            const reportedId = pending.outlier.config['§DE_REPORTED_V3§']
            const reported = (pending.outlier.metadata.predictors || []).find(
                (predictor) => predictor.output?.id === reportedId
            )
            // The total: #{DE}, not the proxy operand
            expect(reported?.generator?.expression).toBe(
                `if(isNotNull(#{${DE_ID}}), 1, 0)`
            )
            expect(reported?.sequentialSampleCount).toBe(0)
            const outlierProp = (
                pending.outlier.metadata.indicators || []
            ).find((indicator) =>
                indicator.name.includes('values that are outliers')
            )
            expect(outlierProp?.denominator).toBe(`#{${reportedId}}`)
        }
    })

    it('stores flags with predictors and no subExpression or period guard', async () => {
        const { api } = makeApi()
        const pending = await buildPendingImport(api, baseRequest, () => {})
        const text = JSON.stringify([
            pending.outlier.metadata,
            pending.consistency.metadata,
            pending.completeness.metadata,
        ])
        expect(text).not.toContain('subExpression')
        expect(text).not.toContain('[days]')
        expect(text).not.toContain('periodOffset')
        const predictors = [
            ...(pending.outlier.metadata.predictors || []),
            ...(pending.consistency.metadata.predictors || []),
        ]
        expect(predictors).toHaveLength(4)
        for (const predictor of predictors) {
            expect(predictor.organisationUnitDescendants).toBe('DESCENDANTS')
            expect(predictor.periodType).toBe('Monthly')
            expect(predictor.annualSampleCount).toBe(0)
            expect(predictor.outputCombo).toEqual({ id: 'DefaultCoc1' })
            expect(predictor.organisationUnitLevels).toEqual([
                { id: 'OuLevel0001' },
            ])
        }
        const dataElements = [
            ...(pending.outlier.metadata.dataElements || []),
            ...(pending.consistency.metadata.dataElements || []),
        ]
        for (const dataElement of dataElements) {
            expect(dataElement.zeroIsSignificant).toBe(false)
            expect(dataElement.aggregationType).toBe('SUM')
        }
        expect(pending.outlier.config['§EXPR_VERSION§']).toBe('3')
    })

    it('guards the outlier flag on the threshold', async () => {
        const { api } = makeApi()
        const pending = await buildPendingImport(api, baseRequest, () => {})
        const threshold = pending.outlier.config['§DE_THRESHOLD_V2§']
        const flag = (pending.outlier.metadata.predictors || []).find(
            (predictor) =>
                predictor.output?.id ===
                pending.outlier.config['§DE_OUTLIERS_V3§']
        )
        // Without isNotNull a missing threshold reads as 0 and every value
        // in a facility's first periods would be stored as an outlier
        expect(flag?.generator?.expression).toBe(
            `if(isNotNull(#{${threshold}}) && #{${DE_ID}} > #{${threshold}}, #{${DE_ID}}, 0)`
        )
        expect(flag?.sequentialSampleCount).toBe(0)
        expect(flag?.generator?.missingValueStrategy).toBe(
            'SKIP_IF_ALL_VALUES_MISSING'
        )
    })

    it('builds the indicators from the stored flags', async () => {
        const { api } = makeApi()
        const pending = await buildPendingImport(api, baseRequest, () => {})
        const outliers = pending.outlier.config['§DE_OUTLIERS_V3§']
        const byName = (suffix: string) =>
            [
                ...(pending.outlier.metadata.indicators || []),
                ...(pending.consistency.metadata.indicators || []),
            ].find((indicator) => indicator.name.endsWith(suffix))
        expect(byName('values that are outliers (%)')).toMatchObject({
            numerator: `firstNonNull(#{${outliers}}.aggregationType(COUNT), 0)`,
            denominator: `#{${DE_ID}}.aggregationType(COUNT)`,
        })
        expect(byName('outlier values')).toMatchObject({
            numerator: `#{${outliers}}`,
            denominator: '1',
        })
        expect(byName('excluding outliers (%)')).toMatchObject({
            numerator: `#{${DE_ID}} - firstNonNull(#{${outliers}}, 0)`,
            denominator: `#{${DE_ID}}`,
        })
        expect(byName('last 12 months (%)')).toMatchObject({
            numerator: `firstNonNull(#{${pending.consistency.config['§DE_CONS_ALL_V3§']}}, 0)`,
            denominator: `#{${pending.consistency.config['§DE_CONS_ANY_V3§']}}`,
        })
    })

    it('gives the outlier values indicator a factor-1 type', async () => {
        const { api } = makeApi()
        const pending = await buildPendingImport(api, baseRequest, () => {})

        const values = (pending.outlier.metadata.indicators || []).find(
            (indicator) => indicator.name?.endsWith('outlier values')
        )
        // A percentage type (factor 100) would report the value x100
        expect(values?.indicatorType).toEqual({ id: 'IndTypeNum1' })
        // The other two outlier indicators stay percentages
        const percentages = (pending.outlier.metadata.indicators || []).filter(
            (indicator) => indicator.name?.endsWith('(%)')
        )
        expect(percentages).toHaveLength(2)
        for (const indicator of percentages) {
            expect(indicator.indicatorType).toEqual({ id: 'IndType0001' })
        }
    })

    it('embeds the threshold in generated names and expressions', async () => {
        const { api } = makeApi()
        const pending = await buildPendingImport(api, baseRequest, () => {})

        const names = (pending.outlier.metadata.dataElements || []).map(
            (dataElement) => dataElement.name
        )
        expect(names).toContain(
            'DQ - Measles new outlier threshold (mean + 3.5 SD)'
        )
        const thresholdPredictor = (
            pending.outlier.metadata.predictors || []
        ).find((predictor) => predictor.name.includes('threshold'))
        expect(thresholdPredictor?.generator?.expression).toContain(
            '(3.5 * stddevPop('
        )
    })

    it('preserves the legacy truncation quirks per check type', async () => {
        const longShortName = 'X'.repeat(50)
        const { api } = makeApi({ deShortName: longShortName })
        const pending = await buildPendingImport(api, baseRequest, () => {})

        // Outliers: >34 chars cut to 35 (NOT 34) — legacy compatibility
        expect(pending.outlier.config['§SHORTNAME§']).toHaveLength(35)
        expect(pending.consistency.config['§SHORTNAME§']).toHaveLength(28)
        expect(pending.completeness.config['§SHORTNAME§']).toHaveLength(30)
    })

    it('uses the proxy operand for completeness when requested', async () => {
        const { api } = makeApi()
        const pending = await buildPendingImport(
            api,
            {
                ...baseRequest,
                completenessApproach: 'proxy',
                proxyOperandId: `${DE_ID}.Coc00000001`,
            },
            () => {}
        )
        const indicator = (pending.completeness.metadata.indicators || [])[0]
        // One value per facility and period: counted, no guard needed
        expect(indicator.numerator).toBe(
            `firstNonNull(#{${DE_ID}.Coc00000001}.aggregationType(COUNT), 0)`
        )
        expect(indicator.denominator).toBe(`R{${DS_ID}.EXPECTED_REPORTS}`)
        expect(pending.completeness.config['§COMPL_FORM§']).toBe('count')
    })

    it('refuses a proxy disaggregation that DHIS2 lists no operand for', async () => {
        const { api } = makeApi()
        await expect(
            buildPendingImport(
                api,
                {
                    ...baseRequest,
                    completenessApproach: 'proxy',
                    proxyOperandId: `${DE_ID}.Orphan00001`,
                },
                () => {}
            )
        ).rejects.toThrow('Orphan00001')
    })

    it('counts values for a data element without disaggregation', async () => {
        const { api } = makeApi()
        const pending = await buildPendingImport(api, baseRequest, () => {})
        const indicator = (pending.completeness.metadata.indicators || [])[0]
        expect(indicator.numerator).toBe(
            `firstNonNull(#{${DE_ID}}.aggregationType(COUNT), 0)`
        )
        expect(indicator.denominator).toBe(`R{${DS_ID}.EXPECTED_REPORTS}`)
        expect(indicator.description).toContain('counts more than once')
    })

    it('warns about data elements with aggregation levels', async () => {
        const plain = makeApi()
        const { api } = fakeApi({
            onGet: (resource, params) =>
                resource === `dataElements/${DE_ID}` &&
                params?.fields === 'aggregationLevels'
                    ? { aggregationLevels: [1, 2, 3, 4] }
                    : plain.api.get(resource, params),
        })
        const warnings: string[] = []
        await buildPendingImport(api, baseRequest, (message) =>
            warnings.push(message)
        )
        expect(warnings.join(' ')).toContain('aggregation levels (1, 2, 3, 4)')
        const quiet: string[] = []
        await buildPendingImport(plain.api, baseRequest, (message) =>
            quiet.push(message)
        )
        expect(quiet.join(' ')).not.toContain('aggregation levels')
    })

    it('warns about data sets with an attribute combination', async () => {
        const plain = makeApi()
        const { api } = fakeApi({
            onGet: (resource, params) =>
                resource === `dataSets/${DS_ID}`
                    ? {
                          id: DS_ID,
                          name: 'Morbidity',
                          shortName: 'Morbidity',
                          periodType: 'Monthly',
                          categoryCombo: { name: 'Nationality' },
                      }
                    : plain.api.get(resource, params),
        })
        const warnings: string[] = []
        await buildPendingImport(api, baseRequest, (message) =>
            warnings.push(message)
        )
        expect(warnings.join(' ')).toContain(
            'attribute combination Nationality'
        )
        const quiet: string[] = []
        await buildPendingImport(plain.api, baseRequest, (message) =>
            quiet.push(message)
        )
        expect(quiet.join(' ')).not.toContain('attribute combination')
    })

    it('sums the reported flag for the any-value approach', async () => {
        const { api } = makeApi()
        const pending = await buildPendingImport(
            api,
            { ...baseRequest, completenessApproach: 'anyValue' },
            () => {}
        )
        expect(pending.completeness.metadata.dataElements).toBeUndefined()
        expect(pending.completeness.metadata.predictors).toBeUndefined()
        const reportedId = pending.outlier.config['§DE_REPORTED_V3§']
        expect(pending.completeness.config['§DE_REPORTED_V3§']).toBe(reportedId)
        const indicator = (pending.completeness.metadata.indicators || [])[0]
        expect(indicator.numerator).toBe(`firstNonNull(#{${reportedId}}, 0)`)
        expect(indicator.denominator).toBe(`R{${DS_ID}.EXPECTED_REPORTS}`)
        // The 1.0.x description, so 1.0.x configurations match this form
        expect(indicator.description).toBe(
            'Measles new data element completeness, defined as 100 x (count of orgunits reporting)/(expected reports). An orgunit counts as reporting if it has a value for any disaggregation.'
        )
    })

    it('builds the modified-Z threshold when requested', async () => {
        const { api } = makeApi()
        const pending = await buildPendingImport(
            api,
            { ...baseRequest, outlierMethod: 'modZ', threshold: '3.5' },
            () => {}
        )
        const dataElement = (pending.outlier.metadata.dataElements || [])[0]
        expect(dataElement.name).toBe(
            'DQ - Measles new outlier threshold (modified-Z 3.5)'
        )
        const predictor = (pending.outlier.metadata.predictors || [])[0]
        expect(predictor.generator?.expression).toContain('median(')
        expect(predictor.generator?.expression).toContain('/ 0.6745')
        expect(predictor.generator?.missingValueStrategy).toBe(
            'SKIP_IF_ANY_VALUE_MISSING'
        )
        expect(predictor.organisationUnitDescendants).toBe('DESCENDANTS')
    })

    const withPeriodType = (periodType: string): FakeApi => {
        const monthly = makeApi()
        return fakeApi({
            onGet: (resource, params) =>
                resource === `dataSets/${DS_ID}`
                    ? {
                          id: DS_ID,
                          name: 'Surveillance',
                          shortName: 'Surveillance',
                          periodType,
                      }
                    : monthly.api.get(resource, params),
        })
    }

    it('refuses a data set with an unsupported period type', async () => {
        const { api } = withPeriodType('Yearly')
        await expect(
            buildPendingImport(api, baseRequest, () => {})
        ).rejects.toThrow('Yearly')
    })

    it('keeps the 1.0.x monthly names and windows', async () => {
        const { api } = makeApi()
        const pending = await buildPendingImport(api, baseRequest, () => {})
        const consistency = (pending.consistency.metadata.indicators || [])[0]
        expect(consistency.name).toBe(
            'DQ - Measles new facilities consistently reporting last 12 months (%)'
        )
        expect(consistency.shortName).toBe('Measles new reported 12 mnths (%)')
        const all = (pending.consistency.metadata.predictors || [])[0]
        expect(all.sequentialSampleCount).toBe(12)
        expect(all.generator?.expression).toContain('== 12,')
        const predictor = (pending.outlier.metadata.predictors || [])[0]
        expect(predictor.periodType).toBe('Monthly')
        expect(predictor.sequentialSampleCount).toBe(12)
        expect(pending.outlier.config['§PERIOD_TYPE§']).toBe('Monthly')
    })

    it('requires a minimum history before writing a threshold', async () => {
        const monthly = await buildPendingImport(
            makeApi().api,
            baseRequest,
            () => {}
        )
        const quarterly = await buildPendingImport(
            withPeriodType('Quarterly').api,
            baseRequest,
            () => {}
        )
        const generator = (pending: typeof monthly): string =>
            String(
                (pending.outlier.metadata.predictors || [])[0].generator
                    ?.expression
            )
        expect(
            generator(monthly).startsWith(`if(count(#{${DE_ID}}) >= 6, avg(`)
        ).toBe(true)
        expect(
            generator(quarterly).startsWith(`if(count(#{${DE_ID}}) >= 4, `)
        ).toBe(true)
        expect(generator(monthly).endsWith(', 0)')).toBe(true)
    })

    it('refuses weekly data sets', async () => {
        const { api } = withPeriodType('WeeklyWednesday')
        await expect(
            buildPendingImport(api, baseRequest, () => {})
        ).rejects.toThrow('WeeklyWednesday')
    })

    it('uses the quarterly windows', async () => {
        const { api } = withPeriodType('Quarterly')
        const pending = await buildPendingImport(api, baseRequest, () => {})
        const predictor = (pending.outlier.metadata.predictors || [])[0]
        expect(predictor.periodType).toBe('Quarterly')
        expect(predictor.sequentialSampleCount).toBe(8)
        const consistency = (pending.consistency.metadata.indicators || [])[0]
        expect(consistency.name).toContain('last 4 quarters')
        expect(consistency.shortName).toContain('4 qtrs')
        for (const flag of pending.consistency.metadata.predictors || []) {
            expect(flag.periodType).toBe('Quarterly')
            expect(flag.sequentialSampleCount).toBe(4)
        }
        expect(
            (pending.consistency.metadata.predictors || [])[0].generator
                ?.expression
        ).toContain('== 4,')
        for (const flag of pending.outlier.metadata.predictors || []) {
            expect(flag.periodType).toBe('Quarterly')
        }
        expect(JSON.stringify(pending.outlier.metadata)).not.toMatch(/month/i)
        expect(JSON.stringify(pending.consistency.metadata)).not.toMatch(
            /month/i
        )
    })

    describe('conflict detection', () => {
        it('flags names that already exist on the server', async () => {
            const { api } = makeApi({
                existingNames: [
                    'DQ - Measles new outlier threshold (mean + 3.5 SD)',
                ],
            })
            const pending = await buildPendingImport(api, baseRequest, () => {})
            expect(
                pending.conflicts.has(
                    'name:DQ - Measles new outlier threshold (mean + 3.5 SD)'
                )
            ).toBe(true)
        })

        it('checks comma-containing names with individual eq filters', async () => {
            const commaName = 'BCG doses given Fixed, <1y'
            const { api, calls } = makeApi({ deName: commaName })
            await buildPendingImport(api, baseRequest, () => {})

            const conflictFilters = calls
                .filter(
                    (call) =>
                        call.method === 'get' &&
                        String(call.params?.filter || '').startsWith('name:')
                )
                .map((call) => String(call.params?.filter))

            // Generated names embed the comma-containing DE name, so they
            // must be probed with eq: (in:[…] would split on the comma)
            const eqFilters = conflictFilters.filter((filter) =>
                filter.startsWith('name:eq:')
            )
            expect(eqFilters.length).toBeGreaterThan(0)
            for (const filter of eqFilters) {
                expect(filter).toContain(commaName)
            }
            // and no comma-containing name may appear inside an in:[…] filter
            const inFilters = conflictFilters.filter((filter) =>
                filter.startsWith('name:in:[')
            )
            for (const filter of inFilters) {
                expect(filter).not.toContain(commaName)
            }
        })
    })
})

describe('predictor output data elements', () => {
    // No metric may rely on zeros reaching analytics: every data element a
    // predictor writes must say explicitly that zeros are not stored.
    const cases = [
        { periodType: 'Monthly', approach: 'standard' },
        { periodType: 'Monthly', approach: 'anyValue' },
        { periodType: 'Monthly', approach: 'proxy' },
        { periodType: 'Monthly', approach: 'standard', operand: true },
        { periodType: 'Quarterly', approach: 'standard' },
        { periodType: 'Quarterly', approach: 'anyValue' },
        { periodType: 'Quarterly', approach: 'proxy' },
    ] as const

    it.each(cases)(
        'set zeroIsSignificant false ($periodType, $approach)',
        async ({ periodType, approach, ...rest }) => {
            const operand = 'operand' in rest && rest.operand
            const monthly = makeApi()
            const { api } = fakeApi({
                onGet: (resource, params) =>
                    resource === `dataSets/${DS_ID}`
                        ? {
                              id: DS_ID,
                              name: 'DS',
                              shortName: 'DS',
                              periodType,
                          }
                        : monthly.api.get(resource, params),
            })
            for (const method of ['modZ', 'sd'] as const) {
                // oxlint-disable-next-line no-await-in-loop -- two methods, one fake
                const pending = await buildPendingImport(
                    api,
                    {
                        ...baseRequest,
                        deSourceId: operand ? `${DE_ID}.Coc00000001` : DE_ID,
                        outlierMethod: method,
                        completenessApproach: approach,
                        proxyOperandId: `${DE_ID}.Coc00000001`,
                    },
                    () => {}
                )
                const bundles = [
                    pending.outlier.metadata,
                    pending.consistency.metadata,
                    pending.completeness.metadata,
                ]
                const dataElements = bundles.flatMap(
                    (bundle) => bundle.dataElements || []
                )
                const outputs = bundles
                    .flatMap((bundle) => bundle.predictors || [])
                    .map((predictor) => predictor.output?.id)
                expect(outputs.length).toBeGreaterThanOrEqual(4)
                for (const output of outputs) {
                    const dataElement = dataElements.find(
                        (item) => item.id === output
                    )
                    expect(dataElement).toBeDefined()
                    expect(dataElement?.zeroIsSignificant).toBe(false)
                }
            }
        }
    )
})
