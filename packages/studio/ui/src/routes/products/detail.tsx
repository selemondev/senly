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
import { toast } from "@senly/ui/toast";
import { getRouteApi, Link } from "@tanstack/react-router";
import {
	Archive,
	ArchiveRestore,
	ArrowLeft,
	ExternalLink,
	LoaderCircle,
	Pencil,
	Trash2,
} from "lucide-react";
import { useState } from "react";
import type { ReactElement, ReactNode } from "react";

import type {
	BillingInterval,
	PriceSummary,
	PricingModel,
} from "../../../../src/lanes/domain/contract";
import { JsonCode } from "../../components/json-code";
import {
	formatDate,
	formatDateTime,
	formatMoney,
	orDash,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import { useProduct, useUnarchiveProduct } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useBackToList } from "../customers/back-to-list";
import { useDomainClient } from "../customers/client";
import { IdChip } from "../customers/copy";
import { DomainErrorPanel } from "../customers/errors";

import "../domain.css";
import { encodeFilter, initialTableSearch } from "../database/search";
import { initialProductsSearch } from "./search";
import {
	ProductArchiveDialog,
	ProductDeleteDialog,
	ProductEditDialog,
} from "./write";

const route = getRouteApi("/products/$id");

/** The Stripe names for the SDK's pricing models (spec Ruling 3). */
export const PRICING_MODEL_LABELS: Record<PricingModel, string> = {
	FLAT: "Standard",
	PER_UNIT: "Per unit",
	PACKAGE: "Package",
	TIERED: "Graduated",
	VOLUME: "Volume",
};

const INTERVAL_NAMES: Record<BillingInterval, [string, string]> = {
	DAY: ["day", "days"],
	WEEK: ["week", "weeks"],
	MONTH: ["month", "months"],
	YEAR: ["year", "years"],
};

/**
 * What a price charges, as one cell. The tiered models carry no unit amount —
 * their amounts live in tiers the summary does not hold — so they are named
 * rather than priced.
 */
export const formatPriceAmount = (price: PriceSummary): string => {
	if (price.model === "TIERED") return "Tiered";
	if (price.model === "VOLUME") return "Volume";
	if (price.unitAmount === null) return "—";
	const amount = formatMoney(price.unitAmount, price.currency);
	if (price.model === "PER_UNIT") return `${amount} per unit`;
	if (price.model === "PACKAGE") return `${amount} per package`;
	return amount;
};

/** How often a price bills: "One-time", "Every month", "Every 3 months". */
export const formatBilling = (price: PriceSummary): string => {
	if (price.type === "ONE_TIME") return "One-time";
	let period: string | null = null;
	if (price.billingInterval !== null) {
		const [one, many] = INTERVAL_NAMES[price.billingInterval];
		const count = price.billingIntervalCount ?? 1;
		period = count === 1 ? `every ${one}` : `every ${count} ${many}`;
	}
	if (price.type === "METERED") {
		return period === null ? "Metered" : `Metered, ${period}`;
	}
	return period === null
		? "Recurring"
		: `${period.charAt(0).toUpperCase()}${period.slice(1)}`;
};

/**
 * A labelled field in the Details card; `—` when the value is absent. A value
 * that carries an `id` stays on one line, cut with an ellipsis and whole in
 * its title.
 */
const Field = ({
	label,
	id,
	children,
}: {
	label: string;
	id?: string | null;
	children: ReactNode;
}): ReactElement => (
	<div className="domain-field">
		<span className="domain-field__label">{label}</span>
		<span
			className={
				(id ?? "") !== ""
					? "domain-field__value domain-field__value--truncate"
					: "domain-field__value"
			}
			title={id ?? undefined}
		>
			{children}
		</span>
	</div>
);

/** A field holding several values, one per line. */
const ListField = ({
	label,
	children,
}: {
	label: string;
	children: ReactNode[];
}): ReactElement => (
	<div className="domain-field">
		<span className="domain-field__label">{label}</span>
		{children.length === 0 ? (
			<span className="domain-field__value domain-field__value--empty">—</span>
		) : (
			<ul className="domain-field__list">{children}</ul>
		)}
	</div>
);

/**
 * A price row. Prices have no page of their own until PR C, so the amount
 * links into the database explorer filtered to the one physical row — the
 * explorer filters the `uuid` column, so the `price_` prefix comes off.
 */
const PriceRow = ({ price }: { price: PriceSummary }): ReactElement => {
	const rowId = price.id.slice(price.id.indexOf("_") + 1);
	// Archived outranks inactive: an archived price is also inactive.
	const status =
		price.archivedAt !== null
			? "Archived"
			: price.active
				? "Active"
				: "Inactive";
	return (
		<TableRow>
			<TableCell>
				<span className="domain-chip-group">
					<Link
						to="/database/$table"
						params={{ table: "prices" }}
						search={{
							...initialTableSearch("public"),
							filter: [
								encodeFilter({ column: "id", operator: "eq", value: rowId }),
							],
						}}
						className="domain-row-link"
						title={`Open prices row ${rowId}`}
					>
						{formatPriceAmount(price)}
						<ExternalLink size={11} aria-hidden="true" />
					</Link>
					{price.isDefault ? <Badge variant="outline">Default</Badge> : null}
				</span>
			</TableCell>
			<TableCell className="domain-cell--muted">
				{PRICING_MODEL_LABELS[price.model]}
			</TableCell>
			<TableCell className="domain-cell--muted">
				{formatBilling(price)}
			</TableCell>
			<TableCell>
				<Badge
					variant="secondary"
					className="domain-status"
					data-tone={statusTone(status)}
				>
					{status}
				</Badge>
			</TableCell>
			<TableCell title={price.createdAt}>
				{formatDate(price.createdAt)}
			</TableCell>
		</TableRow>
	);
};

/** "Delete" needs a reason in its name whenever it cannot be pressed. */
const deleteLabel = (readOnly: boolean, activePrices: number): string => {
	if (readOnly) return "Delete — unavailable, this connector is read-only";
	if (activePrices === 1) {
		return "Delete product — archive its 1 active price first";
	}
	if (activePrices > 1) {
		return `Delete product — archive its ${activePrices} active prices first`;
	}
	return "Delete";
};

export const ProductDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	// Off once the delete lands, before the invalidation reaches it: the
	// reader never sees a flash of "No such product" on the way to the list.
	const [deleted, setDeleted] = useState(false);
	const detail = useProduct(client, id, !deleted);
	const unarchive = useUnarchiveProduct(client, id);
	const [editing, setEditing] = useState(false);
	const [archiving, setArchiving] = useState(false);
	const [removing, setRemoving] = useState(false);
	const [showArchived, setShowArchived] = useState(false);
	const backToList = useBackToList();

	const back = (
		<Link
			to="/products"
			search={initialProductsSearch}
			className="domain-detail__back"
			onClick={backToList}
		>
			<ArrowLeft size={14} aria-hidden="true" />
			Products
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

	const { product, prices, archivedPrices, archivedPriceCount, events } =
		detail.data;
	const activePrices = prices.filter((price) => price.active).length;
	const rows = showArchived ? [...prices, ...archivedPrices] : prices;
	const writeLabel = (action: string): string =>
		handshake.readOnly
			? `${action} — unavailable, this connector is read-only`
			: action;

	const restore = (): void => {
		unarchive.mutate(undefined, {
			onSuccess: () => {
				toast({
					title: "Product unarchived",
					description: "Its prices stay inactive until you activate them.",
				});
			},
		});
	};

	return (
		<div className="domain-detail">
			{back}

			<div className="domain-detail__heading">
				<div className="domain-detail__head">
					<h1 className="domain-detail__title">{product.name}</h1>
					<div className="domain-detail__actions">
						<Button
							variant="outline"
							size="sm"
							disabled={handshake.readOnly}
							aria-label={writeLabel("Edit")}
							onClick={() => setEditing(true)}
						>
							<Pencil size={13} aria-hidden="true" data-icon="inline-start" />
							Edit
						</Button>
						{product.active ? (
							<Button
								variant="outline"
								size="sm"
								disabled={handshake.readOnly}
								aria-label={writeLabel("Archive")}
								onClick={() => setArchiving(true)}
							>
								<Archive
									size={13}
									aria-hidden="true"
									data-icon="inline-start"
								/>
								Archive
							</Button>
						) : (
							<Button
								variant="outline"
								size="sm"
								disabled={handshake.readOnly || unarchive.isPending}
								aria-busy={unarchive.isPending}
								aria-label={writeLabel("Unarchive")}
								onClick={restore}
							>
								{unarchive.isPending ? (
									<LoaderCircle
										size={13}
										className="domain-spin"
										aria-hidden="true"
										data-icon="inline-start"
									/>
								) : (
									<ArchiveRestore
										size={13}
										aria-hidden="true"
										data-icon="inline-start"
									/>
								)}
								Unarchive
							</Button>
						)}
						<Button
							variant="destructive"
							size="sm"
							disabled={handshake.readOnly || activePrices > 0}
							// The reason lives in the name, so a keyboard reader has to be
							// able to land on the button to hear it.
							focusableWhenDisabled
							aria-label={deleteLabel(handshake.readOnly, activePrices)}
							onClick={() => setRemoving(true)}
						>
							<Trash2 size={13} aria-hidden="true" data-icon="inline-start" />
							Delete
						</Button>
					</div>
				</div>
				<div className="domain-detail__meta">
					<Badge
						variant="secondary"
						className="domain-status"
						data-tone={product.active ? "positive" : "neutral"}
					>
						{product.active ? "Active" : "Archived"}
					</Badge>
					<IdChip id={product.id} label="Copy product id" />
					<span
						className="domain-detail__stamp"
						title={product.createdAt}
					>{`Created ${formatDate(product.createdAt)}`}</span>
				</div>
			</div>

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<div className="domain-fields">
					<Field label="Description">{orDash(product.description)}</Field>
					<Field label="Type">
						{product.type === null
							? "—"
							: product.type === "good"
								? "Good"
								: "Service"}
					</Field>
					<Field label="URL" id={product.url}>
						{product.url === null ? (
							"—"
						) : (
							<a
								className="domain-field__link"
								href={product.url}
								target="_blank"
								rel="noreferrer"
							>
								{product.url}
							</a>
						)}
					</Field>
					<Field label="Shippable">
						{product.shippable === null
							? "—"
							: product.shippable
								? "Yes"
								: "No"}
					</Field>
					<Field label="Package dimensions">
						{product.packageDimensions === null
							? "—"
							: `Height ${product.packageDimensions.height}, length ${product.packageDimensions.length}, width ${product.packageDimensions.width}, weight ${product.packageDimensions.weight}`}
					</Field>
					<Field label="Tax">
						{product.tax === null ? "—" : String(product.tax)}
					</Field>
					<Field label="Created">
						<span title={product.createdAt}>
							{formatDateTime(product.createdAt)}
						</span>
					</Field>
					<Field label="Updated">
						<span title={product.updatedAt ?? undefined}>
							{formatDateTime(product.updatedAt)}
						</span>
					</Field>
					<ListField label="Marketing features">
						{product.marketingFeatures.map((feature, index) => (
							// Feature names need not be unique, so position is the key.
							<li key={index}>{feature.name}</li>
						))}
					</ListField>
					<ListField label="Images">
						{product.images.map((image) => (
							<li key={image}>
								<a
									className="domain-field__link"
									href={image}
									target="_blank"
									rel="noreferrer"
								>
									{image}
								</a>
							</li>
						))}
					</ListField>
				</div>
				<div className="domain-card__json">
					<h3 className="domain-card__subtitle">Metadata</h3>
					<JsonCode value={JSON.stringify(product.metadata ?? {}, null, 2)} />
				</div>
			</Card>

			<Card className="domain-card">
				<h2 className="domain-card__title">
					Prices
					<Badge variant="secondary">{prices.length}</Badge>
				</h2>
				{/* Always rendered, so the toggle's aria-controls names a real
				    element even when every price is archived and hidden. */}
				<div className="domain-card__region" id="product-prices">
					{rows.length === 0 ? (
						<p className="domain-panel__empty">
							{archivedPriceCount === 0
								? "No prices on this product yet."
								: "Every price on this product is archived."}
						</p>
					) : (
						<Table className="domain-related-table">
							<TableHeader>
								<TableRow>
									<TableHead>Price</TableHead>
									<TableHead>Model</TableHead>
									<TableHead>Billing</TableHead>
									<TableHead>Status</TableHead>
									<TableHead>Created</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{rows.map((price) => (
									<PriceRow key={price.id} price={price} />
								))}
							</TableBody>
						</Table>
					)}
					{showArchived && archivedPriceCount > archivedPrices.length ? (
						<p className="domain-panel__empty">
							{`Showing the newest ${archivedPrices.length} of ${archivedPriceCount} archived prices.`}
						</p>
					) : null}
				</div>
				{archivedPriceCount === 0 ? null : (
					<Button
						variant="ghost"
						size="sm"
						className="domain-card__toggle"
						aria-expanded={showArchived}
						aria-controls="product-prices"
						onClick={() => setShowArchived(!showArchived)}
					>
						{showArchived
							? `Hide archived (${archivedPriceCount})`
							: `Show archived (${archivedPriceCount})`}
					</Button>
				)}
			</Card>

			<Card className="domain-card">
				<h2 className="domain-card__title">
					Timeline
					<Badge variant="secondary">{events.length}</Badge>
				</h2>
				{events.length === 0 ? (
					<p className="domain-panel__empty">
						No events reference this product yet.
					</p>
				) : (
					<Table className="domain-related-table">
						<TableHeader>
							<TableRow>
								<TableHead>Event</TableHead>
								<TableHead>Type</TableHead>
								<TableHead className="domain-cell--amount">Attempts</TableHead>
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
									<TableCell
										className="domain-cell--amount"
										title={`Attempts: ${event.successfulDeliveries} succeeded, ${event.failedDeliveries} failed`}
									>
										{event.successfulDeliveries} / {event.failedDeliveries}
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

			<ProductEditDialog
				product={product}
				defaultPriceOptions={prices
					// The current default stays listed even when inactive, so the
					// select can name what is chosen rather than show a bare id.
					.filter((price) => price.active || price.isDefault)
					.map((price) => ({
						id: price.id,
						label: `${formatPriceAmount(price)} · ${formatBilling(price)}`,
					}))}
				open={editing}
				onOpenChange={setEditing}
			/>
			<ProductArchiveDialog
				product={product}
				priceCount={prices.length}
				open={archiving}
				onOpenChange={setArchiving}
			/>
			<ProductDeleteDialog
				product={product}
				open={removing}
				onOpenChange={setRemoving}
				onDeleted={() => {
					setDeleted(true);
					void navigate({ to: "/products", search: initialProductsSearch });
				}}
			/>
		</div>
	);
};
