import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Archive, ArrowLeft, Copy, ExternalLink, Pencil } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import type {
	PriceFull,
	PriceSummary,
	PriceTier,
} from "../../../../src/lanes/domain/contract";
import { JsonCode } from "../../components/json-code";
import {
	formatDate,
	formatDateTime,
	formatMoney,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import { usePrice } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useBackToList } from "../customers/back-to-list";
import { useDomainClient } from "../customers/client";
import { IdChip } from "../customers/copy";
import { DomainErrorPanel } from "../customers/errors";

import "../domain.css";
import { encodeFilter, initialTableSearch } from "../database/search";
import {
	formatBilling,
	formatPriceAmount,
	PRICING_MODEL_LABELS,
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

/** Archived outranks inactive: an archived price is also inactive. */
export const priceStatus = (price: PriceSummary): string =>
	price.archivedAt !== null ? "Archived" : price.active ? "Active" : "Inactive";

/** A labelled value in the Details card; `—` when there is none. */
const Field = ({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}): ReactElement => (
	<div className="domain-field">
		<span className="domain-field__label">{label}</span>
		<span className="domain-field__value">{children}</span>
	</div>
);

/** "Every 10 units, rounded up": a package price's quantity rule. */
const packageRule = (price: PriceFull): string => {
	const { divideBy, round } = price.transformQuantity;
	if (divideBy === null) return "—";
	const rounding = QUANTITY_ROUNDINGS.find(
		(option) => option.rounding === round,
	)?.label;
	const size = `Every ${COUNT.format(divideBy)} ${divideBy === 1 ? "unit" : "units"}`;
	return rounding === undefined
		? size
		: `${size}, ${rounding.toLocaleLowerCase()}`;
};

/**
 * The tier table as it bills: each row's first unit is one past the bound
 * above it, and the unbounded row — last, whatever order the read returned —
 * runs to "and above".
 */
const TiersTable = ({
	tiers,
	currency,
}: {
	tiers: PriceTier[];
	currency: string;
}): ReactElement => {
	const ordered = [...tiers].sort(
		(a, b) =>
			(a.upTo ?? Number.POSITIVE_INFINITY) -
			(b.upTo ?? Number.POSITIVE_INFINITY),
	);
	return (
		<Table className="domain-related-table">
			<TableHeader>
				<TableRow>
					<TableHead className="domain-cell--amount">From</TableHead>
					<TableHead className="domain-cell--amount">Up to</TableHead>
					<TableHead className="domain-cell--amount">Per unit</TableHead>
					<TableHead className="domain-cell--amount">Flat fee</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{ordered.map((tier, index) => {
					const from = index === 0 ? 1 : (ordered[index - 1]?.upTo ?? 0) + 1;
					return (
						<TableRow key={tier.upTo ?? "open"}>
							<TableCell className="domain-cell--amount">
								{COUNT.format(from)}
							</TableCell>
							<TableCell className="domain-cell--amount">
								{tier.upTo === null ? "and above" : COUNT.format(tier.upTo)}
							</TableCell>
							<TableCell className="domain-cell--amount">
								{formatMoney(tier.unitAmount, currency)}
							</TableCell>
							<TableCell className="domain-cell--amount">
								{tier.flatAmount === 0
									? "—"
									: formatMoney(tier.flatAmount, currency)}
							</TableCell>
						</TableRow>
					);
				})}
			</TableBody>
		</Table>
	);
};

export const PriceDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = usePrice(client, id);
	const [editing, setEditing] = useState(false);
	const [archiving, setArchiving] = useState(false);
	const [duplicating, setDuplicating] = useState(false);
	const [prefill, setPrefill] = useState<PriceFormValues | undefined>();
	const [partial, setPartial] = useState<{
		partial: PartialPrice;
		makeDefault: boolean;
	} | null>(null);
	const backToList = useBackToList();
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
		<Link
			to="/prices"
			search={initialPricesSearch}
			className="domain-detail__back"
			onClick={backToList}
		>
			<ArrowLeft size={14} aria-hidden="true" />
			Prices
		</Link>
	);

	if (detail.error !== null) {
		return (
			<div className="domain-detail">
				{back}
				<DomainErrorPanel
					error={detail.error}
					onRetry={() => {
						void detail.refetch();
					}}
				/>
			</div>
		);
	}

	if (detail.data === undefined) {
		return (
			<div className="domain-detail" aria-busy="true">
				{back}
				<div className="domain-detail__heading">
					<Skeleton className="domain-line domain-line--title" />
					<Skeleton className="domain-line domain-line--id" />
				</div>
				<Skeleton className="domain-detail__skeleton" />
			</div>
		);
	}

	const loaded = detail.data;
	const { price, tiers, product, meter, events } = loaded;
	const status = priceStatus(price);
	const archived = price.archivedAt !== null;
	const tiered = price.model === "TIERED" || price.model === "VOLUME";
	const aggregation =
		price.usageAggregation === null
			? "—"
			: (USAGE_AGGREGATIONS.find(
					(option) => option.aggregation === price.usageAggregation,
				)?.label ?? price.usageAggregation);
	const readOnlyReason = "unavailable, this connector is read-only";
	const editLabel = handshake.readOnly
		? `Edit — ${readOnlyReason}`
		: archived
			? "Edit — an archived price can't change"
			: "Edit";
	// A price belongs to a product; once that product is deleted there is
	// nowhere to put the copy.
	const duplicateLabel = handshake.readOnly
		? `Duplicate — ${readOnlyReason}`
		: product === null
			? "Duplicate — its product was deleted"
			: "Duplicate";

	return (
		<div className="domain-detail">
			{back}

			<div className="domain-detail__heading">
				<div className="domain-detail__head">
					<h1 className="domain-detail__title">{formatPriceAmount(price)}</h1>
					<div className="domain-detail__actions">
						<Button
							variant="outline"
							size="sm"
							disabled={handshake.readOnly || archived}
							focusableWhenDisabled
							aria-label={editLabel}
							onClick={() => setEditing(true)}
						>
							<Pencil size={13} aria-hidden="true" data-icon="inline-start" />
							Edit
						</Button>
						<Button
							variant="outline"
							size="sm"
							disabled={handshake.readOnly || product === null}
							focusableWhenDisabled
							aria-label={duplicateLabel}
							onClick={() => {
								setPrefill(duplicatePriceForm(loaded));
								setDuplicating(true);
							}}
						>
							<Copy size={13} aria-hidden="true" data-icon="inline-start" />
							Duplicate
						</Button>
						{archived ? null : (
							<Button
								variant="outline"
								size="sm"
								disabled={handshake.readOnly}
								aria-label={
									handshake.readOnly ? `Archive — ${readOnlyReason}` : "Archive"
								}
								onClick={() => setArchiving(true)}
							>
								<Archive
									size={13}
									aria-hidden="true"
									data-icon="inline-start"
								/>
								Archive
							</Button>
						)}
					</div>
				</div>
				<div className="domain-detail__meta">
					<Badge
						variant="secondary"
						className="domain-status"
						data-tone={statusTone(status)}
					>
						{status}
					</Badge>
					{price.isDefault ? <Badge variant="outline">Default</Badge> : null}
					<IdChip id={price.id} label="Copy price id" />
					<span
						className="domain-detail__stamp"
						title={price.createdAt}
					>{`Created ${formatDate(price.createdAt)}`}</span>
				</div>
			</div>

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

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<div className="domain-fields">
					<Field label="Model">{PRICING_MODEL_LABELS[price.model]}</Field>
					<Field label="Billing">{formatBilling(price)}</Field>
					<Field label="Currency">
						<span translate="no">{price.currency.toUpperCase()}</span>
					</Field>
					<Field label="Trial">
						{price.trialPeriodDays === null
							? "—"
							: `${COUNT.format(price.trialPeriodDays)} ${price.trialPeriodDays === 1 ? "day" : "days"}`}
					</Field>
					<Field label="Usage aggregation">{aggregation}</Field>
					<Field label="Package">{packageRule(price)}</Field>
					<Field label="Meter">
						{meter === null ? (
							price.meterId === null ? (
								"—"
							) : (
								<span translate="no">{price.meterId}</span>
							)
						) : (
							// Meters have no page; the explorer shows the row, filtered on
							// the uuid the public id wraps.
							<Link
								to="/database/$table"
								params={{ table: "meters" }}
								search={{
									...initialTableSearch("public"),
									filter: [
										encodeFilter({
											column: "id",
											operator: "eq",
											value: meter.id.slice(meter.id.indexOf("_") + 1),
										}),
									],
								}}
								className="domain-row-link"
								title={`Open meters row for ${meter.id}`}
							>
								{meter.name}
								<ExternalLink size={11} aria-hidden="true" />
							</Link>
						)}
					</Field>
					<Field label="Created">
						<span title={price.createdAt}>
							{formatDateTime(price.createdAt)}
						</span>
					</Field>
					<Field label="Updated">
						<span title={price.updatedAt ?? undefined}>
							{formatDateTime(price.updatedAt)}
						</span>
					</Field>
				</div>
				<div className="domain-card__json">
					<h3 className="domain-card__subtitle">Metadata</h3>
					<JsonCode value={JSON.stringify(price.metadata ?? {}, null, 2)} />
				</div>
			</Card>

			{tiered ? (
				<Card className="domain-card">
					<h2 className="domain-card__title">
						Tiers
						<Badge variant="secondary">{tiers.length}</Badge>
					</h2>
					{tiers.length === 0 ? (
						<p className="domain-panel__empty">
							This price has no tiers, so it charges nothing until it gets some.
							Duplicate it with a tier table, then archive this one.
						</p>
					) : (
						<TiersTable tiers={tiers} currency={price.currency} />
					)}
				</Card>
			) : null}

			<Card className="domain-card">
				<h2 className="domain-card__title">Product</h2>
				<div className="domain-fields">
					<Field label="Name">
						{product === null ? (
							"Deleted product"
						) : (
							<Link
								to="/products/$id"
								params={{ id: product.id }}
								className="domain-row-link"
							>
								{product.name}
							</Link>
						)}
					</Field>
					{product === null ? null : (
						<>
							<Field label="Status">
								<Badge
									variant="secondary"
									className="domain-status"
									data-tone={product.active ? "positive" : "neutral"}
								>
									{product.active ? "Active" : "Archived"}
								</Badge>
							</Field>
							<Field label="Default price">
								{product.defaultPrice === null
									? "—"
									: product.defaultPrice.id === price.id
										? "This price"
										: `${formatPriceAmount(product.defaultPrice)} · ${formatBilling(product.defaultPrice)}`}
							</Field>
						</>
					)}
				</div>
			</Card>

			<Card className="domain-card">
				<h2 className="domain-card__title">
					Timeline
					<Badge variant="secondary">{events.length}</Badge>
				</h2>
				{events.length === 0 ? (
					<p className="domain-panel__empty">
						No events reference this price yet.
					</p>
				) : (
					<Table className="domain-related-table">
						<TableHeader>
							<TableRow>
								<TableHead>Event</TableHead>
								<TableHead>Type</TableHead>
								<TableHead className="domain-cell--amount">Succeeded</TableHead>
								<TableHead className="domain-cell--amount">Failed</TableHead>
								<TableHead>Created</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{events.map((event) => (
								<TableRow key={event.id}>
									<TableCell>
										<Link
											to="/events/$id"
											params={{ id: event.id }}
											className="domain-row-link"
											title={`Open ${event.id}`}
										>
											<span className="domain-row-link__id" translate="no">
												{shortId(event.id)}
											</span>
										</Link>
									</TableCell>
									<TableCell className="domain-cell--muted">
										{event.type}
									</TableCell>
									<TableCell className="domain-cell--amount">
										{COUNT.format(event.successfulDeliveries)}
									</TableCell>
									<TableCell className="domain-cell--amount">
										{COUNT.format(event.failedDeliveries)}
									</TableCell>
									<TableCell title={event.createdAt}>
										{formatDateTime(event.createdAt)}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</Card>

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
		</div>
	);
};
