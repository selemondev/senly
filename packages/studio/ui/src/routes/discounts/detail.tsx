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
import { ArrowLeft, Pencil, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import type {
	DiscountFull,
	DiscountState,
	DiscountSummary,
	DiscountTargets,
} from "../../../../src/lanes/domain/contract";
import { JsonCode } from "../../components/json-code";
import {
	formatDate,
	formatDateTime,
	formatMoney,
	orDash,
	shortId,
} from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { useDiscount } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useBackToList } from "../customers/back-to-list";
import { useDomainClient } from "../customers/client";
import { IdChip } from "../customers/copy";
import { DomainErrorPanel } from "../customers/errors";
import { customerName } from "../customers/format";

import "../domain.css";
import { formatBilling, formatPriceAmount } from "../products/detail";
import { initialDiscountsSearch } from "./search";
import { DiscountDeleteDialog, DiscountEditSheet } from "./write";
import {
	DISCOUNT_CURRENCY,
	discountValueLabel,
	durationLabel,
} from "./write-form";

const route = getRouteApi("/discounts/$id");

export const COUNT = new Intl.NumberFormat();

const EDIT_HOTKEY: RawHotkey = { key: "E" };

/**
 * Only a code that would redeem right now reads as good news. The dead ones
 * stay quiet rather than alarming: nothing about an expired or spent code
 * is a failure, and colour is never the only carrier — the badge says which.
 */
const DISCOUNT_STATES: Record<
	DiscountState,
	{ label: string; tone: StatusTone }
> = {
	valid: { label: "Valid", tone: "positive" },
	scheduled: { label: "Scheduled", tone: "neutral" },
	expired: { label: "Expired", tone: "neutral" },
	used_up: { label: "Used up", tone: "neutral" },
	inactive: { label: "Inactive", tone: "neutral" },
};

export const DiscountStateBadge = ({
	state,
}: {
	state: DiscountState;
}): ReactElement => (
	<Badge
		variant="secondary"
		className="domain-status"
		data-tone={DISCOUNT_STATES[state].tone}
	>
		{DISCOUNT_STATES[state].label}
	</Badge>
);

/** "4 / 100" against a cap, or the bare count when there is none. */
export const redemptionsLabel = (
	discount: Pick<DiscountSummary, "timesRedeemed" | "maxUses">,
): string =>
	discount.maxUses === null
		? COUNT.format(discount.timesRedeemed)
		: `${COUNT.format(discount.timesRedeemed)} / ${COUNT.format(discount.maxUses)}`;

/** The date that decides whether a code works: its start while scheduled, else its expiry. */
export const discountExpiry = (
	discount: Pick<DiscountSummary, "state" | "startsAt" | "expiresAt">,
): { kind: "starts" | "expires"; at: string } | null => {
	if (discount.state === "scheduled" && discount.startsAt !== null) {
		return { kind: "starts", at: discount.startsAt };
	}
	return discount.expiresAt === null
		? null
		: { kind: "expires", at: discount.expiresAt };
};

/** A labelled value in a card; `—` when there is none. */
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

/**
 * One list the discount is scoped to. "All …" stands in for the list when
 * its flag is set, since the lane sends no rows then; a list cut at the
 * lane's cap says how many it left out rather than ending as if complete.
 */
const TargetField = ({
	label,
	all,
	allLabel,
	count,
	children,
}: {
	label: string;
	all: boolean;
	allLabel: string;
	count: number;
	children: ReactElement[];
}): ReactElement => {
	const hidden = count - children.length;
	return (
		<div className="domain-field">
			<span className="domain-field__label">{label}</span>
			{all ? (
				<span className="domain-field__value">{allLabel}</span>
			) : count === 0 && children.length === 0 ? (
				// Scoped, with nothing chosen: a form here refuses that, but a row
				// written some other way says so rather than showing a blank.
				<span className="domain-field__value domain-field__value--empty">
					None
				</span>
			) : (
				<ul className="domain-field__list">
					{children}
					{hidden > 0 ? (
						<li className="domain-cell--muted">{`${COUNT.format(hidden)} more`}</li>
					) : null}
				</ul>
			)}
		</div>
	);
};

const AppliesTo = ({
	discount,
	targets,
}: {
	discount: DiscountFull;
	targets: DiscountTargets;
}): ReactElement => (
	<div className="domain-fields">
		<TargetField
			label="Products"
			all={discount.appliesToAllProducts}
			allLabel="All products"
			count={targets.productCount}
		>
			{targets.products.map((product) => (
				<li key={product.id}>
					<Link
						to="/products/$id"
						params={{ id: product.id }}
						className="domain-field__link"
					>
						{product.name}
					</Link>
				</li>
			))}
		</TargetField>
		<TargetField
			label="Prices"
			all={discount.appliesToAllPrices}
			allLabel="All prices"
			count={targets.priceCount}
		>
			{targets.prices.map((price) => (
				<li key={price.id}>
					<Link
						to="/prices/$id"
						params={{ id: price.id }}
						className="domain-field__link"
					>
						{/* Two products' prices can share an amount: the name tells
						    them apart, as the prices list does. */}
						{`${price.productName ?? "Deleted product"} · ${formatPriceAmount(price)} · ${formatBilling(price)}`}
					</Link>
				</li>
			))}
		</TargetField>
		<TargetField
			label="Customers"
			all={discount.appliesToAllCustomers}
			allLabel="All customers"
			count={targets.customerCount}
		>
			{targets.customers.map((customer) => (
				<li key={customer.id}>
					<Link
						to="/customers/$id"
						params={{ id: customer.id }}
						className="domain-field__link"
					>
						{customerName(customer)}
					</Link>
				</li>
			))}
		</TargetField>
	</div>
);

/** An amount the SDK reads 0 as "no such term" for. */
const amountOr = (minorUnits: number, none: string): string =>
	minorUnits === 0 ? none : formatMoney(minorUnits, DISCOUNT_CURRENCY);

export const DiscountDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	// Off once the delete lands, before the invalidation reaches it: the
	// reader never sees a flash of "No such discount" on the way to the list.
	const [deleted, setDeleted] = useState(false);
	const detail = useDiscount(client, id, !deleted);
	const [editing, setEditing] = useState(false);
	const [removing, setRemoving] = useState(false);
	const backToList = useBackToList();
	const writable =
		detail.error === null && detail.data !== undefined && !handshake.readOnly;
	const actions = useMemo<StudioAction[]>(
		() =>
			writable
				? [
						{
							id: "discount.edit",
							label: "Edit discount",
							group: "This page",
							hotkey: EDIT_HOTKEY,
							keywords: ["update", "change", "coupon"],
							run: () => setEditing(true),
						},
						{
							id: "discount.delete",
							label: "Delete discount…",
							group: "This page",
							keywords: ["remove", "coupon"],
							run: () => setRemoving(true),
						},
					]
				: [],
		[writable],
	);
	useRegisterActions(actions);

	const back = (
		<Link
			to="/discounts"
			search={initialDiscountsSearch}
			className="domain-detail__back"
			onClick={backToList}
		>
			<ArrowLeft size={14} aria-hidden="true" />
			Discounts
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

	const { discount, targets, redemptions, events } = detail.data;
	const writeLabel = (action: string): string =>
		handshake.readOnly
			? `${action} — unavailable, this connector is read-only`
			: action;

	return (
		<div className="domain-detail">
			{back}

			<div className="domain-detail__heading">
				<div className="domain-detail__head">
					<h1 className="domain-detail__title" translate="no">
						{discount.code}
					</h1>
					<div className="domain-detail__actions">
						<Button
							variant="outline"
							size="sm"
							disabled={handshake.readOnly}
							focusableWhenDisabled
							aria-label={writeLabel("Edit")}
							onClick={() => setEditing(true)}
						>
							<Pencil size={13} aria-hidden="true" data-icon="inline-start" />
							Edit
						</Button>
						<Button
							variant="destructive"
							size="sm"
							disabled={handshake.readOnly}
							focusableWhenDisabled
							aria-label={writeLabel("Delete")}
							onClick={() => setRemoving(true)}
						>
							<Trash2 size={13} aria-hidden="true" data-icon="inline-start" />
							Delete
						</Button>
					</div>
				</div>
				<div className="domain-detail__meta">
					<DiscountStateBadge state={discount.state} />
					<IdChip id={discount.id} label="Copy discount id" />
					<span
						className="domain-detail__stamp"
						title={discount.createdAt}
					>{`Created ${formatDate(discount.createdAt)}`}</span>
				</div>
			</div>

			<Card className="domain-card">
				<h2 className="domain-card__title">Terms</h2>
				<div className="domain-fields">
					<Field label="Name">{orDash(discount.name)}</Field>
					<Field label="Description">{orDash(discount.description)}</Field>
					<Field label="Type">
						{discount.type === "PERCENTAGE" ? "Percentage" : "Fixed amount"}
					</Field>
					<Field label="Value">{discountValueLabel(discount)}</Field>
					<Field label="Minimum spend">
						{amountOr(discount.minimumAmount, "None")}
					</Field>
					<Field label="Maximum discount">
						{amountOr(discount.maximumDiscountAmount, "No cap")}
					</Field>
					<Field label="Duration">{durationLabel(discount)}</Field>
					<Field label="Starts">
						{discount.startsAt === null ? (
							"On creation"
						) : (
							<span title={discount.startsAt}>
								{formatDateTime(discount.startsAt)}
							</span>
						)}
					</Field>
					<Field label="Expires">
						{discount.expiresAt === null ? (
							"Never"
						) : (
							<span title={discount.expiresAt}>
								{formatDateTime(discount.expiresAt)}
							</span>
						)}
					</Field>
					<Field label="Redemptions">
						{discount.maxUses === null
							? `${redemptionsLabel(discount)}, no limit`
							: redemptionsLabel(discount)}
					</Field>
					<Field label="Per-customer limit">
						{COUNT.format(discount.maxUsesPerCustomer)}
					</Field>
					<Field label="First-time customers only">
						{discount.firstTimeCustomerOnly ? "Yes" : "No"}
					</Field>
					<Field label="Updated">
						<span title={discount.updatedAt ?? undefined}>
							{formatDateTime(discount.updatedAt)}
						</span>
					</Field>
				</div>
				<div className="domain-card__json">
					<h3 className="domain-card__subtitle">Metadata</h3>
					<JsonCode value={JSON.stringify(discount.metadata ?? {}, null, 2)} />
				</div>
			</Card>

			<Card className="domain-card">
				<h2 className="domain-card__title">Applies to</h2>
				<AppliesTo discount={discount} targets={targets} />
			</Card>

			<Card className="domain-card">
				<h2 className="domain-card__title">
					Redemptions
					<Badge variant="secondary">
						{COUNT.format(discount.timesRedeemed)}
					</Badge>
				</h2>
				{redemptions.length === 0 ? (
					<p className="domain-panel__empty">
						No one has redeemed this discount yet.
					</p>
				) : (
					<>
						<Table className="domain-related-table">
							<TableHeader>
								<TableRow>
									<TableHead>Customer</TableHead>
									<TableHead className="domain-cell--amount">
										Discounted
									</TableHead>
									<TableHead>Redeemed</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{redemptions.map((redemption) => (
									<TableRow key={redemption.id}>
										<TableCell>
											<Link
												to="/customers/$id"
												params={{ id: redemption.customerId }}
												className="domain-row-link"
												title={`Open ${redemption.customerId}`}
											>
												<span className="domain-row-link__id" translate="no">
													{shortId(redemption.customerId)}
												</span>
											</Link>
										</TableCell>
										<TableCell className="domain-cell--amount">
											{formatMoney(
												redemption.discountAmount,
												DISCOUNT_CURRENCY,
											)}
										</TableCell>
										<TableCell title={redemption.createdAt}>
											{formatDateTime(redemption.createdAt)}
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
						{discount.timesRedeemed > redemptions.length ? (
							<p className="domain-panel__empty">
								{`Showing the newest ${COUNT.format(redemptions.length)} of ${COUNT.format(discount.timesRedeemed)} redemptions.`}
							</p>
						) : null}
					</>
				)}
			</Card>

			<Card className="domain-card">
				<h2 className="domain-card__title">
					Timeline
					<Badge variant="secondary">{events.length}</Badge>
				</h2>
				{events.length === 0 ? (
					<p className="domain-panel__empty">
						No events reference this discount yet.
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

			<DiscountEditSheet
				discount={discount}
				open={editing}
				onOpenChange={setEditing}
			/>
			<DiscountDeleteDialog
				discount={discount}
				open={removing}
				onOpenChange={setRemoving}
				onDeleted={() => {
					setDeleted(true);
					void navigate({ to: "/discounts", search: initialDiscountsSearch });
				}}
			/>
		</div>
	);
};
