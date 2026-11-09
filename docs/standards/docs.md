# Docs standards

Last checked: 2026-11-05

## Sources

| Source                                                    | Version/edition                                                                 | URL                                                     | How currency was confirmed                                                                                                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fumapress docs: Fumadocs MDX adapter                      | Docs show 1.6.x; installed `fumapress` 1.5.0                                    | https://press.fumadocs.dev/docs/adapters/mdx            | npm registry: `latest` 1.6.2 (2026-10-19); 1.5.0 released 2026-09-27; no 2.x. Changelog entries after 1.5.0 (Spacious layout, chat UI, base URL path, language routing) touch nothing this app uses. |
| Fumapress docs: Link Validation plugin                    | Docs show 1.6.x; installed 1.5.0                                                | https://press.fumadocs.dev/docs/plugins/link-validation | Same as above; the `report` option dates from 2026-08-07, before 1.5.0.                                                                                                                              |
| Fumapress docs: Deployment and render mode                | Docs show 1.6.x; installed 1.5.0                                                | https://press.fumadocs.dev/docs/deployment              | Same as above.                                                                                                                                                                                       |
| Fumapress docs: Configurations                            | Docs show 1.6.x; installed 1.5.0                                                | https://press.fumadocs.dev/docs/config                  | Same as above.                                                                                                                                                                                       |
| Fumapress docs: Docs layout (`treeRoot`)                  | Docs show 1.6.x; installed 1.5.0                                                | https://press.fumadocs.dev/docs/layouts/docs            | Same as above; `treeRoot` dates from 2026-09-06, before 1.5.0.                                                                                                                                       |
| Fumapress v1 announcement                                 | v1                                                                              | https://press.fumadocs.dev/blog/fumapress-v1            | Official project blog; states Waku.js is an internal dependency from v1.                                                                                                                             |
| Fumadocs docs: Page slugs and page tree                   | Docs show 16.18; installed `fumadocs-core` 16.17.5, `@fumadocs/base-ui` 16.17.5 | https://fumadocs.dev/docs/page-conventions              | npm registry: `latest` 16.18.0 (2026-11-05); release notes for `fumadocs@16.18.0` list no deprecations or removals; no 17.x.                                                                         |
| Fumadocs docs: Markdown (tab groups, include, npm blocks) | Docs show 16.18; installed 16.17.5                                              | https://fumadocs.dev/docs/markdown                      | Same as above.                                                                                                                                                                                       |
| Fumadocs MDX docs: Include                                | Docs show 15.5; installed `fumadocs-mdx` 15.4.7                                 | https://fumadocs.dev/docs/mdx/include                   | npm registry: `latest` 15.5.0 (2026-11-05); release notes add macro aliases, `mdxPlugin()` and faster RSC builds, with no deprecations.                                                              |
| Fumadocs docs: Twoslash                                   | Docs show 4.0.4; installed `fumadocs-twoslash` 4.0.3                            | https://fumadocs.dev/docs/markdown/twoslash             | npm registry: `latest` 4.0.4 (2026-10-23); its release notes deprecate `createRehypeCode`, which this app does not import.                                                                           |
| npm registry: waku                                        | installed 1.0.0-rc.1                                                            | https://registry.npmjs.org/waku                         | `latest` is 1.0.0-rc.4: a release candidate, not a final release.                                                                                                                                    |
| Owner rule: writing voice                                 | Owner rule, always applies                                                      | `~/.omp/agent/rules/documentation-voice.md`             | Owner-maintained file.                                                                                                                                                                               |
| Owner rule: Building Great Sentences                      | Owner rule, always applies                                                      | `~/.omp/agent/rules/building-great-sentences.md`        | Owner-maintained file.                                                                                                                                                                               |
| Owner rule: package-manager choice                        | Owner rule, always applies                                                      | `~/.omp/agent/rules/package-manager-commands.md`        | Owner-maintained file.                                                                                                                                                                               |
| Owner rule: working rules (Writing)                       | Owner rule, always applies                                                      | `~/.omp/agent/rules/working-rules.md`                   | Owner-maintained file.                                                                                                                                                                               |
| Owner rule: marketingskills library                       | Owner rule, always applies                                                      | `~/.omp/agent/rules/marketing-copy.md`                  | Owner-maintained file.                                                                                                                                                                               |

## Checklist

### Pages and navigation

- Each docs page is an `.mdx` file under `apps/docs/content/docs/`; its path sets its URL (`errors/insufficient-funds.mdx` → `/docs/errors/insufficient-funds`). — https://fumadocs.dev/docs/page-conventions (16.x)
- Each page's frontmatter has `title` (required) and `description`. — https://press.fumadocs.dev/docs/adapters/mdx (1.x)
- Each new page is listed in its folder's `meta.json` `pages`; a page missing from a `pages` list is left out of the sidebar. — https://fumadocs.dev/docs/page-conventions#pages (16.x)
- Sidebar section labels in `meta.json` use the `---Label---` separator. — https://fumadocs.dev/docs/page-conventions#pages (16.x)
- A page URL appears only once in the page tree. — https://fumadocs.dev/docs/page-conventions#pages (16.x)
- A folder's `index.mdx` is the page its sidebar entry opens. — https://fumadocs.dev/docs/page-conventions#folder-index (16.x)
- `Tabs`, `Steps` and `Files` are imported in the MDX file or registered in `getMdxComponents`; only the Markdown elements, `Card`, `Cards` and `Callout` are registered by default. — https://press.fumadocs.dev/docs/adapters/mdx#mdx-components (1.x)

### Code in pages

- Code taken from the repo is pulled in with `<include>` from `apps/docs/snippets/`, with the path relative to the MDX file; never an untrusted path, since `<include>` can embed any local file. — https://fumadocs.dev/docs/mdx/include (15.x)
- Part of a snippet is shown with `<include>./file.ts#name</include>` and `//#region name` markers in the snippet. — https://fumadocs.dev/docs/mdx/include#codeblock (15.x)
- TypeScript examples of the public API use `ts twoslash` (or `<include meta='twoslash ...'>`); types resolve through the native TypeScript 7 compiler. — https://fumadocs.dev/docs/markdown/twoslash (fumadocs-twoslash 4.x)
- Alternative code blocks form a tab group with `tab="..."`; the first block carries `tab-group="<id>"` so the choice persists across pages. — https://fumadocs.dev/docs/markdown#tab-groups (16.x)
- Every install or run command is a four-tab group in the order npm, pnpm, yarn, bun, with `tab-group="senly-pm"` on the first block. — `~/.omp/agent/rules/package-manager-commands.md` (owner rule)

### Build and links

- The site builds with `mode: "static"`: no API routes, and plugins that need a server (OpenAPI proxy, AI, MCP, Feedback) fail the build. — https://press.fumadocs.dev/docs/deployment#static-mode (1.x)
- `linkValidationPlugin()` fails the build on a relative link that returns 404. It tracks only links rendered with `Link` from `fumapress/client`, not plain `<a>`. UNVERIFIED: whether MDX links rendered through `createRelativeLink` are tracked; the docs page does not say. — https://press.fumadocs.dev/docs/plugins/link-validation (1.x)
- App options live in `vite.config.ts` (the `press()` plugin) and `press.config.tsx`; Waku is internal to Fumapress from v1, so no Waku config file is added. — https://press.fumadocs.dev/blog/fumapress-v1 (v1)
- `waku` 1.0.0-rc.1 is a release candidate; Waku APIs are imported only from Fumapress server entries. — https://registry.npmjs.org/waku (1.0.0-rc.4 latest)
- The sidebar root is the `docs` folder, set with `createDocsLayoutPage({ treeRoot: "docs" })`. — https://press.fumadocs.dev/docs/layouts/docs#treeroot (1.x)

### Voice

- New copy is third person only: no "you", "your", "we" or "our". — `~/.omp/agent/rules/documentation-voice.md` (owner rule)
- Copy states what a feature does and stops: no how, no why, no internals, no "so that", "because" or "which means". — `~/.omp/agent/rules/documentation-voice.md` (owner rule)
- Copy never explains the mechanism (ports, localhost addresses, workers, pairing, shims, tokens); the command that starts the product is allowed. — `~/.omp/agent/rules/building-great-sentences.md` (owner rule)
- Headings are short feature names: sentence case, 2 to 5 words, no trailing period ("Customer records", "Webhook deliveries"). — `~/.omp/agent/rules/documentation-voice.md` (owner rule)
- A page's lede is one present-tense sentence: subject, verb, concrete objects. — `~/.omp/agent/rules/documentation-voice.md` (owner rule)
- Lists of points come in threes, each a parallel present-tense verb phrase on one line. — `~/.omp/agent/rules/documentation-voice.md` (owner rule)
- The brand name is not repeated: copy says "Studio", "the app", "the API Reference". — `~/.omp/agent/rules/documentation-voice.md` (owner rule)
- Every sentence names the concrete record, action, number or result; no "and more", "various", "powerful", "seamless". — `~/.omp/agent/rules/working-rules.md` (owner rule)
- Every claim matches the shipped product: each field, status, error code, default and limit on a page is checked against source or a run before merge. — `~/.omp/agent/rules/documentation-voice.md` (owner rule)
- Copy the owner wrote is not rewritten without asking. — `~/.omp/agent/rules/documentation-voice.md` (owner rule)
- Before writing copy, the writer reads the Building Great Sentences chapter summaries (lines 1–1100 of the extracted text). — `~/.omp/agent/rules/building-great-sentences.md` (owner rule)
- Before writing copy, the writer reads `.agents/product-marketing.md` and loads the `copywriting` or `copy-editing` skill; the owner's voice rules win where they differ. — `~/.omp/agent/rules/marketing-copy.md` (owner rule)
- Docs follow the Next.js, Drizzle, Vue and Tailwind docs as models. — `~/.omp/agent/rules/documentation-voice.md` (owner rule)

## Project decisions

- Framework: Fumapress 1.5.0 with Fumadocs MDX 15.4.7, `fumadocs-core` 16.17.5, `fumadocs-ui` aliased to `@fumadocs/base-ui` 16.17.5, Fumadocs Twoslash 4.0.3, Vite 8.3.4, React 19. — `apps/docs/package.json`, `bun.lock`
- Scripts: `dev` and `build` run `copy-studio-demo.ts`, then `generate-error-reference.ts`, then `generate-lifecycle-reference.ts`, then `fumapress dev` or `fumapress build`. — `apps/docs/package.json`
- Content collection: `defineDocs({ dir: "content" })` with `pageSchema`, `metaSchema`, `lastModified: true` and `includeProcessedMarkdown: true`. — `apps/docs/press.config.tsx`
- Plugins: `linkValidationPlugin()`, `flexsearchPlugin()` with breadcrumbs, a `senly-head` plugin, and `takumiPlugin()` for Open Graph images. — `apps/docs/press.config.tsx`
- Theme: light only (`forcedTheme: "light"`, theme switch off). — `apps/docs/press.config.tsx`
- Deploy: static output in `dist/public`, served by Cloudflare Workers static assets at `senly.app`. — `apps/docs/wrangler.jsonc`, `.github/workflows/deploy-docs.yml`
- Feature docs: one `.mdx` page per feature in `apps/docs/content/docs/` (`index`, `manual-setup`, `ui`, `cli`, `billing-periods`, `metering`, `webhooks`, `test-clocks`, `logging-and-errors`, `errors`, `telemetry`), ordered by `meta.json`. — `apps/docs/content/docs/meta.json`
- Marketing pages (`index`, `cli`, `studio`, `schema`, `ui`) are React pages, not MDX. — `apps/docs/src/pages/`
- API docs: no endpoint pages in `content/docs`. The API Reference is Studio's page built from the OpenAPI document; the docs site serves a demo copy at `/studio/reference/`, copied from `@senly/studio-demo` at build time. — `packages/senly/src/api/openapi/generate.ts`, `apps/docs/scripts/copy-studio-demo.ts`
- HTTP API errors (`ApiError`, the HTTP error body, `SENLY_BASE_ERROR_CODES`) are documented on the Logging and errors page. — `apps/docs/content/docs/logging-and-errors.mdx`
- Payment and refund error codes have one generated page each under `/docs/errors/`. — `apps/docs/scripts/error-reference.ts`
- The generator reads `DARAJA_ERROR_REGISTRY`, `DARAJA_ERROR_CODES` and `DARAJA_REVERSAL_ERROR_CODES` from `@senly/errors` source. — `apps/docs/scripts/error-reference.ts`
- Each code page holds: title = code; the message; a table of `code`, `type`, HTTP status and `url`; then "Action", "Customer message", "Agent block" and "Daraja result codes" sections. — `apps/docs/scripts/error-reference.ts`
- Codes are grouped by error type in a fixed order: Payment, Refund, Request, Authentication, Rate limit, Provider, Server; a code whose customer message equals `GENERIC_CUSTOMER_REFUND_MESSAGE` goes under Refund errors. — `apps/docs/scripts/error-reference.ts`
- Page slug = code with `_` replaced by `-`; the generator also writes `errors/index.mdx` and `errors/meta.json` with `---<Group>---` separators. — `apps/docs/scripts/error-reference.ts`
- `generate-error-reference.ts` deletes and rewrites `content/docs/errors/` on every `dev` and `build`; the folder is git-ignored, so error copy is changed in the registry, never in the MDX. — `apps/docs/scripts/generate-error-reference.ts`, `apps/docs/.gitignore`
- Each registry `url` is `https://senly.app/docs/errors/<slug>`. — `packages/errors/src/providers/daraja/registry.ts`
- A unit test checks one page per registry code, that every registry `url` resolves to a page, sidebar order, and each page's registry text. — `apps/docs/tests-unit/error-reference.test.ts`
- Resource status lifecycles have one generated page each under `/docs/lifecycles/<resource>`, built from the `lifecycles` registry in `@senly/machines` source: a lede naming every status a new record starts in (`graph().createdIn`) and the final statuses, then a status table (status, final, moves to) from `graph()`. Each move reads "`TARGET` when <description>" from the transition's xstate `description`; every registered transition carries one (`packages/machines/tests/registry.test.ts`). The registry holds every lifecycle whose status a caller reads through the API, keyed by its public resource noun; server-internal lifecycles (idempotency records, provider event records, STK initiation attempts, refund reversals, tunnels) stay out. The pages list no refusal codes, because routes also refuse with their own codes; hand-written resource pages document route errors. The generator iterates the registry, so a new registry entry gets a page with no generator change. — `apps/docs/scripts/lifecycle-reference.ts`, `packages/machines/src/registry.ts`
- `generate-lifecycle-reference.ts` deletes and rewrites `content/docs/lifecycles/` on every `dev` and `build`; the folder is git-ignored. A unit test checks one page per registry lifecycle, every status and move from `graph()`, and that each page resolves in the page tree. — `apps/docs/scripts/generate-lifecycle-reference.ts`, `apps/docs/tests-unit/lifecycle-reference.test.ts`
- Snippets in `apps/docs/snippets/` are type-checked by `tsc --noEmit -p tsconfig.snippets.json` (`strict`, `noUncheckedIndexedAccess`). — `apps/docs/tsconfig.snippets.json`
- Twoslash resolves `@/*` to `snippets/*` and provides `db.ts`, `auth.ts` and `billing.ts` as extra files. — `apps/docs/press.config.tsx`
- Snippet includes use `<include meta='twoslash title="src/<file>.ts"'>../../snippets/<file>.ts</include>`. — `apps/docs/content/docs/logging-and-errors.mdx`
- Package-manager groups use `bash tab="npm" tab-group="senly-pm"` followed by `pnpm`, `yarn`, `bun` blocks. — `apps/docs/content/docs/index.mdx`
- Unit tests for docs scripts live in `apps/docs/tests-unit/`; browser e2e specs live in `apps/docs/tests/*.e2e.ts`. — `apps/docs/package.json`

## Conflicts

- Fumadocs offers a `npm` code block that generates the other package managers (`remark-npm`); the owner rule and the repo use explicit four-block tab groups. The repo convention stays. — https://fumadocs.dev/docs/markdown#npm-commands vs `~/.omp/agent/rules/package-manager-commands.md`
- The owner's third-person rule conflicts with existing pages: 88 lines in `apps/docs/content/docs/*.mdx` use "you", "your", "we" or "our" (for example `cli.mdx`: "from your terminal"; `index.mdx`: "Add billing to your app"). The owner may have written them; not changed without asking.
- The owner's sentence-case rule conflicts with existing Title Case headings: `test-clocks.mdx` ("Turn On Test Clocks", "Create a Clock and a Customer", "Advance a Clock", "Test Phone Numbers", "Queue Outcomes", "Simulate a Paybill Payment"); `ui.mdx` ("Install the Package", "Import the Styles"). Not changed without asking.
- The owner's "never explain the mechanism" rule conflicts with the `test-clocks.mdx` lede: "goes through a simulated M-PESA that sends real callbacks to the app". Not changed without asking.
- The owner's "every claim matches the product" rule conflicts with the generated `errors/index.mdx` line "HTTP API codes ... are listed in Logging and errors": that section shows one code (`CUSTOMER_NOT_FOUND`) and the `SENLY_BASE_ERROR_CODES` import, not a list. — `apps/docs/scripts/error-reference.ts`, `apps/docs/content/docs/logging-and-errors.mdx`
- The marketing-copy rule requires `.agents/product-marketing.md`; the repo has no such file. A copy task drafts it with `skill://product-marketing` first.
- Fumapress and Fumadocs docs show newer minors (1.6.x, 16.18, 15.5) than installed (1.5.0, 16.17.5, 15.4.7). Rules here use only features dated before the installed release.
