import type { RawHotkeyChord } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { CopyPlus, Pencil } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type {
	PriceFull,
	PriceTier,
} from "../../../../src/lanes/domain/contract";
import type { RelatedRow } from "../../../../src/lanes/domain/related/contract";
import { CountCell, EmptyCell } from "../../components/cells";
import { CustomerCell } from "../../components/customer-cell";
import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGroup } from "../../components/detail-fields";
import {
	KeyFacts,
	MetadataCard,
	RawDataCard,
	RecordLink,
} from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonLayout } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import {
	EVENT_TABLE_COLUMNS,
	RelatedCard,
} from "../../components/related-cards";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import type { RelatedColumn } from "../../components/related-columns";
import {
	RelatedGroup,
	RelatedPagedTable,
} from "../../components/related-table";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatMoney, shortId } from "../../lib/domain-format";
import { usePrice } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { CheckoutSessionStatusBadge } from "../checkout-sessions/detail";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import {
	formatBilling,
	PRICING_MODEL_LABELS,
	priceHeadline,
} from "../products/detail";
import { SubscriptionStatusBadge } from "../subscriptions/detail";
import {
	duplicatePriceForm,
	QUANTITY_ROUNDINGS,
	TAX_BEHAVIORS,
	USAGE_AGGREGATIONS,
} from "./price-form";
import type { PriceFormValues } from "./price-form";
import { initialPricesSearch } from "./search";
import { priceStatus, PriceStatusBadge } from "./status";
import { exampleSupported } from "./worked-example";
import { PriceWorkedExample } from "./worked-example-card";
import {
	PartialPriceAlert,
	PriceArchiveDialog,
	PriceCreateSheet,
	PriceEditSheet,
} from "./write";
import type { PartialPrice } from "./write";

const route = getRouteApi("/prices/$id");

const TABLE = "prices";

const COUNT = new Intl.NumberFormat("en-US");

const EDIT_HOTKEY: RawHotkeyChord = { key: "E" };

const SKELETON: SkeletonLayout = {
	aside: [
		{ kind: "fields", title: "Details", count: 6 },
		{ kind: "fields", title: "Metadata", count: 2 },
	],
	main: [
		{ kind: "table", title: "Subscriptions", rows: 2 },
		{ kind: "table", title: "Checkout sessions", rows: 2 },
		{ kind: "table", title: "Events", rows: 3 },
	],
};

const packageRule = (price: PriceFull): string | null => {
	const { divideBy, round } = price.transformQuantity;
	if (divideBy === null) return null;
	const rounding = QUANTITY_ROUNDINGS.find(
		(option) => option.rounding === round,
	)?.label;
	const size = `Every ${COUNT.format(divideBy)} ${divideBy === 1 ? "unit" : "units"}`;
	return rounding === undefined
		? size
		: `${size}, ${rounding.toLocaleLowerCase()}`;
};

type TierRow = PriceTier & {
	id: string;
	units: string;
	currency: string;
};

const tierRows = (
	tiers: ReadonlyArray<PriceTier>,
	currency: string,
): TierRow[] => {
	const ordered = [...tiers].sort(
		(a, b) =>
			(a.upTo ?? Number.POSITIVE_INFINITY) -
			(b.upTo ?? Number.POSITIVE_INFINITY),
	);
	return ordered.map((tier, index) => {
		const from = index === 0 ? 1 : (ordered[index - 1]?.upTo ?? 0) + 1;
		return {
			...tier,
			id: tier.upTo === null ? "open" : String(tier.upTo),
			units:
				tier.upTo === null
					? `${COUNT.format(from)} and above`
					: `${COUNT.format(from)}–${COUNT.format(tier.upTo)}`,
			currency,
		};
	});
};

const TIER_COLUMNS: ReadonlyArray<DomainColumn<TierRow>> = [
	{
		id: "units",
		header: "Units",
		kind: "text",
		priority: 1,
		cell: (tier) => tier.units,
	},
	{
		id: "unit",
		header: "Per unit",
		kind: "money",
		priority: 1,
		cell: (tier) => formatMoney(tier.unitAmount, tier.currency),
	},
	{
		id: "flat",
		header: "Flat fee",
		kind: "money",
		priority: 2,
		cell: (tier) =>
			tier.flatAmount === 0 ? (
				<span className="domain-cell--muted">—</span>
			) : (
				formatMoney(tier.flatAmount, tier.currency)
			),
	},
];

type PriceSubscriptionRow = RelatedRow<"prices.subscriptions">;
type PriceCheckoutRow = RelatedRow<"prices.checkout-sessions">;

const SUBSCRIPTION_COLUMNS: ReadonlyArray<RelatedColumn<PriceSubscriptionRow>> =
	withIdColumn(
		withSortKeys<PriceSubscriptionRow>(
			[
				{
					id: "id",
					header: "Subscription",
					kind: "id",
					priority: 1,
					required: true,
					cell: (row) => (
						<Link
							to="/subscriptions/$id"
							params={{ id: row.id }}
							className="domain-row-link"
							title={row.id}
						>
							<span className="domain-row-link__id" translate="no">
								{shortId(row.id)}
							</span>
						</Link>
					),
				},
				{
					id: "customer",
					header: "Customer",
					kind: "text",
					priority: 1,
					cell: (row) => (
						<CustomerCell id={row.customerId} name={row.customerName} />
					),
				},
				{
					id: "status",
					header: "Status",
					kind: "status",
					priority: 1,
					cell: (row) => <SubscriptionStatusBadge status={row.status} />,
				},
				{
					id: "quantity",
					header: "Quantity",
					kind: "count",
					priority: 2,
					cell: (row) => <CountCell value={row.quantity} />,
				},
				{
					id: "periodEnd",
					header: "Period end",
					kind: "date",
					priority: 2,
					cell: (row) =>
						row.currentPeriodEnd === null ? (
							<EmptyCell />
						) : (
							<TimeCell iso={row.currentPeriodEnd} format="date" />
						),
				},
				{
					id: "created",
					header: "Created",
					kind: "datetime",
					priority: 3,
					cell: (row) => <TimeCell iso={row.createdAt} />,
				},
			],
			{ created: "created" },
		),
		(row) => row.id,
	);

const CHECKOUT_COLUMNS: ReadonlyArray<RelatedColumn<PriceCheckoutRow>> =
	withIdColumn(
		withSortKeys<PriceCheckoutRow>(
			[
				{
					id: "id",
					header: "Checkout session",
					kind: "id",
					priority: 1,
					required: true,
					cell: (row) => (
						<Link
							to="/checkout-sessions/$id"
							params={{ id: row.id }}
							className="domain-row-link"
							title={row.id}
						>
							<span className="domain-row-link__id" translate="no">
								{shortId(row.id)}
							</span>
						</Link>
					),
				},
				{
					id: "customer",
					header: "Customer",
					kind: "text",
					priority: 1,
					cell: (row) => (
						<CustomerCell id={row.customerId} name={row.customerName} />
					),
				},
				{
					id: "status",
					header: "Status",
					kind: "status",
					priority: 1,
					cell: (row) => <CheckoutSessionStatusBadge status={row.status} />,
				},
				{
					id: "quantity",
					header: "Quantity",
					kind: "count",
					priority: 2,
					cell: (row) => <CountCell value={row.quantity} />,
				},
				{
					id: "created",
					header: "Created",
					kind: "datetime",
					priority: 3,
					cell: (row) => <TimeCell iso={row.createdAt} />,
				},
			],
			{ created: "created" },
		),
		(row) => row.id,
	);

export const PriceDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = usePrice(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});
	const [editing, setEditing] = useState(false);
	const [archiving, setArchiving] = useState(false);
	const [duplicating, setDuplicating] = useState(false);
	const [prefill, setPrefill] = useState<PriceFormValues | undefined>();
	const [partial, setPartial] = useState<{
		partial: PartialPrice;
		makeDefault: boolean;
	} | null>(null);
	const changeable =
		detail.error === null &&
		detail.data !== undefined &&
		priceStatus(detail.data.price) !== "archived" &&
		!handshake.readOnly;
	const duplicateSource =
		detail.error === null &&
		detail.data !== undefined &&
		detail.data.product !== null &&
		!handshake.readOnly
			? detail.data
			: undefined;
	const actions = useMemo<StudioAction[]>(() => {
		const pageActions: StudioAction[] = [];
		if (changeable) {
			pageActions.push({
				id: "price.edit",
				label: "Edit price",
				group: "This page",
				hotkey: EDIT_HOTKEY,
				keywords: ["update", "change"],
				run: () => setEditing(true),
			});
		}
		if (duplicateSource !== undefined) {
			pageActions.push({
				id: "price.duplicate",
				label: "Duplicate price",
				group: "This page",
				keywords: ["copy", "clone"],
				run: () => {
					setPrefill(duplicatePriceForm(duplicateSource));
					setDuplicating(true);
				},
			});
		}
		if (changeable) {
			pageActions.push({
				id: "price.archive",
				label: "Archive price…",
				group: "This page",
				keywords: ["deactivate", "retire"],
				run: () => setArchiving(true),
			});
		}
		return pageActions;
	}, [changeable, duplicateSource]);
	useRegisterActions(actions);

	const back = (
		<DetailBackLink to="/prices" search={initialPricesSearch}>
			Prices
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Prices"
				notFound="unknown_price"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}

	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const loaded = detail.data;
	const { price, tiers, product, meter } = loaded;
	const archived = priceStatus(price) === "archived";
	const tiered = price.model === "TIERED" || price.model === "VOLUME";
	const metered = price.type === "METERED";
	const headline = priceHeadline(price);
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const aggregation =
		price.usageAggregation === null
			? null
			: (USAGE_AGGREGATIONS.find(
					(option) => option.aggregation === price.usageAggregation,
				)?.label ?? price.usageAggregation);

	return (
		<DetailPage
			title={headline}
			section="Prices"
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					recordType="Price"
					title={headline}
					kind="money"
					status={
						<>
							<PriceStatusBadge price={price} />
							{price.isDefault ? (
								<StatusBadge tone="neutral">Default</StatusBadge>
							) : null}
						</>
					}
					meta={[
						archived && price.archivedAt !== null ? (
							<DetailStamp key="archived">
								<TimeCell
									iso={price.archivedAt}
									format="date"
									prefix="Archived"
								/>
							</DetailStamp>
						) : null,
					]}
					createdAt={price.createdAt}
					updatedAt={price.updatedAt}
					id={price.id}
					idSubject="price ID"
					actions={
						<DetailActions
							menuLabel="More price actions"
							secondary={[
								{
									id: "edit",
									label: "Edit",
									name: "Edit price",
									icon: <Pencil aria-hidden="true" data-icon="inline-start" />,
									disabledReason:
										readOnly ??
										(archived ? "an archived price can't change" : null),
									onSelect: () => setEditing(true),
								},
								{
									id: "duplicate",
									label: "Duplicate",
									name: "Duplicate price",
									icon: (
										<CopyPlus aria-hidden="true" data-icon="inline-start" />
									),
									disabledReason:
										readOnly ??
										(product === null ? "its product was deleted" : null),
									onSelect: () => {
										setPrefill(duplicatePriceForm(loaded));
										setDuplicating(true);
									},
								},
							]}
							menu={[
								...(archived
									? []
									: [
											{
												id: "archive",
												label: "Archive price…",
												destructive: true,
												disabledReason: readOnly,
												onSelect: () => setArchiving(true),
											},
										]),
								openInDatabaseMenuItem({ table: TABLE, id: price.id }),
							]}
						/>
					}
				/>
			}
			aside={
				<>
					<KeyFacts
						facts={[
							{
								label: "Product",
								value:
									product === null ? null : (
										<RecordLink
											link={{ to: "/products/$id", params: { id: product.id } }}
											id={product.id}
											label={product.name}
										/>
									),
							},
							{
								label: "Pricing model",
								value: PRICING_MODEL_LABELS[price.model],
							},
							{ label: "Billing interval", value: formatBilling(price) },
							{
								label: "Currency",
								value: (
									<span translate="no">{price.currency.toUpperCase()}</span>
								),
							},
							{
								label: "VAT",
								value:
									TAX_BEHAVIORS.find(
										(option) => option.taxBehavior === price.taxBehavior,
									)?.label ?? null,
							},
							{
								label: "Trial",
								hideWhenNull: true,
								value:
									price.trialPeriodDays === null
										? null
										: `${COUNT.format(price.trialPeriodDays)} ${price.trialPeriodDays === 1 ? "day" : "days"}`,
							},
							{
								label: "Package",
								hideWhenNull: true,
								value: price.model === "PACKAGE" ? packageRule(price) : null,
							},
						]}
					>
						{metered ? (
							<FieldGroup title="Meter">
								<Field
									label="Meter"
									mono={meter === null}
									value={
										meter === null ? (
											price.meterId
										) : (
											<RecordLink
												link={{ to: "/meters/$id", params: { id: meter.id } }}
												id={meter.id}
												label={meter.name}
											/>
										)
									}
								/>
								<Field label="Usage aggregation" value={aggregation} />
							</FieldGroup>
						) : null}
					</KeyFacts>

					<MetadataCard metadata={price.metadata} />
				</>
			}
			main={
				<>
					{partial === null ? null : (
						<PartialPriceAlert
							key={partial.partial.priceId}
							partial={partial.partial}
							makeDefault={partial.makeDefault}
							productId={price.productId}
							onResolved={() => setPartial(null)}
						/>
					)}

					{tiered ? (
						<RelatedCard
							title="Tiers"
							columns={TIER_COLUMNS}
							rows={tierRows(tiers, price.currency)}
							empty="No tiers."
						/>
					) : null}

					{exampleSupported(price) ? (
						<PriceWorkedExample key={price.id} price={price} tiers={tiers} />
					) : null}

					<RelatedGroup>
						<RelatedPagedTable
							relation="prices.subscriptions"
							parentId={price.id}
							title="Subscriptions"
							noun="subscriptions"
							columns={SUBSCRIPTION_COLUMNS}
						/>

						<RelatedPagedTable
							relation="prices.checkout-sessions"
							parentId={price.id}
							title="Checkout sessions"
							noun="checkout sessions"
							columns={CHECKOUT_COLUMNS}
						/>
					</RelatedGroup>

					<RelatedPagedTable
						relation="prices.events"
						parentId={price.id}
						title="Events"
						noun="events"
						columns={EVENT_TABLE_COLUMNS}
					/>

					<RawDataCard
						table={TABLE}
						id={price.id}
						record={{ ...price, tiers }}
					/>

					<PriceEditSheet
						price={price}
						open={editing}
						onOpenChange={setEditing}
					/>

					<PriceArchiveDialog
						price={price}
						open={archiving}
						onOpenChange={setArchiving}
					/>

					<PriceCreateSheet
						productId={price.productId}
						prefill={prefill}
						open={duplicating}
						onOpenChange={setDuplicating}
						onCreated={(result, makeDefault) => {
							if ("price" in result) {
								void navigate({
									to: "/prices/$id",
									params: { id: result.price.id },
								});
								return;
							}
							setPartial({ partial: result.partial, makeDefault });
						}}
					/>
				</>
			}
		/>
	);
};
