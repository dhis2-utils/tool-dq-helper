// The preview needs a percentage (factor 100) and a factor-1 indicator type.
// A blank instance has neither: the preview must say so, not crash.
// configure.ts caches the type ids per module, so each test loads a fresh
// copy of the module.
import type * as Configure from './configure'
import type { PreviewRequest } from './configure'
import { fakeApi, fakeUids } from './testUtils'

const DE_ID = 'SrcDe000001'
const DS_ID = 'SrcDs000001'

const request: PreviewRequest = {
    deSourceId: DE_ID,
    dataSetId: DS_ID,
    ouLevelId: 'OuLevel0001',
    outlierMethod: 'modZ',
    threshold: '3.5',
    completenessApproach: 'standard',
    userGroupId: 'UserGrp0001',
}

const makeApi = (types: { percent: boolean; number: boolean }) =>
    fakeApi({
        onGet: (resource, params) => {
            if (resource === 'system/id') {
                return { codes: fakeUids(Number(params?.limit) || 1) }
            }
            if (resource === `dataElements/${DE_ID}`) {
                return { id: DE_ID, name: 'Cases', shortName: 'Cases' }
            }
            if (resource === `dataSets/${DS_ID}`) {
                return {
                    id: DS_ID,
                    name: 'DS',
                    shortName: 'DS',
                    periodType: 'Monthly',
                }
            }
            if (resource === 'indicatorTypes') {
                const factorOne = /factor:eq:1(?!\d)/.test(
                    String(params?.filter)
                )
                if (factorOne) {
                    return {
                        indicatorTypes: types.number
                            ? [{ id: 'IndTypeNum1', number: true }]
                            : [],
                    }
                }
                return {
                    indicatorTypes: types.percent
                        ? [{ id: 'IndType0001' }]
                        : [],
                }
            }
            if (resource === 'categoryOptionCombos') {
                return { categoryOptionCombos: [{ id: 'DefaultCoc1' }] }
            }
            return { [resource]: [] }
        },
    })

const freshConfigure = (): typeof Configure => {
    let loaded: typeof Configure | undefined
    jest.isolateModules(() => {
        // oxlint-disable-next-line typescript/no-require-imports -- isolateModules needs a synchronous require for a fresh module cache
        loaded = require('./configure')
    })
    return loaded as typeof Configure
}

describe('indicator types', () => {
    it('explains a missing percentage indicator type', async () => {
        const { buildPendingImport } = freshConfigure()
        const { api } = makeApi({ percent: false, number: false })
        await expect(
            buildPendingImport(api, request, () => {})
        ).rejects.toThrow('No indicator type with factor 100 found')
    })

    it('explains a missing factor-1 indicator type', async () => {
        const { buildPendingImport } = freshConfigure()
        const { api } = makeApi({ percent: true, number: false })
        await expect(
            buildPendingImport(api, request, () => {})
        ).rejects.toThrow('No indicator type with factor 1 found')
    })

    it('builds the preview when both types exist', async () => {
        const { buildPendingImport } = freshConfigure()
        const { api } = makeApi({ percent: true, number: true })
        const pending = await buildPendingImport(api, request, () => {})
        expect(pending.outlier.metadata.indicators).toHaveLength(3)
    })
})
