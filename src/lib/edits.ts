// Edit times that the app records in a configuration. The deletion safety
// gate accepts metadata whose lastUpdated is close to one of them: an
// object edited by the app is still "ours", one edited elsewhere is not.
// Several app edits can touch different objects (a threshold edit changes
// the predictor, an expression update changes the indicators), so every
// edit time is kept, not only the last one.
import type { PlaceholderConfig } from './types'

/** Record an app edit; `lastUpdated` comes from the server clock. */
export const recordEdit = (
    config: PlaceholderConfig,
    lastUpdated: string
): void => {
    const previous = config.editedAt
    if (previous) {
        const history = config.editHistory
            ? `${config.editHistory},${previous}`
            : previous
        config.editHistory = history
    }
    config.editedAt = lastUpdated
}

/** Every recorded app edit time of a configuration. */
export const editTimes = (config: PlaceholderConfig | undefined): string[] => {
    if (!config) {
        return []
    }
    const history = config.editHistory
        ? (config.editHistory as string).split(',')
        : []
    return [...history, ...(config.editedAt ? [config.editedAt as string] : [])]
}
