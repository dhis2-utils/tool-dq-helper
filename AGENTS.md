# Data Quality Configuration Tool - Agent Instructions

## Context

DHIS2 App Platform app (React 18, TypeScript, `@dhis2/ui`, `@dhis2/app-runtime`)
that helps system administrators configure metadata for data quality
monitoring: for a chosen data element it generates and imports the metadata
for three checks — **outliers**, **consistency** and **completeness** — and
records what it created in the `dqConfig` dataStore namespace.

New configurations use the **stored-flag ("v1.5") templates**
(`EXPR_VERSION` 3): per data element 4 predictors and 4 data elements
(threshold, value if outlier, reported in all / any of the last N periods)
and 5 indicators that count or sum the flags; 5/5/5 for the total of a
disaggregated data element (adds a "reported" flag). No `subExpression()`,
no period guard. Read `docs/developer/hybrid-templates.md` before touching
`src/lib/templates.ts`: `isNotNull(#{THR})` in the outlier generator,
`firstNonNull`, `DESCENDANTS`, explicit `zeroIsSignificant: false` on every
predictor output (unit-tested) and the factor-1 indicator type are
deliberate. 1.0.x/1.1.0 configurations are updated in place by
`src/lib/upgrade.ts`.

Migrated in 2026 from a vanilla-JS webpack tool, whose configurations used
up to 8 predictors and 8 data elements (the "legacy" templates, still in
`templates.ts`). The app must keep viewing, editing and removing them. The
dataStore format is shared by both: current entries are recognised by
placeholder keys ending in `_V2` (indicators, threshold); the flag objects
added in 1.2 use keys ending in `_V3`. Don't change existing template text or
`§PLACEHOLDER§` keys without a migration plan — deletion checks that names
and descriptions still match the template.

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
    upgrade.ts            Update of 1.0.x/1.1.0 configurations to the current layout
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
- Formatting and linting: Ultracite (Oxfmt + Oxlint) over the DHIS2 house
  style; see "DHIS2 house style" at the end of this file.
- Verify with `pnpm run lint`, `pnpm exec tsc --noEmit`, `pnpm test` and
  `pnpm run build` before finishing.

## Build & Dev

- `pnpm install` — install dependencies
- `pnpm start --proxy <dhis2-url>` — dev server on port 3000 with auth proxy
- `pnpm run build` — production build; installable zip in `build/bundle/`
- `pnpm run lint` — Ultracite check (Oxlint + Oxfmt)

## Tests and docs

- Unit tests sit next to the code (`src/**/*.test.ts`); `live.test.ts` runs
  only with `LIVE_DHIS2` and `LIVE_AUTH` set, on an instance seeded with
  `scripts/live-test/fixture.py`.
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
  three majors. 1.2.0 was tested on 2.41.11, 2.42.7.1 and 2.43.3
  (PostgreSQL) and on 2.43.3 with Doris.
- DHIS2 2.43.0 to at least 2.43.3: multi-predictor runs stop after the
  first predictor that writes values ("no Session"; job ends COMPLETED),
  DHIS2-22657 (open; `session.clear()` in
  `HibernateDataEntryStore.upsertValues`). v41 and v42 are not affected.
  The docs tell users to schedule one predictor per job on 2.43; the app
  adds one sentence on 2.43 only (`serverVersion.minor === 43`) to the
  scheduling notice and the Instructions tab. DHIS2-21966 (SELECTED) is fixed in 2.43.3
  (dhis2-core #26267); the tool uses `DESCENDANTS` anyway.
- The app manages these named objects (find-or-create at initialisation):
  user group "DQ - DQ Config Admin", data element group
  "DQ - Data quality data elements", indicator group
  "DQ - Data quality indicators", and five "DQ - Data quality predictors"
  groups: "(all)", "(thresholds)", "(flags)" (1.2; created by
  `migrateBaseConfig` on older installs), and "(analysis)" and
  "(consistency)", which hold pre-1.0 predictors only. Renaming them breaks
  ownership checks for existing installs.

# Ultracite Code Standards

This project uses **Ultracite**, a zero-config preset that enforces strict code quality standards through automated formatting and linting.

## Quick Reference

- **Format code**: `pnpm exec ultracite fix`
- **Check for issues**: `pnpm exec ultracite check`
- **Diagnose setup**: `pnpm exec ultracite doctor`

Oxlint + Oxfmt (the underlying engine) provides robust linting and formatting. Most issues are automatically fixable.

---

## Core Principles

Write code that is **accessible, performant, type-safe, and maintainable**. Focus on clarity and explicit intent over brevity.

### Type Safety & Explicitness

- Use explicit types for function parameters and return values when they enhance clarity
- Prefer `unknown` over `any` when the type is genuinely unknown
- Use const assertions (`as const`) for immutable values and literal types
- Leverage TypeScript's type narrowing instead of type assertions
- Use meaningful variable names instead of magic numbers - extract constants with descriptive names

### Modern JavaScript/TypeScript

- Use arrow functions for callbacks and short functions
- Prefer `for...of` loops over `.forEach()` and indexed `for` loops
- Use optional chaining (`?.`) and nullish coalescing (`??`) for safer property access
- Prefer template literals over string concatenation
- Use destructuring for object and array assignments
- Use `const` by default, `let` only when reassignment is needed, never `var`

### Async & Promises

- Always `await` promises in async functions - don't forget to use the return value
- Use `async/await` syntax instead of promise chains for better readability
- Handle errors appropriately in async code with try-catch blocks
- Don't use async functions as Promise executors

### React & JSX

- Use function components over class components
- Call hooks at the top level only, never conditionally
- Specify all dependencies in hook dependency arrays correctly
- Use the `key` prop for elements in iterables (prefer unique IDs over array indices)
- Nest children between opening and closing tags instead of passing as props
- Don't define components inside other components
- Use semantic HTML and ARIA attributes for accessibility:
    - Provide meaningful alt text for images
    - Use proper heading hierarchy
    - Add labels for form inputs
    - Include keyboard event handlers alongside mouse events
    - Use semantic elements (`<button>`, `<nav>`, etc.) instead of divs with roles

### Error Handling & Debugging

- Remove `console.log`, `debugger`, and `alert` statements from production code
- Throw `Error` objects with descriptive messages, not strings or other values
- Use `try-catch` blocks meaningfully - don't catch errors just to rethrow them
- Prefer early returns over nested conditionals for error cases

### Code Organization

- Keep functions focused and under reasonable cognitive complexity limits
- Extract complex conditions into well-named boolean variables
- Use early returns to reduce nesting
- Prefer simple conditionals over nested ternary operators
- Group related code together and separate concerns
- Avoid import cycles; move shared code into a module both sides import

### Security

- Add `rel="noopener noreferrer"` when using `target="_blank"` on links
- Avoid `dangerouslySetInnerHTML` unless absolutely necessary
- Don't use `eval()` or assign directly to `document.cookie`
- Validate and sanitize user input

### Performance

- Avoid spread syntax in accumulators within loops
- Use top-level regex literals instead of creating them in loops
- Prefer specific imports over namespace imports
- Avoid barrel files (index files that re-export everything)
- Use proper image components (e.g., Next.js `<Image>`) over `<img>` tags

### Framework-Specific Guidance

**Next.js:**

- Use Next.js `<Image>` component for images
- Use `next/head` or App Router metadata API for head elements
- Use Server Components for async data fetching instead of async Client Components

**React 19+:**

- Use ref as a prop instead of `React.forwardRef`

**Solid/Svelte/Vue/Qwik:**

- Use `class` and `for` attributes (not `className` or `htmlFor`)

---

## Testing

- Write assertions inside `it()` or `test()` blocks
- Avoid done callbacks in async tests - use async/await instead
- Don't use `.only` or `.skip` in committed code
- Keep test suites reasonably flat - avoid excessive `describe` nesting

## When Oxlint + Oxfmt Can't Help

Oxlint + Oxfmt will catch most mechanical issues automatically. Focus your attention on:

1. **Business logic correctness** - Oxlint + Oxfmt can't validate your algorithms
2. **Meaningful naming** - Use descriptive names for functions, variables, and types
3. **Architecture decisions** - Component structure, data flow, and API design
4. **Edge cases** - Handle boundary conditions and error states
5. **User experience** - Accessibility, performance, and usability considerations
6. **Documentation** - Add comments for complex logic, but prefer self-documenting code

---

Most formatting and common issues are automatically fixed by Oxlint + Oxfmt. Run `pnpm exec ultracite fix` before committing to ensure compliance.

## DHIS2 house style

Ultracite complements the DHIS2 house style; it does not replace it. Where the two disagree, DHIS2 wins:

- **Formatting:** `oxfmt.config.mts` spreads `@dhis2/config-prettier` over Ultracite's Oxfmt preset, so DHIS2's options (4 spaces, no semicolons, single quotes) take precedence. Oxfmt's `sortImports` reproduces the DHIS2 `import/order` rule. The output is identical to Prettier with the DHIS2 config.
- **Linting:** `oxlint.config.mts` restates the rules of `@dhis2/config-eslint` 0.4.0 by hand, because Oxlint cannot load an ESLint config.
- **Which Ultracite rules are on:** only rules that catch real bugs or stop an agent from hiding a problem. Style-preference rules are turned off in `oxlint.config.mts`, with the reason next to each. Do not turn a rule off to make the check pass; fix the code, or, where the flagged code is deliberate, put a disable comment on that line that says why: `// oxlint-disable-next-line <rule> -- <reason>`.
- **After every edit**, a Claude Code hook (`.claude/hooks/ultracite-fix.sh`) runs `ultracite fix` on the edited file and reports what it could not fix. Fix what it reports before moving on.

**Before every release (at least):** check whether `@dhis2/config-prettier` or `@dhis2/config-eslint` has a newer version (`pnpm outdated @dhis2/config-prettier`, `npm view @dhis2/config-eslint version`). If the ESLint config changed, update the restated rules in `oxlint.config.mts`, and the version noted there and here.
