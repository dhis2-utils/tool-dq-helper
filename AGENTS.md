# Data Quality Configuration Tool - Agent Instructions

## Context

DHIS2 App Platform app (React 18, TypeScript, `@dhis2/ui`, `@dhis2/app-runtime`)
that helps system administrators configure metadata for data quality
monitoring: for a chosen data element it generates and imports the metadata
for three checks — **outliers**, **consistency** and **completeness** — and
records what it created in the `dqConfig` dataStore namespace.

New configurations use the **hybrid (V2) templates**: 1 outlier-threshold
predictor, 1 threshold data element and 5 `subExpression()` indicators per
data element (7 objects). Read `docs/hybrid-templates.md` before touching
`src/lib/templates.ts`: the guards, the factor-1 indicator type and the
`.aggregationType(MAX)` denominator are deliberate.

Migrated in 2026 from a vanilla-JS webpack tool, whose configurations used
up to 8 predictors and 8 data elements (the "legacy" templates, still in
`templates.ts`). The app must keep viewing, editing and removing them. The
dataStore format is shared by both: V2 entries are recognised by placeholder
keys ending in `_V2`. Don't change existing template text or `§PLACEHOLDER§`
keys without a migration plan — deletion checks that names and descriptions
still match the template.

## Architecture

```
src/
  App.tsx                 Providers (react-query, CssReset/CssVariables), hash router
  AppRoutes.tsx           TabBar navigation (Add new / Configuration / Instructions)
  components/             Shared UI (InitialiseGate, PreviewSection, modals, ...)
  pages/                  One component per tab
  hooks/                  useApi (engine wrapper), queries.ts (react-query), alerts
  lib/                    Framework-free domain logic:
    api.ts                Engine wrapper: get/post/put + error helpers
    templates.ts          Metadata templates (KEEP VERBATIM — see above)
    configure.ts          Placeholder substitution, conflict checking (Preview)
    importer.ts           Metadata import + group membership + dataStore save
    deletion.ts           Config removal + 3 safety checks before metadata deletion
    threshold.ts          Outlier-threshold (k) editing
    overview.ts           Configuration tab data assembly
    initialise.ts         First-run setup of groups + dataStore
    labels.ts             Placeholder → label maps
```

- **Reads** go through TanStack Query hooks in `src/hooks/queries.ts`.
- **Writes** (multi-step flows) are imperative functions in `src/lib/*`
  taking the `D2Api` wrapper; they are called from pages, which invalidate
  the relevant queries afterwards.
- All DHIS2 API calls go through `src/hooks/useApi.ts` → `src/lib/api.ts`
  (never raw `fetch`).

## Rules

- React 18 only; no Suspense-for-data, handle loading states explicitly.
- `@dhis2/ui` components only; CSS Modules with DHIS2 design tokens
  (`var(--spacers-dp16)` etc.) for layout.
- `i18n.t()` from `@dhis2/d2-i18n` for user-facing strings.
- 4-space indent, no semicolons (prettier config from `@dhis2/config-prettier`).
- Verify with `pnpm exec tsc --noEmit`, `pnpm exec eslint src`,
  `pnpm run build` before finishing.

## Build & Dev

- `pnpm install` — install dependencies
- `pnpm start --proxy <dhis2-url>` — dev server on port 3000 with auth proxy
- `pnpm run build` — production build; installable zip in `build/bundle/`
- `pnpm run lint` — eslint + prettier check

## Tests and docs

- Unit tests sit next to the code (`src/**/*.test.ts`); `live.test.ts` runs
  only with `LIVE_DHIS2` and `LIVE_AUTH` set.
- `e2e/run.sh` is the end-to-end suite (reference-tool-conventions
  TESTING.md, contract 1), Python + Playwright, driving the built app.
  `e2e/dq_ui.py` is the shared browser driver; `e2e/capture_screenshots.py`
  regenerates the user-doc screenshots.
- User documentation is in `docs/user/` (reference-tool-conventions DOCS.md).
  Copy UI labels from `i18n/en.pot`. Update it in the same change as any UI
  or template change.
- Follow github.com/dhis2-utils/reference-tool-conventions. Don't reference
  team-internal dev tooling in the repo (see its README).

## DHIS2 compatibility

- `minDHIS2Version: 2.41` (d2.config.js). The e2e suite runs on the last
  three majors. Multi-item `subExpression()` with `periodOffset` needs
  2.40.2+, so the templates themselves would work on late 2.40 patches.
- The app manages these named objects (find-or-create at initialisation):
  user group "DQ - DQ Config Admin", data element group
  "DQ - Data quality data elements", indicator group
  "DQ - Data quality indicators", and four "DQ - Data quality predictors"
  groups. Renaming them breaks ownership checks for existing installs.
