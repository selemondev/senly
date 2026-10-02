# Studio detail pages — Design

**Status:** Approved (2026-10-02)
**Branch:** `feat/studio-detail-pages` (from `dev` @ `2805db41`)
**Governing rules:** Laws of UX (lawsofux.com) and `.omp/rules/interface-craft.md` (cited as §N). The lists spec `docs/superpowers/specs/2026-10-01-studio-fuller-tables-design.md` (cited as "lists spec") stays in force: 36px compact rows, `TimeCell`, `StatusBadge` tones, `DomainColumn` priorities and its copy rules.

Paths below are relative to `packages/studio/ui/src/` unless they start with `packages/` or `apps/`.

## Goals

1. All 13 detail pages share one frame: one header layout, one field grid, one card order, one actions model, one skeleton, one error state. The pages are customers, subscriptions, invoices, checkout sessions, payment intents, transactions, products, prices, discounts, meters, events, webhook endpoints and webhook deliveries.
2. The key facts are in the header, and the lane fields the pages drop today are shown.
3. Related and child tables never hide columns behind a sideways scroll at 768 and below. They use the lists' column model.
4. Destructive actions stop being the loudest control on the page.
5. Every correctness bug the six detail audits found is fixed (§7).

## Baseline (measured 2026-10-01, fixture data, `localhost:4400`, viewport height 900)

| What                                                               | Measured                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header families                                                    | Two. Customers, subscriptions, invoices, checkout sessions, products, prices, discounts and meters use a two-row header (h1, then a meta row). Payment intents, transactions, events, webhooks and webhook deliveries put h1 · status · IdChip on one row.                                                                                                                                                              |
| Distance from `.domain-detail` top to the first card, 1440         | 105–109px on two-row pages, 76–80px on one-row pages. Identical in light and dark.                                                                                                                                                                                                                                                                                                                                      |
| h1 y drift                                                         | h1 y = 109 when header actions share its row (28px buttons centre a 24px h1), 107 otherwise. Meta row y = 140 vs 136.                                                                                                                                                                                                                                                                                                   |
| h1 styles                                                          | 5 classes: `__title`, `__amount`, `events-detail__type`, `webhook-endpoint__host`, visually hidden (deliveries, `webhook-deliveries/detail.tsx:210-212`). The price h1 is money but not tabular (`prices/detail.tsx:289`).                                                                                                                                                                                              |
| h1 `tabIndex=-1`                                                   | Only subscriptions, invoices, checkout sessions and meters.                                                                                                                                                                                                                                                                                                                                                             |
| Gap between cards                                                  | 14px (`domain.css:429-433`), on all 13 pages, both themes, all widths. The gap inside a card is 16px (Card `row-gap`, `packages/ui/src/components/card.css:5`). Field grid gap 14px, label→value 3px.                                                                                                                                                                                                                   |
| Field component                                                    | 13 local `Field` copies with 4 APIs: `customers/detail.tsx:220-232` (no value wrapper); `checkout-sessions:88-100`, `discounts:112-124`, `invoices:111-123`, `meters:78-90`, `prices:72-84`, `subscriptions:128-140`, `webhooks:38-50` (value span); `payment-intents:53-76`, `transactions:52-75`, `webhook-deliveries:57-83`, `products:155-175` (`id` prop); `events:40-70` (`mono` and `id`).                       |
| Field tracks, 1440                                                 | `repeat(auto-fit, minmax(190px, 1fr))` (`domain.css:688-692`). 5 tracks at 223px on most cards. Collapsed by `auto-fit`: customers facts 4 @ 279; subscription 3 @ 372 (active) or 5 @ 223 (canceled); price → Product 3 @ 372; discount → Applies to 3 @ 372; checkout → Payment intent 2 @ 558.                                                                                                                       |
| Label → value offset                                               | 21px everywhere, except customers: 18px for plain spans and 21px for links (`domain-field__link` `padding-block: 3px`, `domain.css:763-771`).                                                                                                                                                                                                                                                                           |
| Empty values                                                       | Muted `—` (rgb 95,95,111 light) on customers and the products `ListField`; foreground `—` (rgb 19,19,22 light / 246,246,247 dark) on invoices, payment intents, products, prices, meters, events and deliveries.                                                                                                                                                                                                        |
| Filled red buttons outside dialogs                                 | Delete on customers (`customers/detail.tsx:432-445`), products (`products/detail.tsx:555-567`) and discounts (`discounts/detail.tsx:344-354`).                                                                                                                                                                                                                                                                          |
| Actions placement                                                  | Header on 8 pages; inside the first card on subscriptions (`subscriptions/detail.tsx:513-552`) and checkout (`checkout-sessions/detail.tsx:404-428`); in the title row on deliveries (`webhook-deliveries/detail.tsx:216-221`, at x 668, 648px from the trailing edge).                                                                                                                                                 |
| Header height at 320                                               | 109px (meters) to 237px (customers, Delete wraps alone to y 171).                                                                                                                                                                                                                                                                                                                                                       |
| Skeletons                                                          | 3 shapes: full frame (customers `:346-379`); heading + one 1144×320 block (subscriptions, invoices, checkout, prices, products, discounts, meters); block only (payment intents, transactions, events, webhooks, deliveries). The heading skeleton is 37px against a 53px real heading (16px jump); block-only inserts the title row on load (34–38px jump). `aria-busy` is missing on events, webhooks and deliveries. |
| Bad id                                                             | All 13 render `DomainErrorPanel` (`customers/errors.tsx:148-199`) with `role="alert"`. No h1 exists; `document.title` stays "cus_does…xist · Customers · Senly Studio"; two links lead to the same list.                                                                                                                                                                                                                |
| `document.title`                                                   | `{shortId} · {nav label} · Senly Studio` on all 13 (`nav.ts:296-326`). Checkout is titled "Checkout", meters "Usage".                                                                                                                                                                                                                                                                                                   |
| Focus after navigation                                             | `MAIN#main` on all 13 (`shell/root-layout.tsx:534-548`).                                                                                                                                                                                                                                                                                                                                                                |
| Related-table hidden overflow at 768 (`scrollWidth − clientWidth`) | customers 50–171 (Felix PI card 171); invoice Lines 314 (draft) / 263 (past due), and 58 / 7 at 1024; payment intent Transactions 73, Refunds 210, Timeline 110; product Prices 229, Timeline 55; price Timeline 25; discount Timeline 56; meter Recent events 158. Related containers are 1102px wide at 1440, 686 at 1024, 430 at 768, 254 at 320.                                                                    |
| Related-table cause                                                | No `data-priority` and no container query on related tables (the hiding exists only for `.domain-rows__table`, `domain.css:295-305`); every cell is `nowrap` (`domain.css:875-877`); the scroll container has no `tabindex`.                                                                                                                                                                                            |
| Related counts                                                     | `rows.length` of a list the lane caps at 10 (`CUSTOMER_DETAIL_RELATED_LIMIT`, `DETAIL_RELATED_LIMIT`, `packages/studio/src/lanes/domain/contract.ts:38,48`). No "View all" except meters (`meters/detail.tsx:314-323`).                                                                                                                                                                                                 |
| Raw JSON                                                           | Inside the facts card on 6 pages; its own card on events and deliveries; a collapsible `MetadataBlock` only on customers (`customers/detail.tsx:178-219`). The payment intent Details card is 611px (succeeded) to 758px (failed) at 1440 and 1210px at 320; Transactions starts at y 880 / 1077.                                                                                                                       |
| Contrast (light / dark)                                            | field label 6.26 / 6.87; stamp and back link 5.85 / 7.42; positive badge 5.16 / 7.84; negative 5.16 / 6.16; warning 5.22 / 7.79; neutral 4.94 / 5.93; Delete button text 5.29 / 5.20. All pass 4.5.                                                                                                                                                                                                                     |
| Page overflow                                                      | 0 on every page at 320, 768, 1024 and 1440, both themes.                                                                                                                                                                                                                                                                                                                                                                |

## Laws applied

| Law                              | Decision it drives                                                                                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Jakob's Law                      | One header for all 13 pages (Stripe: identity or amount, status, then meta); actions always at the header's trailing edge; back links return to the filtered list. |
| Serial Position Effect           | Key figure and status lead the header; Details first, raw JSON last; Created in the header meta.                                                                   |
| Von Restorff Effect              | One filled primary at most; destructive actions move into a menu; red appears only on a confirm button; a failure reason sits under the h1.                        |
| Hick's Law                       | At most 1 primary and 2 visible secondary actions; the rest behind ⋯. Retry only where it applies.                                                                 |
| Fitts's Law                      | Actions stay in one place per page; invoice line actions stay pinned (sticky last column).                                                                         |
| Law of Common Region / Proximity | Gap between cards (24/32px) is at least 2× the gap inside a card (16px); a delivery's Error sits inside its field grid.                                            |
| Law of Similarity                | One `Field`, one `RelatedCard`, one `JsonCard`, one skeleton; status words in `StatusBadge` everywhere.                                                            |
| Doherty Threshold                | `DetailSkeleton` mirrors the loaded slots, so the page does not jump when the read lands.                                                                          |
| Tesler's Law                     | The lane computes the subscription total; "View all" opens the already-filtered list.                                                                              |
| Cognitive Load / Miller's Law    | Null values read as one muted "—"; inapplicable fields are hidden; Created appears once.                                                                           |
| Aesthetic-Usability Effect       | The h1 never shifts between pages; field columns line up across cards.                                                                                             |

## 1. Shared layout

### 1.1 Files

| File                                       | Holds                                                                                                                                                                                                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `components/detail-page.tsx` (new)         | `DetailPage`, `DetailHeader`, `DetailBackLink`, `DetailStamp`, `CreatedStamp`, `DetailSkeleton`, `DetailError`, `useDocumentTitle`                                                                                           |
| `components/detail-fields.tsx` (new)       | `FieldGrid`, `Field`, `FieldGroup`, `timeValue`                                                                                                                                                                              |
| `components/detail-actions.tsx` (new)      | `DetailActions`, `DetailAction`, `DetailMenuItem`                                                                                                                                                                            |
| `components/json-card.tsx` (new)           | `JsonCard`                                                                                                                                                                                                                   |
| `components/related-cards.tsx` (rewritten) | `RelatedCard`, `RelatedTable`, `PaymentIntentsCard`, `TimelineCard`                                                                                                                                                          |
| `components/domain-columns.ts`             | `DomainColumn` gains `hideHeader?: boolean`: the header text becomes visually hidden (row-action columns)                                                                                                                    |
| `lib/detail-copy.ts` (new)                 | pure helpers: `relatedCountLabel`, `relatedCapNote`, `detailDocumentTitle`, `jsonText`, `jsonLineCount`, `orderMenuItems`, `disabledActionLabel`, `reasonSentence`, `physicalId`, `READ_ONLY_REASON`, `JSON_COLLAPSED_LINES` |
| `lib/domain-labels.ts`                     | adds `LEDGER_ACCOUNT_LABELS`, `ledgerAccountLabel`, `LEDGER_SOURCE_LABELS`, `REFUND_REASON_LABELS`, `refundReasonLabel`                                                                                                      |
| `routes/customers/errors.tsx`              | `DomainErrorPanel` gains `headingLevel` and `showBack`; new `isRecordNotFound`                                                                                                                                               |
| `shell/root-layout.tsx`                    | title set in a layout effect; route focus lands on `[data-landing]` when present                                                                                                                                             |
| `routes/domain.css`                        | the tokens in §1.8                                                                                                                                                                                                           |

### 1.2 `DetailHeader`

```
[← Back link]                                   (24px, 8px below it)
[h1 · StatusBadge(s)]  ···················  [actions]   row 1, min-height 28px
[meta item · meta item · … · IdChip]                   row 2, min-height 24px, 5px below row 1
```

- **Row 1:** the h1, then status badge(s), then the actions at the trailing edge (`margin-left: auto`). On a narrow container the actions wrap under the title and stay at the trailing edge.
- **h1:** `tabIndex={-1}`, `data-landing`, and a `ref` the page owns (`headingRef`), so write dialogs can return focus to it. `kind="money"` adds `font-variant-numeric: tabular-nums`. The type is the current `.domain-detail__title`: `--senly-text-lg`, weight 600, `text-wrap: balance`.
- **Row 2 (meta):** muted `--senly-text-sm` items in a wrapping flex row (gap 10px). The order is: secondary identity, then one "Created {date}" stamp (`<TimeCell format="date" prefix="Created">`, whose title is `listTimeTitle`), then page-specific facts (§4), then the `IdChip` last. The words "Customer since" go away.
- **Height:** `.domain-detail__head { min-height: 28px }` and `.domain-detail__meta { min-height: 24px }`, so the h1 y and the first card y do not depend on whether a page has actions.
- **Header group:** the back link and both rows sit in `.domain-detail__header` (column, gap 8px). The page then spaces groups with `.domain-detail`'s own gap.
- **Focus landing:** on mount, if `document.activeElement` is `#main`, the h1 takes focus with `preventScroll`. The shell's route-change focus targets `main [data-landing]` first and falls back to `<main>`.
- **Back link:** `DetailBackLink = createLink(BackAnchor)` (TanStack `createLink`). `BackAnchor` renders `.domain-detail__back` with the `ArrowLeft` icon and runs `useBackToList()` before the router's own click handler. Every page uses it, which fixes webhooks and deliveries (F9).

### 1.3 `DetailPage`, `DetailSkeleton`, `DetailError`, title

- `DetailPage({ title, section, children })` renders `<div className="domain-detail">` and calls `useDocumentTitle(title, section)`.
- **Title:** `detailDocumentTitle({ label, section })` gives `"{label} · {section} · Senly Studio"`. `section` is the back link's list name, so the tab and the back link agree ("Checkout sessions", "Meters", "Deliveries"). Per-page labels are in §4.
- **Title order:** the shell sets its path title in a `useLayoutEffect`. Layout effects all run before passive effects, so the detail's `useEffect` title always lands last.
- **`DetailSkeleton({ back, cards })`** has `aria-busy="true"`. It renders the real back link; row 1 as a 220×20 bar in a 28px-min head; row 2 as a 232×12 bar in a 24px-min meta; then one Card per slot:
  - `{ kind: "fields", title, count }`: the title, then a `FieldGrid` of `count` label + 176×12 bars;
  - `{ kind: "table", title, rows }`: the title, then `rows` bars of 24px with a 12px gap (a 36px pitch, like a compact row);
  - `{ kind: "json", title }`: the title, then a 120px bar.
- **`DetailError({ back, section, error, onRetry })`** renders the header group with the back link, then `DomainErrorPanel` with `headingLevel={1}` (an h1 with `tabIndex={-1}` and `data-landing`) and `showBack={false}`.
  - "Try again" shows only when the error is not a not-found.
  - When `isRecordNotFound(error)` (a `DomainLaneError` whose code starts with `unknown_`), the title is `"Not found · {section} · Senly Studio"`.

### 1.4 `FieldGrid` / `Field`

```ts
type FieldProps = {
	label: string;
	value: ReactNode | null; // null, undefined or "" → muted "—"
	mono?: boolean; // ids, keys, URLs: mono 12px, translate="no"
	truncate?: boolean; // one line, ellipsis; pass `title` with the full value
	title?: string;
	span?: "full"; // grid-column: 1 / -1
	hideWhenNull?: boolean; // lifecycle stamps and inapplicable facts
};
```

- `FieldGrid` is `<div className="domain-fields">`: `grid-template-columns: repeat(auto-fill, minmax(190px, 1fr))`, `gap: 16px`. `auto-fill` keeps empty tracks, so every card on a page shares the same column x positions. At 1440 that is 5 columns (each ≈207px in a 1102px card), at 1024 3, at 768 2, and at 320 1.
- `Field` always wraps the value in `.domain-field__value` (`display: block; padding-block: 3px`). A `.domain-field__link` inside it keeps its 24px hit area with `padding-block: 3px; margin-block: -3px`. Plain and linked values therefore start at the same y (label → value text 6px).
- An empty value renders `<span class="domain-field__value domain-field__value--empty">—</span>`, muted in both themes.
- Timestamps use `timeValue(iso)`, which renders `<TimeCell iso>` or `null`. That fixes raw-ISO titles (I6) and the two-format mismatch on events.
- `FieldGroup({ title, children })` renders an `h3.domain-card__subtitle` and a `FieldGrid`. The subtitle has `margin-block-start: 16px` (16 + the card's 16 = 32 ≥ 2 × 16), is in the foreground colour at weight 500, and sits 6px above its grid.
- `.domain-field__link` gets a resting underline: `text-decoration: underline; text-decoration-color: var(--senly-color-border); text-underline-offset: 2px`. On hover the decoration takes `currentColor`.
- Labels use "ID", never "id", and drop "at" ("Completed", not "Completed at").
- The facts card is titled **"Details"** on every page.

### 1.5 Card order

Details → primary child table (Lines / Items / Prices / Ledger / Tiers) → related cards → Timeline → `JsonCard` last. Per-page exceptions are named in §4 (price Tiers first; meter usage tool after its related cards).

### 1.6 `RelatedCard` / `RelatedTable`

```ts
type RelatedCardProps<T extends { id: string }> = {
	title: string; // also the table's aria-label
	columns: ReadonlyArray<DomainColumn<T>>;
	rows: ReadonlyArray<T>;
	empty: string; // full sentence, e.g. "No invoices for this customer yet."
	limit?: number; // the lane's cap (DETAIL_RELATED_LIMIT); omit when uncapped
	total?: number | null; // a known total; null when the lane has none
	viewAll?: ReactElement; // a <Link> to the filtered list, shown when capped
	actions?: ReactNode; // trailing card-head controls ("Add line", "Create price")
	summary?: ReactNode; // one muted line under the head
	footer?: ReactNode; // under the table (totals, "Show archived")
	stickyLastColumn?: boolean;
};
```

- The head is the `h2.domain-card__title`, then a secondary count `Badge` showing `relatedCountLabel({ shown, limit, total })`: the total when known, `"{limit}+"` when the list is full and the total unknown, otherwise the row count. `actions` sit at the trailing edge.
- An empty list shows `p.domain-related__empty` with the `empty` sentence and no table.
- **Table:** `RelatedTable` renders `Table className="domain-related-table" density="compact"`. Every `th`/`td` carries `data-priority`. Classes come from the lists model (`cellClassName`, `headerClassName`), so money and count columns align right and ids are mono.
- **Priority hiding:** `.domain-card .senly-table__container` gets `container-type: inline-size`.
  - `@container (width < 56rem)` hides `.domain-related-table [data-priority="3"]`.
  - `@container (width < 40rem)` hides `[data-priority="2"]`.
  - At 1440 (1102px) everything shows. At 1024 (686px) P3 hides. At 768 (430px) and 320 only P1 shows.
- **Scroll region:** a `ResizeObserver` on the table's container. While `scrollWidth > clientWidth`, the container gets `tabIndex=0`, `role="region"` and `aria-label={title}`, plus a 2px `--senly-color-ring` focus ring. When it fits, all three are removed.
- **Identity link:** the identity link in the first column is in the foreground colour (`.domain-related-table td:first-child .domain-row-link`). Today's muted 6.26:1 secondary-link look stays for secondary id cells.
- **Cap note:** `relatedCapNote` returns `"Showing newest {shown} of {total}"` when the total is known, or `"Showing newest {shown}"` when it is not. It shows only when the list is capped (`total > shown`, or `total` unknown and `shown ≥ limit`). It renders under the table as `.domain-related__cap`, followed by `·` and `viewAll` (visible text "View all", `aria-label="View all {title in lower case}"`).
- **"View all" targets.** A link appears only where the list already shows that filter:

  | From                | Link                                                                                      |
  | ------------------- | ----------------------------------------------------------------------------------------- |
  | customer            | `/subscriptions`, `/invoices`, `/payment-intents` and `/transactions` with `customer: id` |
  | any Timeline        | `/events` with `objectType` and `objectId: physicalId(id)`                                |
  | product Prices      | `/prices` with `product: id`                                                              |
  | meter Recent events | the existing `/usage-events` link                                                         |

- **`PaymentIntentsCard`** keeps `{ intents, record }` and adds optional `limit`, `viewAll`. Its rows are `RelatedPaymentIntent = { id; status: string; amount; currency; createdAt; failureMessage?: string | null }`, so customer rows (status as `string`) fit too. Columns:

  | id        | Header         | Kind     | P   | Cell                                                                                    |
  | --------- | -------------- | -------- | --- | --------------------------------------------------------------------------------------- |
  | `id`      | Payment intent | id       | 1   | `.domain-row-link` to `/payment-intents/$id`, `shortId`, title the full id              |
  | `status`  | Status         | status   | 1   | `StatusBadge tone={statusTone}` with `paymentIntentStatusLabel`; title `failureMessage` |
  | `amount`  | Amount         | money    | 1   | `formatMoney`                                                                           |
  | `created` | Created        | datetime | 2   | `TimeCell`                                                                              |

  Empty: `"No payment intents for this {record} yet."`

- **`TimelineCard`** keeps `{ events, record }` and adds optional `viewAll`. Its columns follow lists spec §3.11:

  | id         | Header          | Kind     | P   | Cell                                                                      |
  | ---------- | --------------- | -------- | --- | ------------------------------------------------------------------------- |
  | `type`     | Event type      | id       | 1   | `.domain-row-link` to `/events/$id`, text `event.type`, title the full id |
  | `delivery` | Delivery        | status   | 2   | `DeliveryStatusBadge` of `lastDeliveryStatus`; "—" when null              |
  | `failed`   | Failed attempts | count    | 3   | negative `StatusBadge` when > 0, otherwise a muted "0"                    |
  | `created`  | Created         | datetime | 1   | `TimeCell`                                                                |

  Empty: `"No events reference this {record} yet."`

### 1.7 `JsonCard`

```ts
type JsonCardProps = {
	title: string; // "Metadata", "Payload", "Raw data"
	sections: ReadonlyArray<{ label: string; value: unknown }>;
};
```

- Each section passes through `jsonText(value)`:
  - `null`, `undefined`, `""`, `{}` and `[]` give `null`, and the section is skipped;
  - a string that parses as JSON is pretty-printed with 2-space indent;
  - any other string is kept verbatim;
  - objects are `JSON.stringify(value, null, 2)`.
- When every section is `null`, the card renders nothing.
- A section is a head (label, then Copy and Expand ghost `xs` buttons), then `pre.domain-json > JsonCode`.
  - `pre-wrap` and `overflow-wrap: anywhere`, so there is no horizontal scroll.
  - Past `JSON_COLLAPSED_LINES = 12` lines it is collapsed: `max-height: calc(12lh + 20px); overflow: hidden`.
  - The Expand button reads `"Show all {n} lines"` and, once expanded, `"Show fewer lines"`, with `aria-expanded`. A section of ≤12 lines has no Expand button.
  - Copy uses `useCopy` and `CopyIcon` (`routes/customers/copy.tsx`), with `aria-label="Copy {label}"` and a visually hidden `role="status"` reading "Copied {label}".
- The card title is the single section's label when there is one section. With several (payment intent, transaction, delivery), the card is titled "Raw data" and each section keeps its label.

### 1.8 CSS tokens (`routes/domain.css`)

| Selector                                                                    | Value                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.domain-detail`                                                            | `gap: 24px`; `@media (min-width: 40rem) { gap: 32px }` (was 14px)                                                                                                                                                                                                                                                                                  |
| `.domain-detail__header` (new)                                              | `display: flex; flex-direction: column; gap: 8px; min-width: 0`                                                                                                                                                                                                                                                                                    |
| `.domain-detail__head`                                                      | add `min-height: 28px`                                                                                                                                                                                                                                                                                                                             |
| `.domain-detail__title-row` (new)                                           | `display: flex; align-items: center; gap: 10px; flex-wrap: wrap; min-width: 0`                                                                                                                                                                                                                                                                     |
| `.domain-detail__title--money` (new)                                        | `font-variant-numeric: tabular-nums`                                                                                                                                                                                                                                                                                                               |
| `.domain-detail__meta`                                                      | add `min-height: 24px`                                                                                                                                                                                                                                                                                                                             |
| `.domain-detail__failure` (new)                                             | `font-size: var(--senly-text-sm); color: var(--senly-color-destructive-subtle-foreground)`                                                                                                                                                                                                                                                         |
| `.domain-fields`                                                            | `repeat(auto-fill, minmax(190px, 1fr))`, `gap: 16px`                                                                                                                                                                                                                                                                                               |
| `.domain-field--full` (new)                                                 | `grid-column: 1 / -1`                                                                                                                                                                                                                                                                                                                              |
| `.domain-field__value`                                                      | add `display: block; padding-block: 3px`                                                                                                                                                                                                                                                                                                           |
| `.domain-field__value .domain-field__link` (new)                            | `margin-block: -3px`                                                                                                                                                                                                                                                                                                                               |
| `.domain-field__link`                                                       | add `text-decoration: underline; text-decoration-color: var(--senly-color-border); text-underline-offset: 2px`; hover `text-decoration-color: currentColor`                                                                                                                                                                                        |
| `.domain-card__subtitle`                                                    | `margin-block-start: 16px; color: var(--senly-color-foreground); font-weight: 500`; `.domain-card__title + .domain-card__subtitle { margin-block-start: 0 }`                                                                                                                                                                                       |
| `.domain-card .senly-table__container`                                      | add `container-type: inline-size`; `:focus-visible` 2px solid `--senly-color-ring`, offset 2px                                                                                                                                                                                                                                                     |
| `.domain-related-table [data-priority]`                                     | hidden under `@container (width < 56rem)` (P3) and `(width < 40rem)` (P2)                                                                                                                                                                                                                                                                          |
| `.domain-related-table td:first-child .domain-row-link`                     | `color: var(--senly-color-foreground)`                                                                                                                                                                                                                                                                                                             |
| `.domain-related__head`, `__actions`, `__empty`, `__summary`, `__cap` (new) | head row (gap 8px, actions `margin-left: auto`); empty, summary and cap notes are `--senly-text-sm`, muted, `text-wrap: pretty`                                                                                                                                                                                                                    |
| `.domain-json-section`, `__head`, `__actions`, `.domain-json` (new)         | section column gap 6px; sections 16px apart; `pre` padding 10px 12px, `--senly-radius-control`, `--senly-color-background`, 12px, line-height 1.45, `pre-wrap`; `[data-collapsed="true"]` `max-height: calc(12lh + 20px); overflow: hidden`                                                                                                        |
| `.domain-totals` (new)                                                      | `display: grid; grid-template-columns: auto auto; justify-content: end; column-gap: 24px; row-gap: 6px; margin: 0; font-variant-numeric: tabular-nums`; `dt` muted; `dd` `margin: 0; text-align: right`; `[data-emphasis="true"]` weight 600, foreground; `[data-rule="true"]` `padding-top: 6px; border-top: 1px solid var(--senly-color-border)` |
| `.domain-menu-item`, `__reason` (new)                                       | item column gap 2px; reason `--senly-text-sm`, muted, `white-space: normal`, `max-width: 32ch`                                                                                                                                                                                                                                                     |
| `.domain-skeleton-rows` (new)                                               | column, gap 12px                                                                                                                                                                                                                                                                                                                                   |
| `.domain-line--block` (new)                                                 | `width: 100%; height: 120px`                                                                                                                                                                                                                                                                                                                       |
| `.domain-line--label` (new)                                                 | `width: 64px`                                                                                                                                                                                                                                                                                                                                      |

There are no colour literals. Every colour is a `--senly-*` token (§1).

## 2. Actions

### 2.1 `DetailActions`

```ts
type DetailAction = {
	id: string;
	label: string; // visible verb phrase: "Edit", "Finalize invoice"
	name?: string; // accessible name when label is short: "Edit customer"
	icon?: ReactNode;
	onSelect: () => void;
	disabledReason?: string | null; // lower-case clause: "this connector is read-only"
	pending?: boolean;
};
type DetailMenuItem = {
	id: string;
	label: string; // "Delete customer…"
	onSelect?: () => void;
	render?: ReactElement; // a <Link> for navigation items
	disabledReason?: string | null;
	destructive?: boolean;
};
<DetailActions primary? secondary? menu? menuLabel="More customer actions" />;
```

- **Primary:** at most one per page, `variant="default"` (the one filled colour, §5). **Secondary:** at most two, `variant="outline"`. **Menu:** an outline `icon-sm` ⋯ (`Ellipsis`) `DropdownMenuTrigger` with `aria-label={menuLabel}`, aligned `end`.
- **Destructive items:** Delete, Archive, Void, Retire, Expire, Cancel subscription, Cancel now and Mark uncollectible are menu items with `destructive: true`. `orderMenuItems` moves them last, keeping their relative order, and a `DropdownMenuSeparator` precedes the first one. They render with the **default** item variant. No `variant="destructive"` appears outside a confirm dialog.
- **Disabled buttons:** when an action has a `disabledReason`, its button is `disabled` with `focusableWhenDisabled`. Its accessible name is `disabledActionLabel(name ?? label, reason)` ("Edit customer — unavailable, this connector is read-only"). It is wrapped in `Tooltip` → `TooltipTrigger render={button}` with `TooltipContent` showing `reasonSentence(reason)` ("This connector is read-only."), so the reason is visible on hover and keyboard focus.
- **Disabled menu items:** a disabled menu item stays in the menu with `disabled`. A muted `.domain-menu-item__reason` line under its label shows the reason sentence.
- **Read-only connector:** `handshake.readOnly` gives every write action `disabledReason: READ_ONLY_REASON` (`"this connector is read-only"`).
- **Palette actions** (`useRegisterActions`) are unchanged. Palette and button labels match: the menu says "Delete customer…" and the palette says "Delete customer…".

### 2.2 Confirm pattern

- Every destructive item opens the page's existing `AlertDialog` (no new dialog component).
- The confirm button is the only `variant="destructive"` control on screen, and it repeats the consequence ("Delete customer", "Void invoice").
- Focus opens on Cancel and returns to the ⋯ trigger, or to the h1 via `landing` when the trigger is gone.
- Irreversible non-destructive actions also confirm: **Finalize invoice** gets a `finalize` entry in `FINAL_ACTIONS` (`invoices/write.tsx:723-746`) whose confirm button is `variant="default"`.
- Reversible actions (Pause, Resume, Keep, Activate, Deactivate, Unarchive, Reactivate) use no red, and a confirm, where one exists, uses a default button. Product Archive (undone by Unarchive) and meter Retire (undone by Reactivate) are reversible, so their confirm buttons change from red to default. Price Archive is final (`prices/write.tsx` "Archived prices can't be used for new purchases"), so its confirm stays destructive. The menu items stay in the destructive group either way: the group is about consequence weight, the red is about irreversibility.

### 2.3 Retry

The webhook delivery's Retry shows only when `status` is `FAILED` or `RETRYING`. It is a secondary outline action at the header's trailing edge.

## 3. Lane changes (`packages/studio/src/lanes/domain/`)

| Change                   | Where                                                                                                                                                           | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Subscription plan totals | `contract.ts:2061-2068` `subscriptionPlanSchema`; `read.ts:3163-3192` `toSubscriptionSummary`; `read.ts:3131-3156` `SdkSubscriptionRow` items gain `"quantity"` | Adds `quantity: number` (the first item's), `amount: number \| null` and `itemCount: number`. `amount` = Σ `unit_amount × quantity` over every item whose price has the first item's currency, `billing_interval` and `billing_interval_count` (null count read as 1); null when any of those prices has a null `unit_amount` (tiered). `itemCount` counts those items. `productName`, `unitAmount`, `currency`, `interval` and `intervalCount` keep their meaning. Exported pure `planOf(items, productNames)`. |
| Customer timeline        | `contract.ts:339-345` `customerDetailSchema`; `read.ts:1621-1682` `readCustomerDetail`                                                                          | Adds `events: z.array(eventSummarySchema)`, read with `listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, { object_type: "customer", object_id: customer.id.slice("cus_".length) })` in the same `Promise.all`, mapped with `toEventSummary`. Move `eventSummarySchema` (`contract.ts:565-576`) above `customerDetailSchema`: a `const` read before its declaration throws at import.                                                                                                                        |

The transaction page gets no Timeline. The SDK emits no event with `object_type: "transaction"` (`packages/senly/src`: payment_intent 32, invoice 28, subscription 16, …, transaction 0), so the lane would return an empty list on every record.

**Customer search tokens** (`read.ts:1518-1587` `searchCustomers`, fixes B13):

- Split the term on whitespace.
- The SQL OR-group stays one clause per column, built from the **first** token.
- The in-memory filter (`:1563-1573`) keeps a row only when **every** token is found in one of email, phone (leading `+` dropped), first name or last name. The check is an exported pure `customerMatchesTerm(row, term)`.
- A one-word term behaves exactly as today.

UI formatting (`routes/subscriptions/format.ts:56-67`):

- `formatPlanAmount(plan)` formats `plan.amount` (or "Tiered" when null) with the cadence: "KES 36,000.00 / month".
- `planAmountTitle(plan)` returns `"3 × KES 12,000.00"`, `"1 × KES 1,500.00 + 1 more item"` or `"… + {n} more items"`. It returns `undefined` for a single item at quantity 1 or a tiered first price.
- Both the subscription header stamp and the subscriptions list Amount column (`subscriptions/list.tsx:114-117`) use the title.

## 4. Per-page specs

Each page: `DetailPage` → `DetailHeader` → cards in this order. "meta" lists row-2 items before the `IdChip`. "Created" means `CreatedStamp`. Every field not marked otherwise uses `Field`; timestamps use `timeValue`. Every page's write actions get `READ_ONLY_REASON` when read-only.

### 4.1 Customer (`routes/customers/detail.tsx`)

- **Title label:** `customerName(customer)`; section "Customers".
- **Header:** h1 the name (`kind="name"`); no status; meta: Created.
- **Actions:** secondary Edit (`name="Edit customer"`). Menu:
  1. "Open in database" (`render` Link, `ExternalLink` icon);
  2. "View checkout sessions" (`render` Link to `/checkout-sessions` with `customer`);
  3. separator;
  4. "Delete customer…" (destructive).

  The red header Delete (`:432-445`) and the meta "Checkout sessions" link (`:454-460`) go.

- **Details:** Email (mailto link), Phone (tel link), External ID (mono). The Created field (`:502-506`) and the untitled facts card go; the card is titled "Details".
- **Related cards**, all `RelatedCard`, `limit = CUSTOMER_DETAIL_RELATED_LIMIT`, `viewAll` with `customer: id`:

  | Card            | Columns (id · header · kind · P)                                                                                                                                                                                                                                                      |
  | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Subscriptions   | `id` Subscription id P1 (`shortId` link) · `status` Status status P1 (`SubscriptionStatusBadge`) · `periodEnd` Period end date P2 (`periodEnd(row)` → `TimeCell format="date" prefix`) · `collection` Collection text P3 (`COLLECTION_METHOD_LABELS`) · `created` Created datetime P3 |
  | Invoices        | `number` Number id P1 (link to `/invoices/$id`) · `status` Status status P1 (`InvoiceStatusBadge` with `dueDate`) · `total` Amount money P1 · `due` Due date P2 ("Due {date}" when DRAFT or OPEN with a `dueDate`, otherwise "—") · `created` Created datetime P3                     |
  | Payment intents | `PaymentIntentsCard` (§1.6), record "customer"; the Provider column goes                                                                                                                                                                                                              |
  | Transactions    | `id` Transaction id P1 · `status` Status status P1 (transaction labels) · `amount` Amount money P1 (`signedAmount`) · `created` Created datetime P2; the Type column goes                                                                                                             |

  Card order: Subscriptions, Invoices, Payment intents, Transactions. Empty sentences: "No {plural} for this customer yet."

- **Timeline:** `TimelineCard events={detail.events}` with `record="customer"` and `viewAll` to events with `objectType: "customer"`.
- **JsonCard:** "Metadata", replacing `MetadataBlock` (`:178-219`).
- **Deleted code:** the local `Field`, `RelatedCard`, `MetadataBlock`, `physicalId`, `AMOUNT_HEADERS`, `relatedTarget`/`RowLink` and the full-frame skeleton. Their tests (`relatedTarget` cases in `ui/tests/customer-detail-phase3.test.ts` and `ui/tests/router-phase3.test.ts`) are deleted with them.
- **Skeleton:** Details fields 3, Subscriptions table 3, Invoices table 3, Payment intents table 3, Transactions table 3, Timeline table 3, Metadata json.

### 4.2 Subscription (`routes/subscriptions/detail.tsx`)

- **Title label:** the h1 text; section "Subscriptions".
- **Header:** h1 "{customerName ?? shortId(customerId)} · {plan.productName ?? shortId(id)}"; status `SubscriptionStatusBadge`; meta: `formatPlanAmount(plan)` stamp with `title={planAmountTitle(plan)}`, then Created.
- **Actions:** from `subscriptionActionsFor` (`actions.ts:32-53`). Pause, Resume and "Keep subscription" are secondary outline buttons. "Cancel subscription…" and "Cancel now…" are destructive menu items. They move out of the card head (`:513-552`), and `domain-card__head` goes from this page. A CANCELED subscription renders no actions.
- **Details:** Customer (link), Collection method, Current period, Days until due (`hideWhenNull`), Trial (`hideWhenNull`), Cancels (`hideWhenNull`, only when `cancelsAtPeriodEnd`), Cancel requested, Ended, Paused (each `hideWhenNull`). The card is titled "Details".
- **Items** (primary child):

  | id         | Header  | Kind  | P   | Cell                                                                             |
  | ---------- | ------- | ----- | --- | -------------------------------------------------------------------------------- |
  | `product`  | Product | text  | 1   | link to `/products/$id`                                                          |
  | `billing`  | Billing | text  | 3   | `formatBilledCadence`                                                            |
  | `price`    | Price   | money | 2   | `formatBilledAmount`, linked to the price                                        |
  | `quantity` | Qty     | count | 2   | quantity                                                                         |
  | `amount`   | Amount  | money | 1   | `unitAmount × quantity` via `formatMoney`; "Tiered" when the unit amount is null |

- **Then:** Seats (unchanged content, on `RelatedCard`), Invoices (`RelatedCard`: Number P1, Status P1, Amount P1, Due / Paid P2 via `dueOrPaid`, Created P3; no `viewAll`), Payment intents (`PaymentIntentsCard`, record "subscription"), Timeline (record "subscription", `viewAll`).
- **Dialog bugs** (`subscriptions/write.tsx`) are §7 B14–B16.
- **Skeleton:** Details fields 4, Items table 2, Seats table 2, Invoices table 3, Payment intents table 3, Timeline table 3.

### 4.3 Invoice (`routes/invoices/detail.tsx`)

- **Title label:** `invoice.number`; section "Invoices".
- **Header:** h1 `formatMoney(total)` with `kind="money"`; status `InvoiceStatusBadge`. Meta:
  1. the number;
  2. the due/paid stamp: "Paid {date}" when PAID with `paidAt`, "Due {date}" when DRAFT or OPEN with a `dueDate`, nothing for UNCOLLECTIBLE and VOID (`InvoiceDueStamp`, `:149-166`, fixes B4 and B11);
  3. Created.
- **Actions** (at most 1 primary plus the menu):

  | Status                    | Primary                                                                                      | Menu                                       |
  | ------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------ |
  | DRAFT                     | "Finalize invoice" (confirm §2.2; `disabledReason` `FINALIZE_NEEDS_LINES` on an empty draft) | "Edit invoice", separator, "Void invoice…" |
  | OPEN                      | none                                                                                         | "Void invoice…", "Mark uncollectible…"     |
  | PAID, VOID, UNCOLLECTIBLE | none                                                                                         | none                                       |

  The Finalize confirm reads "Finalize {number}?" / "Its lines and totals lock and it can't return to draft." / Cancel · "Finalize invoice" (default variant). The palette label drops "no dialog" wording (`:496-500`).

- **Details:** Customer (name link; fallback `shortId` mono, not the full uuid, `:183`), Collection method, Due date, Days until due (`hideWhenNull`), Period, Subscription (`shortId` link, `hideWhenNull`, `:213`), Description (`span="full"`), Finalized, Paid, Voided and Marked uncollectible (each `hideWhenNull`). Created comes out of the fields; it is in the header.
- **Lines** (primary child; `RelatedCard` with `actions` = "Add line" on DRAFT and `stickyLastColumn` on DRAFT):

  | id            | Header                      | Kind  | P   | Cell                                                             |
  | ------------- | --------------------------- | ----- | --- | ---------------------------------------------------------------- |
  | `description` | Description                 | text  | 1   | description                                                      |
  | `price`       | Price                       | id    | 3   | price `shortId` link                                             |
  | `quantity`    | Quantity                    | count | 2   | quantity                                                         |
  | `unit`        | Unit amount                 | money | 3   | `formatMoney(unitAmount)`                                        |
  | `vat`         | VAT                         | money | 3   | `formatMoney(taxAmount)`                                         |
  | `amount`      | Amount                      | money | 1   | `formatMoney(amount)`                                            |
  | `actions`     | (visually hidden "Actions") | text  | 1   | DRAFT only: Edit and Remove icon buttons, `domain-cell--actions` |

  The `<tfoot>` totals (`TotalsFooter`, `:252-286`) become a `footer` `<dl class="domain-totals">` from `invoiceTotalsRows(invoice)`:
  - Subtotal, VAT, Discount (omitted when 0), **Total** (rule above, emphasised), Amount paid (omitted when 0), Amount due (omitted when PAID or VOID; emphasised while DRAFT, OPEN or UNCOLLECTIBLE and > 0).
  - When Amount due is emphasised, Total keeps its rule and loses the emphasis, so only one row is bold.

- **Then:** Payment intents (record "invoice"; the empty sentence drops "yet" when the status is PAID, VOID or UNCOLLECTIBLE: "No payment intents for this invoice."), Timeline (record "invoice", `viewAll`), and the Metadata `JsonCard` when the invoice carries metadata.
- **Skeleton:** Details fields 6, Lines table 3, Payment intents table 2, Timeline table 3.

### 4.4 Checkout session (`routes/checkout-sessions/detail.tsx`)

- **Title label:** the h1 amount; section "Checkout sessions".
- **Header:** h1 `formatSessionAmount` with `kind="money"`; status `CheckoutSessionStatusBadge`, then a warning `StatusBadge` "Past expiry" when `session.pastExpiry` (C1); meta: customer name (or email, or `shortId`), then Created.
- **Actions:** menu only, with "Expire session…" (destructive, OPEN only). It moves from the Session card head (`:404-428`) to the header.
- **Details:** Mode, Customer (name link; email as title), Subscription (link, `hideWhenNull`), Expires (label "Expired" when EXPIRED, hidden when COMPLETE), Completed (`hideWhenNull`), Success path, Cancel path, Checkout link (`span="full"`, mono, Copy beside it). Status and Amount come out of the fields (`:177-179, 193`).
- **Line items** (primary child): Product text P1 (foreground link) · Quantity count P2 · Unit amount money P3 · Amount money P1.
- **Payment intent:** `PaymentIntentsCard intents={session.paymentIntent === null ? [] : [session.paymentIntent]} record="checkout session"`, always rendered. It replaces the 2-field card (`:280-310`).
- **Then:** Timeline (`viewAll`), and the Metadata `JsonCard`.
- **Skeleton:** Details fields 6, Line items table 2, Payment intent table 1, Timeline table 3.

### 4.5 Payment intent (`routes/payment-intents/detail.tsx`)

- **Title label:** the h1 amount; section "Payment intents".
- **Header:** h1 `formatMoney(amount)` with `kind="money"`; status `StatusBadge tone={statusTone(status)} title={failureMessage ?? undefined}` (P15, replacing the hand-rolled `Badge`, `:117-123`). Meta:
  1. when FAILED and `failureMessage` is set, `<span class="domain-detail__failure">{failureMessage}</span>` first;
  2. the customer name (or `shortId`);
  3. Created.
- **Actions:** none. Refund and cancel are out of scope.
- **Details:** Customer (name link, title "name · id"), Subscription (link, `hideWhenNull`), Invoice (link, `hideWhenNull`), Provider ("M-Pesa (Daraja)"), Description, Completed (`hideWhenNull`), Canceled (`hideWhenNull`), Updated, Idempotency key (mono, `hideWhenNull`).
- **M-Pesa group:** `FieldGroup title="M-Pesa"` with Phone, Receipt, Checkout request ID, Merchant request ID, Result. "Provider transaction ID" shows only when it differs from the checkout request ID.
- **Transactions** (`RelatedCard`, limit `DETAIL_RELATED_LIMIT`): Transaction id P1 · Status status P1 · Amount money P1 (`signedAmount`, so a refund reads "−KES 3,437.50", P8) · Created datetime P2. The Type column goes.
- **Refunds:** Refund id P1 (mono `shortId`, no link) · Amount money P1 (`−` U+2212 prefix) · Reason text P2 (`refundReasonLabel`) · Created datetime P2.
- **Timeline:** record "payment intent", `viewAll`.
- **Raw data:** `JsonCard` "Raw data" with Provider metadata, Last error and Metadata, taken out of the Details card.
- **Skeleton:** Details fields 8, Transactions table 1, Refunds table 1, Timeline table 2, Raw data json.

### 4.6 Transaction (`routes/transactions/detail.tsx`)

- **Title label:** the h1 amount; section "Transactions".
- **Header:** h1 `signedAmount(transaction)` with `kind="money"`; status badge (transaction labels); meta: type label ("Payment" / "Refund"), then Created.
- **Details:** Customer (name link via `customerName`, title "name · id"; was a raw id, P4/T2), Payment intent (`shortId` link), Provider, Reference (mono), Receipt (mono, `providerMetadata.receiptNumber` read with the payment-intent `visibleText` healing, `hideWhenNull`), Description, Updated.
- **Ledger** (primary child, one card): per entry group, a head "Entry group …{last 8}" with a positive "Balanced" or negative "Unbalanced" `StatusBadge`. The lowercase "entry group" and "balanced" (`:205-211`) go, as does the "N entries" count when there is one group. Then a `RelatedTable`:

  | id        | Header  | Kind  | P   | Cell                                                                                                                                                                                        |
  | --------- | ------- | ----- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `account` | Account | text  | 1   | `ledgerAccountLabel(account)`, raw account in title                                                                                                                                         |
  | `debit`   | Debit   | money | 1   | amount when DEBIT, else empty                                                                                                                                                               |
  | `credit`  | Credit  | money | 1   | amount when CREDIT, else empty                                                                                                                                                              |
  | `source`  | Source  | text  | 2   | `payment_intent` → `.domain-row-link` "Payment intent {shortId}" to `/payment-intents/$id`; `refund` → "Refund" plus mono `shortId`; other → `sentenceCase(sourceType)` plus mono `shortId` |

  The local `shortId` that shadows the shared one (`:45`) goes. The empty copy depends on status: PENDING "Ledger entries post when the payment completes."; FAILED or REVERSED "No ledger entries: this payment never completed."; otherwise "No ledger entries recorded for this transaction."

- **Raw data:** `JsonCard` "Raw data" with Provider metadata and Metadata.
- **No Timeline** (§3).
- **Skeleton:** Details fields 7, Ledger table 2, Raw data json.

### 4.7 Product (`routes/products/detail.tsx`)

- **Title label:** the name; section "Products".
- **Header:** h1 the name; status Active (positive) / Archived (neutral); meta: Created.
- **Actions:** secondary Edit. Menu:
  1. "Unarchive product" (archived only; not destructive);
  2. separator;
  3. "Archive product…" (active only; destructive);
  4. "Delete product…" (destructive; `disabledReason` "archive its {n} active prices first" while any price is active, from `deleteLabel`, `:555-567`).
- **Details:** Description, Type, URL (truncate, title), Shippable and Package dimensions (only when `type === "good"`), VAT rate, Updated, Marketing features, Images (each link `truncate` with title). The Created field (`:664-668`) goes.
- **Prices** (primary child; `actions` = "Create price"; `stickyLastColumn`; footer = the "Show archived (n)" toggle with no inline padding offset):

  | id        | Header             | Kind     | P   | Cell                                                                                  |
  | --------- | ------------------ | -------- | --- | ------------------------------------------------------------------------------------- |
  | `price`   | Price              | money    | 1   | link, `formatPriceMoney`                                                              |
  | `billing` | Billing            | text     | 2   | `formatBilling`                                                                       |
  | `model`   | Model              | text     | 3   | `PRICING_MODEL_LABELS`                                                                |
  | `status`  | Status             | status   | 1   | the price status badge, plus a neutral "Default" `StatusBadge` when it is the default |
  | `created` | Created            | datetime | 3   | `TimeCell`                                                                            |
  | `actions` | (hidden "Actions") | text     | 1   | Duplicate and Archive icon buttons                                                    |

  The Default column goes.

- **Then:** Timeline (record "product", `viewAll`), Metadata `JsonCard`.
- **Copy:** "Add price" becomes "Create price" on the button and in the sheet title (`prices/write.tsx:874`).
- **Skeleton:** Details fields 8, Prices table 3, Timeline table 3, Metadata json.

### 4.8 Price (`routes/prices/detail.tsx`)

- **Title label:** the h1 text; section "Prices".
- **Header:** h1 `priceHeadline(price)` with `kind="money"`:
  - `formatPriceAmount` plus " / {interval}" for recurring and metered prices: "KES 1,500.00 / month", "KES 0.50 per unit / month", "Graduated / month", "KES 1,500.00 / 3 months";
  - the amount alone for ONE_TIME.

  Status: the price status badge, plus a neutral "Default" `StatusBadge` (was `variant="outline"`, `:344`). Meta:
  1. the product name as a `.domain-field__link` to `/products/$id` ("Deleted product" when null);
  2. Created;
  3. "Archived {date}" when `archivedAt` is set.

- **Actions:** secondary Edit and Duplicate. Menu: "Archive price…" (destructive, active only).
- **Order:** for TIERED and VOLUME prices, **Tiers first**; then Details. Other models start with Details.
- **Tiers:** Units text P1 ("1–100", "1,001 and above", en dash) · Per unit money P1 · Flat fee money P2.
- **Details:** Model (`PRICING_MODEL_LABELS`), Billing, Currency, Trial (`hideWhenNull`), Usage aggregation and Meter (only `type === "METERED"`, B12), Package (only `model === "PACKAGE"`), Updated. Created comes out of the fields. The Product card (`:431-468`) goes; the product is in the meta.
- **Then:** Timeline (record "price", `viewAll`), Metadata `JsonCard`.
- **Term fix:** `formatPriceAmount` returns `PRICING_MODEL_LABELS.TIERED` ("Graduated") and `PRICING_MODEL_LABELS.VOLUME`, not "Tiered" (`products/detail.tsx:104`, B3). That covers every caller: catalog pickers, discounts, meters, product row labels and toasts.
- **Skeleton:** Details fields 6, Timeline table 3, Metadata json. A tiered price shows Tiers after its loaded Details for one frame only; the skeleton does not know the model.

### 4.9 Discount (`routes/discounts/detail.tsx`)

- **Title label:** the code; section "Discounts".
- **Header:** h1 the code; status `DiscountStateBadge`; meta: `"{discountValueLabel} off · {durationLabel}"` ("20% off · Once"), then Created.
- **Actions:**
  - secondary Edit;
  - secondary "Deactivate" when active, or "Activate" when inactive. Each is `useUpdateDiscount(client, id).mutate({ active })` with no confirm and a toast "Discount deactivated" / "Discount activated" that names the code;
  - menu "Delete discount…" (destructive).

  The red Delete (`:344-354`) goes.

- **Details** (was "Terms"; three `FieldGroup`s per D3):
  - **Discount:** Value, Type, Duration, Minimum spend, Maximum discount;
  - **Availability:** Starts, Expires, Redemptions, Per-customer limit, First-time only;
  - **About:** Name, Description, Updated.
- **Applies to:** the same `FieldGrid` tracks (auto-fill), so its columns line up with Details.
- **Redemptions** (`RelatedCard`, `total = discount.timesRedeemed`, limit `DETAIL_RELATED_LIMIT`, no `viewAll`): Customer text P1 (`shortId` link) · Redeemed datetime P2 · Discounted money P1 (amount last, D6).
- **Then:** Timeline (record "discount", `viewAll`), Metadata `JsonCard`.
- **Skeleton:** Details fields 13, Applies to fields 3, Redemptions table 3, Timeline table 3.

### 4.10 Meter (`routes/meters/detail.tsx`)

- **Title label:** the name; section "Meters".
- **Header:** h1 the name; status `MeterStatusBadge` (M1; Status leaves the card, `:125-127`); meta: event name (mono, `translate="no"`), then Created.
- **Actions:** secondary Rename. When inactive, a secondary "Reactivate". When active, the menu holds "Retire meter…" (destructive). Its confirm button becomes default (reversible). The copy adds the price count: "It stops accepting new usage events, so the {n} price{s} that bill on it stop accruing. You can reactivate it later."
- **Details** (was "Meter"): Slug (mono), Event name (mono), Aggregation ("Sum of quantity", one field like the list), Filter (`hideWhenNull`), Updated.
- **Order:** Details → Prices on this meter → Recent events → Usage for a customer (the tool card moves last).
- **Prices on this meter:** Price money P1 (link) · Product text P1 (link) · Billing text P2 · Model text P3 · Status status P2.
- **Recent events** (`viewAll` = the existing "View all {event} events" link; `limit = DETAIL_RELATED_LIMIT`): Customer text P1 (`CustomerCell`, external id in the title) · Properties text P3 (clip, title) · Timestamp datetime P1. The External ID column goes.
- **Skeleton:** Details fields 5, Prices table 2, Recent events table 3, Usage fields 3.

### 4.11 Event (`routes/events/detail.tsx`)

- **Title label:** `event.type`; section "Events".
- **Header:** h1 the type; status `DeliveryStatusBadge(lastDeliveryStatus)` when not null; meta: Created.
- **Details:** Object (`span="full"`: the object type in sans, then the `objectRoute` link with the mono public id), API version (mono), Idempotency key (mono), Request ID (mono; was "Request id"), Last delivered (`hideWhenNull`).
- **Deliveries** (`RelatedCard`, columns `deliveryColumns("event")`):
  - Count badge = delivery rows.
  - `summary` = `deliveryAttemptsSummary(event)`: "5 attempts · 0 succeeded · 5 failed", pluralised ("1 attempt").
  - The 5-field counter grid (`:175-194`) goes, which also removes "Last status · Succeeded | Succeeded · 1".
  - When `deliveryCount === 0` and there are no rows, only the empty sentence "No deliveries for this event yet." shows: no summary, no header row.
- **Payload:** `JsonCard` "Payload", last (it was the 2nd card).
- **Skeleton:** Details fields 5, Deliveries table 2, Payload json.

### 4.12 Webhook endpoint (`routes/webhooks/detail.tsx`)

- **Title label:** `hostOf(url)`; section "Webhook endpoints" (the back link's text).
- **Header:** h1 `hostOf(url)` (`titleHint` = the full URL); status Active (positive) / Inactive (neutral) `StatusBadge` (replacing the raw `Badge`, `:124-130`); meta: Created.
- **Back link:** `DetailBackLink` to `/webhooks` with `{ ...initialWebhooksSearch, view: "endpoints" }`. It runs `useBackToList`, so the filtered list is restored (B8).
- **Actions:** none (the lane is read-only here).
- **Details:** URL (`span="full"`, mono, `translate="no"`), Description, Event shape (sentence case: "Snapshot"), API version (mono), Updated, Enabled events (`span="full"`; chips, "All events" when empty).
- **Deliveries:** `RelatedCard` with `deliveryColumns("endpoint")` and the existing Newer/Older controls as `footer`. The pager hides when there is one page (`!hasMore && cursor === undefined`).
- **Then:** Metadata `JsonCard`.
- **Skeleton:** Details fields 6, Deliveries table 5, Metadata json.

### 4.13 Webhook delivery (`routes/webhook-deliveries/detail.tsx`)

- **Title label:** `eventType ?? "Webhook delivery"`; section "Deliveries".
- **Header:** a visible h1 `delivery.eventType ?? "Webhook delivery"` (the visually hidden h1 at `:210-212` goes); status `DeliveryStatusBadge`. Meta:
  1. the response code `StatusBadge` (`responseCodeTone`; omitted when null);
  2. "to {hostOf(url)}";
  3. Created;
  4. "Delivered {time}" (`TimeCell prefix="Delivered"`) when `deliveredAt` is set.

  The status badge sits on row 1, like every page (§1.2).

- **Back link:** "Deliveries" → `/webhooks` with `{ ...initialWebhooksSearch, view: "deliveries" }`, through `DetailBackLink`, so a filtered Deliveries list is restored (B9).
- **Actions:** secondary "Retry delivery" only when `status` is FAILED or RETRYING (B10), at the header's trailing edge; its existing confirm stays (default variant). The success toast description uses `deliveryStatusLabel` ("Status Pending · …", not "PENDING", D6).
- **Details:** Attempts, Trigger, Duration (was "Response time"; `formatDuration`), Next automatic retry (`hideWhenNull`), Delivered (`hideWhenNull`), Event (link text `eventType` mono, title the id), Endpoint (link text `hostOf(url)`, title the id), URL (`span="full"`, mono), Error (`span="full"`, `hideWhenNull`; it was outside the grid, `:269`).
- **Request headers** (was "Headers"): a table with Header id P1 (mono, `translate="no"`, `width: 1%` via `domain-cell--mono`) · Value id P1 (mono, wraps).
- **Raw data:** `JsonCard` "Raw data" with Payload and Response body (pretty-printed when it parses).
- **Nav:** `shell/nav.ts:181-187` Webhooks gets `alsoOwns: ["/webhook-deliveries"]`, so the rail lights on a delivery. `router.tsx:348-349` loses the "never listed on its own" comment.
- **Skeleton:** Details fields 8, Request headers table 4, Raw data json.

## 5. Copy

- "Created {date}" is the one wording; "Customer since" goes.
- Facts card title "Details" on all 13 pages.
- Labels use "ID", never "id"; "Completed", "Canceled", "Delivered", without "at".
- Empty related copy: "No {plural} for this {record} yet." It drops "yet" where nothing more can arrive (a PAID, VOID or UNCOLLECTIBLE invoice).
- Cap note: "Showing newest {n} of {total} · View all", or "Showing newest {n} · View all" when the lane has no total.
- Menu trigger names: "More {record} actions".
- No raw enum renders on any detail page: ledger accounts, directions, sources, refund reasons, event shape and toast statuses all get labels.

## 6. Non-goals

- Payment intent refund and cancel actions (the lane has no write for them).
- Webhook endpoint edit, enable/disable and delete (the lane is read-only there).
- Lane totals for related lists that have none today: the cap note reads "Showing newest 10" without "of N".
- "View all" for lists that cannot show the filter today: payment intents or transactions by invoice, subscription or payment intent; invoices by subscription.
- Customer header key facts (Total paid, current subscription) and the customer subscription product (C4, C6): both need new lane fields.
- A transaction Timeline (no transaction events exist).
- Type-to-confirm submit staying enabled (C13), the Rename sheet becoming a dialog (M7), meter usage chart and presets (M2), and the subscription Seats and empty-card collapse (S6). Each is a separate change.
- Splitting the invoice Details into Billing/History groups (I5), and the per-line discount and period columns (I10).

## 7. Bugs

Each bug has an exact check in the running app.

| #   | Bug                                                                                                                                                                                        | Evidence                                                                                                                             | Fix                                                                                                                                                                 | Check                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | A canceled subscription reads "Cancels at period end: Yes" and "Period ends Jan 20" on the customer page                                                                                   | Felix `cus_…4245`; `customers/detail.tsx:530-537` reads raw `cancelAtPeriodEnd`                                                      | The column goes. Period end uses `periodEnd(row)`, which uses `cancelsAtPeriodEnd()` (`subscriptions/actions.ts:60-66`)                                             | Felix's Subscriptions card has no "Yes" and no "Cancels" text, and its Period end cell reads "Ended {date}"                                                                                                   |
| B2  | The subscription amount ignores quantity and other items                                                                                                                                   | `…0902` qty 3 shows "KES 12,000.00 / month" (invoiced 36,000); `…0907` qty 4 shows 8,500; `contract.ts:2056-2067`, `format.ts:56`    | §3 `planOf` plus `formatPlanAmount`                                                                                                                                 | `…0902` header and list Amount read "KES 36,000.00 / month" with title "3 × KES 12,000.00"; `…0907` reads "KES 34,000.00 / month"                                                                             |
| B3  | "Tiered" (h1, labels, pickers) vs "Graduated" (Model field, lists) for one model                                                                                                           | price `…c6cc`; `products/detail.tsx:104`                                                                                             | `formatPriceAmount` returns `PRICING_MODEL_LABELS`                                                                                                                  | `document.body.innerText` on `…c6cc`, its product page and the discount and meter pages contains no "Tiered"                                                                                                  |
| B4  | A PAID invoice header drops its paid date                                                                                                                                                  | INV-1020; `InvoiceDueStamp` handles only "Due" (`invoices/detail.tsx:149-166`)                                                       | Render the "Paid" prefix                                                                                                                                            | INV-1020 meta reads "Paid Jan 25" (matching the list)                                                                                                                                                         |
| B5  | Field timestamps carry raw UTC ISO titles                                                                                                                                                  | `invoices/detail.tsx:135, 193`; `checkout-sessions/detail.tsx:195, 200, 209`                                                         | `timeValue` → `TimeCell`                                                                                                                                            | Every `.domain-field time[title]` title matches `/ · \d{4}-\d{2}-\d{2}T/` (local · ISO)                                                                                                                       |
| B6  | Refund transactions read positive on the payment intent                                                                                                                                    | `pi_…4b71`; `payment-intents/detail.tsx:259`                                                                                         | `signedAmount`                                                                                                                                                      | The refund row on `pi_…4b71` reads "−KES 3,437.50"                                                                                                                                                            |
| B7  | Event Deliveries badge "1" next to "Attempts 5 / Failed 5"; "Last status · Succeeded \| Succeeded · 1"                                                                                     | `evt_…122c`; `events/detail.tsx:175-194`                                                                                             | Summary line §4.11                                                                                                                                                  | `evt_…122c` shows badge "1" and "5 attempts · 0 succeeded · 5 failed"; the counter grid is absent                                                                                                             |
| B8  | The webhook endpoint back link drops the list filter                                                                                                                                       | `/webhooks?…&active=false` → row → Back lands on `/webhooks?limit=50&view=endpoints`; `webhooks/detail.tsx:96-103`                   | `DetailBackLink`                                                                                                                                                    | After open → Back, `location.search` contains `active=false`                                                                                                                                                  |
| B9  | The delivery back link goes to the Endpoints tab and loses filters; the rail is unlit                                                                                                      | `webhook-deliveries/detail.tsx:185-192`; `nav.ts:181-187`                                                                            | §4.13                                                                                                                                                               | From `/webhooks?view=deliveries&status=FAILED` → row → Back gives the same URL; on `/webhook-deliveries/…` the Webhooks rail item has `aria-current="page"`                                                   |
| B10 | Retry is offered on Pending (0 attempts) and Succeeded deliveries                                                                                                                          | `whd_…96ad`, `whd_…96b1`                                                                                                             | Gate on FAILED/RETRYING                                                                                                                                             | No "Retry delivery" button on `…96ad` or `…96b1`; present on `…96ac` (Failed) and `…96ae` (Retrying)                                                                                                          |
| B11 | An uncollectible invoice header says "Due Jan 30"                                                                                                                                          | INV-1019                                                                                                                             | No stamp for UNCOLLECTIBLE                                                                                                                                          | INV-1019 meta has no "Due"                                                                                                                                                                                    |
| B12 | Non-metered prices show "Usage aggregation: Sum"                                                                                                                                           | `…c6cc`, `…c6c8`; `prices/detail.tsx:364-412`                                                                                        | Metered-only fields                                                                                                                                                 | `…c6cc` and `…c6c8` have no "Usage aggregation" label                                                                                                                                                         |
| B13 | Meter usage: a full multi-word customer name finds nothing, and stale figures stay under "no match"                                                                                        | "Grace Chebet" → "No customer matches"; the lane's `searchCustomers` matches the whole term against one column (`read.ts:1529-1573`) | Token matching (§3); the meter page clears the figures (`view → pick-customer`) when the input no longer names the picked customer                                  | Typing "Grace Chebet" lists Grace Chebet; typing a non-match hides the Measured/Credited/Billable figures                                                                                                     |
| B14 | Subscription Pause: the first Escape with focus on its radio does not close the dialog                                                                                                     | `subscriptions/write.tsx:390-405`                                                                                                    | Escape on the RadioGroup closes the dialog                                                                                                                          | One Escape closes Pause (open → closed within 300ms)                                                                                                                                                          |
| B15 | Subscription "Cancel now" opens with focus on the "Credit unused time" checkbox, which writes money                                                                                        | `ActionDialog`, `write.tsx:70-73`                                                                                                    | `initialFocus` = the Close button when the dialog is destructive                                                                                                    | On opening "Cancel now", `document.activeElement` is the "Close" button                                                                                                                                       |
| B16 | The Pause confirm stays a default "Pause subscription" when Void or Mark uncollectible (irreversible) is chosen; the Cancel confirm says "Cancel subscription" for both period end and now | `write.tsx:322-334, 381-383, 234`                                                                                                    | `destructive={invoices !== "draft"}`; labels "Pause and void invoices" / "Pause and mark uncollectible"; cancel label `now ? "Cancel now" : "Cancel at period end"` | Choosing Void shows a destructive "Pause and void invoices"; choosing Now shows "Cancel now"                                                                                                                  |
| B17 | Read-only disabled header buttons are unreachable by keyboard and explain themselves only in `aria-label`                                                                                  | customers `:418-445`, products `:504-528`, prices `:317-333`, deliveries `:137-150`                                                  | `DetailActions` (§2.1)                                                                                                                                              | On a read-only connector every disabled action is Tab-reachable and shows its tooltip on focus. **Not verifiable on the writable fixture: report as not verified unless a read-only connector is available.** |
| B18 | Invoice line sheet: visible "Price (optional)" vs accessible name "Product whose price the line bills" (WCAG 2.5.3)                                                                        | `invoices/write.tsx:645`; `catalog-pickers.tsx:1017`                                                                                 | Drop the picker's `aria-label` so the `FieldLabel` names it                                                                                                         | The input's accessible name contains "Price (optional)"                                                                                                                                                       |
| B19 | A ledger reads raw enums and lowercase statuses                                                                                                                                            | `transactions/detail.tsx:194-241`                                                                                                    | §4.6                                                                                                                                                                | `txn_…cff9` shows "M-Pesa clearing", "Revenue", "Balanced", and no `MPESA_CLEARING`, `DEBIT`, `CREDIT`, `payment_intent` or lowercase "balanced"                                                              |
| B20 | Refund reason raw enum                                                                                                                                                                     | `payment-intents/detail.tsx:315`                                                                                                     | `refundReasonLabel`                                                                                                                                                 | `pi_…4b71` refund row reads "Requested by customer"                                                                                                                                                           |
| B21 | Webhook endpoint "Event shape: snapshot"; delivery toast "Status PENDING"                                                                                                                  | `webhooks/detail.tsx`; `webhook-deliveries/detail.tsx:127-128`                                                                       | Sentence case; `deliveryStatusLabel`                                                                                                                                | Endpoint shows "Snapshot"; the toast reads "Status Pending" (code check; the toast is not triggered on the fixture)                                                                                           |
| B22 | Checkout "Expires" label on expired and complete sessions                                                                                                                                  | `checkout-sessions/detail.tsx:199`                                                                                                   | §4.4                                                                                                                                                                | `cs_…6f41` (Expired) shows "Expired"; `cs_…6f46` (Complete) shows no Expires field                                                                                                                            |

## 8. Acceptance criteria

Measured in the running dev UI (`bun run dev:ui` in `packages/studio`, port 4400) against the seeded fixture, at 320, 768, 1024 and 1440 wide × 900 tall, in light and dark, on the records named in the audits. Report every number; anything not exercised is "not verified".

1. **One header layout.** At 1440, `document.querySelector(".domain-detail .domain-card").getBoundingClientRect().top` (scrollY 0) is identical ±1px across all 13 pages, both themes. The h1's `getBoundingClientRect().top` is identical ±1px across all 13. Every page has exactly one `h1` with `tabIndex === -1`.
2. **No hidden overflow in related and child tables.** At 768, for every `.domain-detail .senly-table__container`, `scrollWidth − clientWidth ≤ 0` on every page and record named in the Baseline (customers Felix and Amina, invoice draft INV-1012 and past due INV-1018, `pi_…4b71`, `txn_…cff9`, Usage Credits, `…c6cc`, LAUNCH100, API calls, `evt_…122c`, `we_…5440`, `whd_…96ac`). At 1024, P1 and P2 columns fit (≤ 0). Page overflow `document.documentElement.scrollWidth − innerWidth` is 0 at all four widths.
3. **No red outside confirms.** On every page, with the ⋯ menu open, `[...document.querySelectorAll('[data-variant="destructive"]')].filter(e => !e.closest('[role="alertdialog"]')).length === 0`. Opening each destructive item shows exactly one `[data-variant="destructive"]` button, inside the alertdialog.
4. **Primary count.** Per page, `.domain-detail__head [data-variant="default"]` count ≤ 1, and visible outline header buttons ≤ 2 plus the ⋯ trigger.
5. **Field columns aligned.** At 1440 and 1024, on every page, for each card the set of distinct `.domain-field__label` left x values is a subset of the Details card's set (±1px). Label → value text offset is identical (±1px) for plain and linked values on the customer page.
6. **Spacing.** The gap between consecutive `.domain-detail > *` boxes is 32px at ≥640px and 24px below; the field row gap is 16px; the gap between a field group's last row and the next `.domain-card__subtitle` is ≥ 32px.
7. **Contrast ≥ 4.5:1**, light and dark, measured with the kit's `contrast()` on the rendered background: field labels, empty "—", meta stamps, `.domain-detail__failure` (on `pi_…4b74`), `.domain-related__cap`, `.domain-related__empty`, `.domain-menu-item__reason`, tooltip text, and the four badge tones.
8. **Focus and title on navigation.** For each of the 13 pages, navigating in-app from its list (row click) gives `document.activeElement` = the page's h1, and `document.title` = `"{label} · {section} · Senly Studio"` per §4 (e.g. "Terry Njoroge · Customers · Senly Studio", "INV-1012 · Invoices · Senly Studio"). For a bad id (`/customers/cus_doesnotexist`), the title is "Not found · Customers · Senly Studio", an h1 "No such customer" exists, and there is one link to the list.
9. **Loading.** While pending, `.domain-detail[aria-busy="true"]` exists on all 13. Throttling the lane request to 1s shows the skeleton header's row 1 and row 2 tops within ±1px of the loaded header's.
10. **JSON.** No raw JSON appears above the related cards on any page. A section past 12 lines renders collapsed, with a "Show all {n} lines" button that expands it. Copy writes the full document.
11. **Each bug B1–B22** passes its check in §7.
12. **Keyboard.** A Tab walk on customers, invoices (draft), products and deliveries (failed) reaches every action, the ⋯ menu (arrow keys move through its items, Escape closes it and returns focus to ⋯), every field link and every scroll region that overflows (at 320). Each stop shows the 2px ring.
