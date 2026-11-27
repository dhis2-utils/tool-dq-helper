import { useDataEngine } from '@dhis2/app-runtime'
import { useMemo } from 'react'
import type { D2Api, DataEngine } from '@/lib/api'
import { createApi } from '@/lib/api'

export const useApi = (): D2Api => {
    const engine = useDataEngine()
    return useMemo(() => createApi(engine as unknown as DataEngine), [engine])
}
