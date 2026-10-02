import { Badge } from "@senly/ui/badge";
import { Card } from "@senly/ui/card";
import { toast } from "@senly/ui/toast";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Pencil } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { DETAIL_RELATED_LIMIT } from "../../../../src/lanes/domain/contract";
import type {
	DiscountFull,
	DiscountRedemption,
	DiscountState,
	DiscountSummary,
	DiscountTargets,
} from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import {
	Field,
	FieldGrid,
	FieldGroup,
	timeValue,
} from "../../components/detail-fields";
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
import { TimeCell } from "../../components/time-cell";
import { physicalId, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatMoney, shortId } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { useDiscount, useUpdateDiscount } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { customerName } from "../customers/format";

import "../domain.css";
import { initialEventsSearch } from "../events/search";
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

/**
 * One list the discount is scoped to. "All …" stands in for the list when
 * its flag is set, since the lane sends no rows then; a list cut at the
 * lane's cap says how many it left out rather than ending as if complete.
 */
const targetValue = (
	all: boolean,
	allLabel: string,
	count: number,
	items: ReactElement[],
): ReactNode => {
	if (all) return allLabel;
	// Scoped with nothing chosen: a form here refuses that, but a row written
	// some other way reads as the muted dash rather than a blank.
	if (count === 0 && items.length === 0) return null;
	const hidden = count - items.length;
	return (
		<ul className="domain-field__list">
			{items}
			{hidden > 0 ? (
				<li className="domain-cell--muted">{`${COUNT.format(hidden)} more`}</li>
			) : null}
		</ul>
	);
};

const AppliesTo = ({
	discount,
	targets,
}: {
	discount: DiscountFull;
	targets: DiscountTargets;
}): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">Applies to</h2>
		<FieldGrid>
			<Field
				label="Products"
				value={targetValue(
					discount.appliesToAllProducts,
					"All products",
					targets.productCount,
					targets.products.map((product) => (
						<li key={product.id}>
							<Link
								to="/products/$id"
								params={{ id: product.id }}
								className="domain-field__link"
							>
								{product.name}
							</Link>
						</li>
					)),
				)}
			/>
			<Field
				label="Prices"
				value={targetValue(
					discount.appliesToAllPrices,
					"All prices",
					targets.priceCount,
					targets.prices.map((price) => (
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
					)),
				)}
			/>
			<Field
				label="Customers"
				value={targetValue(
					discount.appliesToAllCustomers,
					"All customers",
					targets.customerCount,
					targets.customers.map((customer) => (
						<li key={customer.id}>
							<Link
								to="/customers/$id"
								params={{ id: customer.id }}
								className="domain-field__link"
							>
								{customerName(customer)}
							</Link>
						</li>
					)),
				)}
			/>
		</FieldGrid>
	</Card>
);

/** An amount the SDK reads 0 as "no such term" for. */
const amountOr = (minorUnits: number, none: string): string =>
	minorUnits === 0 ? none : formatMoney(minorUnits, DISCOUNT_CURRENCY);

const REDEMPTION_COLUMNS: ReadonlyArray<DomainColumn<DiscountRedemption>> = [
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 1,
		cell: (redemption) => (
			<Link
				to="/customers/$id"
				params={{ id: redemption.customerId }}
				className="domain-row-link"
				title={redemption.customerId}
			>
				<span className="domain-row-link__id" translate="no">
					{shortId(redemption.customerId)}
				</span>
			</Link>
		),
	},
	{
		id: "redeemed",
		header: "Redeemed",
		kind: "datetime",
		priority: 2,
		cell: (redemption) => <TimeCell iso={redemption.createdAt} />,
	},
	{
		id: "discounted",
		header: "Discounted",
		kind: "money",
		priority: 1,
		cell: (redemption) =>
			formatMoney(redemption.discountAmount, DISCOUNT_CURRENCY),
	},
];

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 13 },
	{ kind: "fields", title: "Applies to", count: 3 },
	{ kind: "table", title: "Redemptions", rows: 3 },
	{ kind: "table", title: "Timeline", rows: 3 },
];

export const DiscountDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	// Off once the delete lands, before the invalidation reaches it: the
	// reader never sees a flash of "No such discount" on the way to the list.
	const [deleted, setDeleted] = useState(false);
	const detail = useDiscount(client, id, !deleted);
	const update = useUpdateDiscount(client, id);
	const [editing, setEditing] = useState(false);
	const [removing, setRemoving] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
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
		<DetailBackLink to="/discounts" search={initialDiscountsSearch}>
			Discounts
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Discounts"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}

	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { discount, targets, redemptions, events } = detail.data;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const toggle = discount.active ? "Deactivate" : "Activate";

	return (
		<DetailPage title={discount.code} section="Discounts">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={<span translate="no">{discount.code}</span>}
				status={<DiscountStateBadge state={discount.state} />}
				meta={[
					<DetailStamp key="terms">
						{`${discountValueLabel(discount)} off · ${durationLabel(discount)}`}
					</DetailStamp>,
					<CreatedStamp key="created" iso={discount.createdAt} />,
				]}
				id={discount.id}
				idLabel="Copy discount id"
				actions={
					<DetailActions
						menuLabel="More discount actions"
						secondary={[
							{
								id: "edit",
								label: "Edit",
								name: "Edit discount",
								icon: (
									<Pencil
										size={13}
										aria-hidden="true"
										data-icon="inline-start"
									/>
								),
								disabledReason: readOnly,
								onSelect: () => setEditing(true),
							},
							{
								id: "active",
								label: toggle,
								name: `${toggle} ${discount.code}`,
								disabledReason: readOnly,
								pending: update.isPending,
								onSelect: () =>
									update.mutate(
										{ active: !discount.active },
										{
											onSuccess: () =>
												toast({
													title: discount.active
														? "Discount deactivated"
														: "Discount activated",
													description: discount.code,
												}),
										},
									),
							},
						]}
						menu={[
							{
								id: "delete",
								label: "Delete discount…",
								destructive: true,
								disabledReason: readOnly,
								onSelect: () => setRemoving(true),
							},
						]}
					/>
				}
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGroup title="Discount">
					<Field label="Value" value={discountValueLabel(discount)} />
					<Field
						label="Type"
						value={
							discount.type === "PERCENTAGE" ? "Percentage" : "Fixed amount"
						}
					/>
					<Field label="Duration" value={durationLabel(discount)} />
					<Field
						label="Minimum spend"
						value={amountOr(discount.minimumAmount, "None")}
					/>
					<Field
						label="Maximum discount"
						value={amountOr(discount.maximumDiscountAmount, "No cap")}
					/>
				</FieldGroup>
				<FieldGroup title="Availability">
					<Field
						label="Starts"
						value={
							discount.startsAt === null
								? "On creation"
								: timeValue(discount.startsAt)
						}
					/>
					<Field
						label="Expires"
						value={
							discount.expiresAt === null
								? "Never"
								: timeValue(discount.expiresAt)
						}
					/>
					<Field
						label="Redemptions"
						value={
							discount.maxUses === null
								? `${redemptionsLabel(discount)}, no limit`
								: redemptionsLabel(discount)
						}
					/>
					<Field
						label="Per-customer limit"
						value={COUNT.format(discount.maxUsesPerCustomer)}
					/>
					<Field
						label="First-time only"
						value={discount.firstTimeCustomerOnly ? "Yes" : "No"}
					/>
				</FieldGroup>
				<FieldGroup title="About">
					<Field label="Name" value={discount.name} />
					<Field label="Description" value={discount.description} />
					<Field label="Updated" value={timeValue(discount.updatedAt)} />
				</FieldGroup>
			</Card>

			<AppliesTo discount={discount} targets={targets} />

			<RelatedCard
				title="Redemptions"
				columns={REDEMPTION_COLUMNS}
				rows={redemptions}
				total={discount.timesRedeemed}
				limit={DETAIL_RELATED_LIMIT}
				empty="No one has redeemed this discount yet."
			/>

			<TimelineCard
				events={events}
				record="discount"
				viewAll={
					<Link
						to="/events"
						search={{
							...initialEventsSearch,
							objectType: "discount",
							objectId: physicalId(discount.id),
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
				sections={[{ label: "Metadata", value: discount.metadata }]}
			/>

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
		</DetailPage>
	);
};
