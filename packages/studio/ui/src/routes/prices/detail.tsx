import { Card } from "@senly/ui/card";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Copy, Pencil } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type {
	PriceFull,
	PriceSummary,
	PriceTier,
} from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import {
	CreatedStamp,
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import { JsonCard } from "../../components/json-card";
import { RelatedCard, TimelineCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { physicalId, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatMoney, statusTone } from "../../lib/domain-format";
import { usePrice } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { initialEventsSearch } from "../events/search";

import "../domain.css";
import {
	formatBilling,
	PRICING_MODEL_LABELS,
	priceHeadline,
} from "../products/detail";
import {
	duplicatePriceForm,
	QUANTITY_ROUNDINGS,
	USAGE_AGGREGATIONS,
} from "./price-form";
import type { PriceFormValues } from "./price-form";
import { initialPricesSearch } from "./search";
import {
	PartialPriceAlert,
	PriceArchiveDialog,
	PriceCreateSheet,
	PriceEditSheet,
} from "./write";
import type { PartialPrice } from "./write";

const route = getRouteApi("/prices/$id");

const COUNT = new Intl.NumberFormat("en-US");

const EDIT_HOTKEY: RawHotkey = { key: "E" };

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 6 },
	{ kind: "table", title: "Timeline", rows: 3 },
	{ kind: "json", title: "Metadata" },
];

/** Archived outranks inactive: an archived price is also inactive. */
export const priceStatus = (price: PriceSummary): string =>
	price.archivedAt !== null ? "Archived" : price.active ? "Active" : "Inactive";

/** "Every 10 units, rounded up": a package price's quantity rule. */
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

/** A tier as its row bills: the units it covers, and the currency to price them in. */
type TierRow = PriceTier & {
	id: string;
	units: string;
	currency: string;
};

/**
 * The tier table as it bills: each row's first unit is one past the bound
 * above it, and the unbounded row — last, whatever order the read returned —
 * runs to "and above".
 */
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

export const PriceDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = usePrice(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
	const [editing, setEditing] = useState(false);
	const [archiving, setArchiving] = useState(false);
	const [duplicating, setDuplicating] = useState(false);
	const [prefill, setPrefill] = useState<PriceFormValues | undefined>();
	const [partial, setPartial] = useState<{
		partial: PartialPrice;
		makeDefault: boolean;
	} | null>(null);
	// An archived price disables Edit and hides Archive, so neither registers.
	const changeable =
		detail.error === null &&
		detail.data !== undefined &&
		detail.data.price.archivedAt === null &&
		!handshake.readOnly;
	// Duplicate stays on an archived price; it needs only a surviving product.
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
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}

	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const loaded = detail.data;
	const { price, tiers, product, meter, events } = loaded;
	const status = priceStatus(price);
	const archived = price.archivedAt !== null;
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
		<DetailPage title={headline} section="Prices">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={headline}
				kind="money"
				status={
					<>
						<StatusBadge tone={statusTone(status)}>{status}</StatusBadge>
						{price.isDefault ? (
							<StatusBadge tone="neutral">Default</StatusBadge>
						) : null}
					</>
				}
				meta={[
					product === null ? (
						<span key="product" className="domain-cell--muted">
							Deleted product
						</span>
					) : (
						<Link
							key="product"
							className="domain-field__link"
							to="/products/$id"
							params={{ id: product.id }}
						>
							{product.name}
						</Link>
					),
					<CreatedStamp key="created" iso={price.createdAt} />,
					price.archivedAt === null ? null : (
						<DetailStamp key="archived">
							<TimeCell
								iso={price.archivedAt}
								format="date"
								prefix="Archived"
							/>
						</DetailStamp>
					),
				]}
				id={price.id}
				idLabel="Copy price id"
				actions={
					<DetailActions
						menuLabel="More price actions"
						secondary={[
							{
								id: "edit",
								label: "Edit",
								name: "Edit price",
								icon: (
									<Pencil
										size={13}
										aria-hidden="true"
										data-icon="inline-start"
									/>
								),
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
									<Copy size={13} aria-hidden="true" data-icon="inline-start" />
								),
								// A price belongs to a product; once that product is deleted
								// there is nowhere to put the copy.
								disabledReason:
									readOnly ??
									(product === null ? "its product was deleted" : null),
								onSelect: () => {
									setPrefill(duplicatePriceForm(loaded));
									setDuplicating(true);
								},
							},
						]}
						menu={
							archived
								? []
								: [
										{
											id: "archive",
											label: "Archive price…",
											destructive: true,
											disabledReason: readOnly,
											onSelect: () => setArchiving(true),
										},
									]
						}
					/>
				}
			/>

			{partial === null ? null : (
				<PartialPriceAlert
					// A new partial is a new job; the last one's progress is not it.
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
					empty="This price has no tiers, so it charges nothing until it gets some. Duplicate it with a tier table, then archive this one."
				/>
			) : null}

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field label="Model" value={PRICING_MODEL_LABELS[price.model]} />
					<Field label="Billing" value={formatBilling(price)} />
					<Field
						label="Currency"
						value={<span translate="no">{price.currency.toUpperCase()}</span>}
					/>
					<Field
						label="Trial"
						hideWhenNull
						value={
							price.trialPeriodDays === null
								? null
								: `${COUNT.format(price.trialPeriodDays)} ${price.trialPeriodDays === 1 ? "day" : "days"}`
						}
					/>
					{metered ? (
						<>
							<Field label="Usage aggregation" value={aggregation} />
							<Field
								label="Meter"
								mono={meter === null}
								value={
									meter === null ? (
										price.meterId
									) : (
										<Link
											to="/meters/$id"
											params={{ id: meter.id }}
											className="domain-field__link"
											title={`Open ${meter.id}`}
										>
											{meter.name}
										</Link>
									)
								}
							/>
						</>
					) : null}
					{price.model === "PACKAGE" ? (
						<Field label="Package" value={packageRule(price)} />
					) : null}
					<Field label="Updated" value={timeValue(price.updatedAt)} />
				</FieldGrid>
			</Card>

			<TimelineCard
				events={events}
				record="price"
				viewAll={
					<Link
						to="/events"
						search={{
							...initialEventsSearch,
							objectType: "price",
							objectId: physicalId(price.id),
						}}
						className="domain-field__link"
						aria-label="View all timeline events"
					>
						View all
					</Link>
				}
			/>

			<JsonCard
				title="Metadata"
				sections={[{ label: "Metadata", value: price.metadata }]}
			/>

			<PriceEditSheet price={price} open={editing} onOpenChange={setEditing} />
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
						// The copy is the price the reader means to keep, so its page
						// is where they land; this one is a Back away for its archive.
						void navigate({
							to: "/prices/$id",
							params: { id: result.price.id },
						});
						return;
					}
					setPartial({ partial: result.partial, makeDefault });
				}}
			/>
		</DetailPage>
	);
};
