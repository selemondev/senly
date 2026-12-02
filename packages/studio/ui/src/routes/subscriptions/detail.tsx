import { Button } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type {
	SubscriptionItem,
	SubscriptionPastDue,
	SubscriptionStatus,
} from "../../../../src/lanes/domain/contract";
import type { RelatedRow } from "../../../../src/lanes/domain/related/contract";
import { DetailActions } from "../../components/detail-actions";
import type {
	DetailAction,
	DetailMenuItem,
} from "../../components/detail-actions";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import {
	AttentionBanner,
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
	PAYMENT_INTENT_TABLE_COLUMNS,
	RelatedCard,
} from "../../components/related-cards";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import { RelatedPagedTable } from "../../components/related-table";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	formatDate,
	formatDateTime,
	formatMoney,
	shortId,
	SUBSCRIPTION_STATUS_TONES,
} from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { useSubscription } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { BALANCE_HISTORY_ANCHOR } from "../customers/balance";

import "../domain.css";
import { useDomainClient } from "../customers/client";
import { INVOICE_TABLE_COLUMNS } from "../customers/related-columns";
import { attemptOf, nextAttempt } from "../invoices/format";
import {
	INVOICE_FILTER_LABELS,
	PAYMENT_INTENT_FILTER_LABELS,
	ZonedTime,
} from "../invoices/related";
import { COLLECTION_METHOD_LABELS } from "../invoices/write-form";
import { cancelsAtPeriodEnd, subscriptionActionsFor } from "./actions";
import type { SubscriptionAction } from "./actions";
import {
	formatBilledAmount,
	formatBilledCadence,
	formatPlanAmount,
	planAmountTitle,
	SUBSCRIPTION_STATUS_LABELS,
} from "./format";
import {
	BENEFIT_GRANT_FILTER_LABELS,
	SUBSCRIPTION_BENEFIT_GRANT_COLUMNS,
	SubscriptionDiscountsCard,
	SubscriptionNextCard,
	SubscriptionUpcomingCard,
	SubscriptionUsageCard,
} from "./related";
import { initialSubscriptionsSearch } from "./search";
import {
	SubscriptionCancelChangeDialog,
	SubscriptionCancelDialog,
	SubscriptionKeepDialog,
	SubscriptionPauseDialog,
	SubscriptionResumeDialog,
	SubscriptionThresholdDialog,
} from "./write";

const route = getRouteApi("/subscriptions/$id");

const COUNT = new Intl.NumberFormat();

const SKELETON: SkeletonLayout = {
	aside: [
		{ kind: "fields", title: "Details", count: 6 },
		{ kind: "fields", title: "Metadata", count: 2 },
	],
	main: [
		{ kind: "fields", title: "Schedule", count: 2 },
		{ kind: "table", title: "Items", rows: 2 },
		{ kind: "table", title: "Seats", rows: 2 },
		{ kind: "table", title: "Invoices", rows: 3 },
		{ kind: "table", title: "Payment intents", rows: 3 },
		{ kind: "table", title: "Benefit grants", rows: 2 },
		{ kind: "table", title: "Events", rows: 3 },
		{ kind: "json", title: "Raw data" },
	],
};

export const SubscriptionStatusBadge = ({
	status,
}: {
	status: SubscriptionStatus;
}): ReactElement => (
	<StatusBadge tone={SUBSCRIPTION_STATUS_TONES[status]}>
		{SUBSCRIPTION_STATUS_LABELS[status]}
	</StatusBadge>
);

const SECONDARY_ACTIONS: Partial<
	Record<SubscriptionAction, { label: string; name: string }>
> = {
	pause: { label: "Pause", name: "Pause subscription" },
	resume: { label: "Resume", name: "Resume subscription" },
	keep: { label: "Keep subscription", name: "Keep subscription" },
	threshold: { label: "Billing threshold", name: "Set billing threshold" },
};

const MENU_ACTIONS: Partial<Record<SubscriptionAction, string>> = {
	cancel: "Cancel subscription…",
	cancel_now: "Cancel now…",
};

const PALETTE_ACTIONS: Record<
	SubscriptionAction,
	Pick<StudioAction, "id" | "label" | "keywords">
> = {
	cancel: {
		id: "subscription.cancel",
		label: "Cancel subscription…",
		keywords: ["end", "stop", "period end"],
	},
	cancel_now: {
		id: "subscription.cancel_now",
		label: "Cancel subscription now…",
		keywords: ["end", "stop", "immediately"],
	},
	keep: {
		id: "subscription.keep",
		label: "Keep subscription…",
		keywords: ["undo cancel", "renew", "reactivate"],
	},
	pause: {
		id: "subscription.pause",
		label: "Pause subscription…",
		keywords: ["hold", "suspend"],
	},
	resume: {
		id: "subscription.resume",
		label: "Resume subscription…",
		keywords: ["unpause", "restart"],
	},
	threshold: {
		id: "subscription.threshold",
		label: "Set billing threshold…",
		keywords: ["usage", "threshold", "progressive", "billing_thresholds"],
	},
};

const periodLabel = (
	start: string | null,
	end: string | null,
	timeZone: string,
): string | null =>
	start === null && end === null
		? null
		: `${formatDate(start, timeZone)}–${formatDate(end, timeZone)}`;

const muted = <span className="domain-cell--muted">—</span>;

const ITEM_COLUMNS: ReadonlyArray<DomainColumn<SubscriptionItem>> = [
	{
		id: "product",
		header: "Product",
		kind: "text",
		priority: 1,
		title: (item) => item.productName,
		cell: (item) => (
			<Link
				to="/products/$id"
				params={{ id: item.productId }}
				className="domain-row-link domain-cell__clip"
			>
				{item.productName}
			</Link>
		),
	},
	{
		id: "billing",
		header: "Billing",
		kind: "text",
		priority: 3,
		cell: (item) => formatBilledCadence(item) ?? muted,
	},
	{
		id: "price",
		header: "Price",
		kind: "money",
		priority: 2,
		cell: (item) => (
			<Link
				to="/prices/$id"
				params={{ id: item.priceId }}
				className="domain-row-link"
				title={item.priceId}
			>
				{formatBilledAmount(item)}
			</Link>
		),
	},
	{
		id: "quantity",
		header: "Qty",
		kind: "count",
		priority: 2,
		cell: (item) => COUNT.format(item.quantity),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (item) =>
			item.unitAmount === null
				? "Tiered"
				: formatMoney(item.unitAmount * item.quantity, item.currency),
	},
];

const SEAT_STATUS_LABELS = {
	ASSIGNED: "Assigned",
	REVOKED: "Revoked",
} as const;

const SEAT_STATUS_TONES: Record<"ASSIGNED" | "REVOKED", StatusTone> = {
	ASSIGNED: "positive",
	REVOKED: "neutral",
};

const SEAT_COLUMNS: ReadonlyArray<
	DomainColumn<RelatedRow<"subscriptions.seats">>
> = [
	{
		id: "seat",
		header: "Seat",
		kind: "id",
		priority: 1,
		required: true,
		cell: (seat) => (
			<span className="domain-row-link__id" translate="no">
				{seat.externalSeatId}
			</span>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (seat) => (
			<StatusBadge tone={SEAT_STATUS_TONES[seat.status]}>
				{SEAT_STATUS_LABELS[seat.status]}
			</StatusBadge>
		),
	},
	{
		id: "assigned",
		header: "Assigned",
		kind: "date",
		priority: 2,
		cell: (seat) => <TimeCell iso={seat.assignedAt} format="date" />,
	},
	{
		id: "revoked",
		header: "Revoked",
		kind: "date",
		priority: 3,
		cell: (seat) => <TimeCell iso={seat.revokedAt} format="date" />,
	},
];

const SEAT_TABLE_COLUMNS = withIdColumn(
	withSortKeys(SEAT_COLUMNS, { status: "status", assigned: "assigned" }),
	(seat) => seat.id,
);

const pastDueState = (
	collection: SubscriptionPastDue["collection"],
): string => {
	if (collection.promptsStopped) return "Prompts stopped";
	if (collection.attemptCount >= collection.maxAttempts) {
		return "No prompts left";
	}
	return "No prompt scheduled";
};

const PastDueSummary = ({
	pastDue,
}: {
	pastDue: SubscriptionPastDue;
}): ReactElement => {
	const { collection } = pastDue;
	const { nextPromptAt } = collection;
	return nextPromptAt !== null ? (
		<>
			{"Next payment prompt "}
			<ZonedTime iso={nextPromptAt} zone={collection.timeZone} />
			{` · attempt ${attemptOf(
				nextAttempt(collection),
				collection.maxAttempts,
			)}`}
		</>
	) : (
		<>
			{pastDueState(collection)}
			{collection.endsUnpaidBy === null ? null : (
				<>
					{" · stops collecting on "}
					<ZonedTime iso={collection.endsUnpaidBy} zone={collection.timeZone} />
				</>
			)}
			{` · attempt ${attemptOf(
				collection.attemptCount,
				collection.maxAttempts,
			)}`}
		</>
	);
};

export const SubscriptionDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useSubscription(client, id);
	const [dialog, setDialog] = useState<{
		open: boolean;
		action: SubscriptionAction;
	}>({ open: false, action: "cancel" });
	const [changeDialogOpen, setChangeDialogOpen] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	const loaded =
		detail.error === null && !handshake.readOnly ? detail.data : undefined;
	const status = loaded?.subscription.status;
	const cancelAtPeriodEnd = loaded?.subscription.cancelAtPeriodEnd;
	const actions = useMemo<StudioAction[]>(() => {
		if (status === undefined || cancelAtPeriodEnd === undefined) return [];
		return subscriptionActionsFor(status, cancelAtPeriodEnd)
			.filter((offer) => offer.disabledReason === null)
			.map((offer) => ({
				...PALETTE_ACTIONS[offer.action],
				group: "This page",
				run: () => setDialog({ open: true, action: offer.action }),
			}));
	}, [status, cancelAtPeriodEnd]);
	useRegisterActions(actions);
	useOpenInDatabaseAction({
		table: "subscriptions",
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});

	const back = (
		<DetailBackLink to="/subscriptions" search={initialSubscriptionsSearch}>
			Subscriptions
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Subscriptions"
				notFound="unknown_subscription"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const {
		subscription,
		items,
		pendingChange,
		pastDue,
		balanceCredit,
		metadata,
		updatedAt,
		testClock,
		raw,
		discounts,
		paymentMethod,
		usage,
		upcomingInvoice,
		invoices,
		paymentIntents,
	} = detail.data;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const owing =
		subscription.status === "INCOMPLETE" ||
		subscription.status === "PAST_DUE" ||
		subscription.status === "UNPAID";
	const openInvoice = owing
		? invoices.find((invoice) => invoice.status === "OPEN")
		: undefined;
	const stuckIntent = owing
		? paymentIntents.find(
				(intent) =>
					intent.status === "REQUIRES_ACTION" ||
					intent.status === "REQUIRES_CONFIRMATION",
			)
		: undefined;
	const secondary: DetailAction[] = [];
	const menu: DetailMenuItem[] = [];
	for (const offer of subscriptionActionsFor(
		subscription.status,
		subscription.cancelAtPeriodEnd,
	)) {
		const disabledReason = readOnly ?? offer.disabledReason;
		const button = SECONDARY_ACTIONS[offer.action];
		const item = MENU_ACTIONS[offer.action];
		if (button !== undefined) {
			secondary.push({
				id: offer.action,
				...button,
				disabledReason,
				onSelect: () => setDialog({ open: true, action: offer.action }),
			});
		} else if (item !== undefined) {
			menu.push({
				id: offer.action,
				label: item,
				destructive: true,
				disabledReason,
				onSelect: () => setDialog({ open: true, action: offer.action }),
			});
		}
	}
	menu.unshift(
		openInDatabaseMenuItem({ table: "subscriptions", id: subscription.id }),
	);

	const title = `${subscription.customerName ?? shortId(subscription.customerId)} · ${subscription.plan?.productName ?? shortId(subscription.id)}`;
	const dialogProps = {
		subscription,
		landing: heading,
		open: dialog.open,
		onOpenChange: (next: boolean) =>
			setDialog((current) => ({ ...current, open: next })),
	};

	return (
		<DetailPage
			title={title}
			section="Subscriptions"
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					recordType="Subscription"
					title={title}
					status={<SubscriptionStatusBadge status={subscription.status} />}
					createdAt={subscription.createdAt}
					updatedAt={updatedAt}
					testClock={testClock}
					meta={[
						<DetailStamp key="plan" title={planAmountTitle(subscription.plan)}>
							{formatPlanAmount(subscription.plan)}
						</DetailStamp>,
					]}
					id={subscription.id}
					idSubject="subscription ID"
					actions={
						<DetailActions
							menuLabel="More subscription actions"
							secondary={secondary}
							menu={menu}
						/>
					}
				/>
			}
			attention={
				subscription.status === "PAST_DUE" && pastDue !== null ? (
					<AttentionBanner
						tone="warning"
						title="Past due"
						action={
							<Link
								className="domain-field__link"
								to="/invoices/$id"
								params={{ id: pastDue.invoiceId }}
								title={pastDue.invoiceId}
							>
								{"Open invoice "}
								<span translate="no">{pastDue.invoiceNumber}</span>
							</Link>
						}
					>
						<PastDueSummary pastDue={pastDue} />
					</AttentionBanner>
				) : openInvoice === undefined && stuckIntent === undefined ? null : (
					<AttentionBanner
						tone="warning"
						title={
							subscription.status === "INCOMPLETE"
								? "The first payment is not complete"
								: "Payment is overdue"
						}
						action={
							<>
								{openInvoice === undefined ? null : (
									<Link
										className="domain-field__link"
										to="/invoices/$id"
										params={{ id: openInvoice.id }}
										title={openInvoice.id}
									>
										{"Open invoice "}
										<span translate="no">
											{openInvoice.number ?? shortId(openInvoice.id)}
										</span>
									</Link>
								)}
								{stuckIntent === undefined ? null : (
									<Link
										className="domain-field__link"
										to="/payment-intents/$id"
										params={{ id: stuckIntent.id }}
										title={stuckIntent.id}
									>
										Open the payment intent
									</Link>
								)}
							</>
						}
					>
						{[
							openInvoice === undefined
								? null
								: `${formatMoney(openInvoice.amountDue, openInvoice.currency)} is due on an open invoice.`,
							stuckIntent === undefined
								? null
								: `A payment of ${formatMoney(stuckIntent.amount, stuckIntent.currency)} is waiting for the customer to finish it.`,
						]
							.filter((line) => line !== null)
							.join(" ")}
					</AttentionBanner>
				)
			}
			aside={
				<>
					<KeyFacts
						facts={[
							{
								label: "Customer",
								mono: subscription.customerName === null,
								value: (
									<RecordLink
										link={{
											to: "/customers/$id",
											params: { id: subscription.customerId },
										}}
										id={subscription.customerId}
										label={subscription.customerName}
									/>
								),
							},
							{
								label: "Collection method",
								value: COLLECTION_METHOD_LABELS[subscription.collectionMethod],
							},
							{
								label: "Current period",
								value: periodLabel(
									subscription.currentPeriodStart,
									subscription.currentPeriodEnd,
									subscription.billingTimeZone,
								),
							},
							{
								label: "Billing anchor",
								hideWhenNull: true,
								title: subscription.billingCycleAnchor ?? undefined,
								value:
									subscription.billingCycleAnchor === null
										? null
										: formatDateTime(
												subscription.billingCycleAnchor,
												subscription.billingTimeZone,
											),
							},
							{
								label: "Time zone",
								mono: true,
								value: subscription.billingTimeZone,
							},
							{
								label: "Days until due",
								hideWhenNull: true,
								value:
									subscription.daysUntilDue === null
										? null
										: COUNT.format(subscription.daysUntilDue),
							},
							{
								label: "Billing threshold",
								hideWhenNull: true,
								value:
									subscription.billingThresholdAmountGte === null
										? null
										: subscription.plan?.currency !== undefined
											? formatMoney(
													subscription.billingThresholdAmountGte,
													subscription.plan.currency,
												)
											: items[0]?.currency !== undefined
												? formatMoney(
														subscription.billingThresholdAmountGte,
														items[0].currency,
													)
												: COUNT.format(subscription.billingThresholdAmountGte),
							},
							{
								label: "Trial",
								hideWhenNull: true,
								value: periodLabel(
									subscription.trialStart,
									subscription.trialEnd,
									subscription.billingTimeZone,
								),
							},
							{
								label: "Cancellation requested",
								hideWhenNull: true,
								value: timeValue(subscription.canceledAt),
							},
							{
								label: "Ends",
								hideWhenNull: true,
								value: cancelsAtPeriodEnd(subscription)
									? timeValue(subscription.currentPeriodEnd)
									: null,
							},
							{
								label: "Ended",
								hideWhenNull: true,
								value: timeValue(subscription.endedAt),
							},
							{
								label: "Payment method",
								mono: true,
								hideWhenNull: true,
								value:
									paymentMethod === null ? null : (
										<RecordLink
											link={{
												to: "/payment-methods/$id",
												params: { id: paymentMethod.id },
											}}
											id={paymentMethod.id}
											label={`${paymentMethod.phoneNumber}${paymentMethod.isDefault ? " · Default" : ""}${paymentMethod.deleted ? " · Deleted" : ""}`}
										/>
									),
							},
							{
								label: "Paused",
								hideWhenNull: true,
								value: timeValue(subscription.pausedAt),
							},
							{
								label: "Credit moved to balance",
								hideWhenNull: true,
								value:
									balanceCredit === null ? null : (
										<Link
											className="domain-field__link"
											to="/customers/$id"
											params={{ id: subscription.customerId }}
											hash={BALANCE_HISTORY_ANCHOR}
											title={balanceCredit.id}
										>
											{formatMoney(
												balanceCredit.amount,
												balanceCredit.currency,
											)}
										</Link>
									),
							},
						]}
					/>

					<MetadataCard metadata={metadata} />
				</>
			}
			main={
				<>
					<SubscriptionNextCard
						subscription={subscription}
						pastDue={pastDue}
						pendingChange={pendingChange}
						upcoming={upcomingInvoice}
					/>

					{pendingChange === null ? null : (
						<Card
							className="domain-card"
							aria-labelledby="pending-change-title"
						>
							<div className="subscription-change__head">
								<h2 id="pending-change-title" className="domain-card__title">
									Scheduled change
								</h2>
								<Button
									variant="outline"
									size="sm"
									disabled={readOnly !== null}
									title={readOnly ?? undefined}
									onClick={() => setChangeDialogOpen(true)}
								>
									Cancel change
								</Button>
							</div>
							<FieldGrid>
								<Field
									label="Change takes effect"
									value={timeValue(pendingChange.nextPhaseAt)}
								/>
								{pendingChange.phases.map((phase) => (
									<Field
										key={phase.startsAt}
										label={`Items from ${formatDate(phase.startsAt)}`}
										value={phase.items
											.map(
												(item) =>
													`${item.productName} × ${COUNT.format(item.quantity)}`,
											)
											.join(", ")}
									/>
								))}
							</FieldGrid>
						</Card>
					)}

					{upcomingInvoice === null ? null : (
						<SubscriptionUpcomingCard
							upcoming={upcomingInvoice}
							zone={subscription.billingTimeZone}
						/>
					)}

					<RelatedCard
						title="Items"
						columns={ITEM_COLUMNS}
						rows={items}
						empty="No items on this subscription yet."
					/>

					{usage.length === 0 ? null : <SubscriptionUsageCard usage={usage} />}

					<SubscriptionDiscountsCard discounts={discounts} />

					<RelatedPagedTable
						relation="subscriptions.seats"
						parentId={subscription.id}
						title="Seats"
						noun="seats"
						columns={SEAT_TABLE_COLUMNS}
					/>

					<RelatedPagedTable
						relation="subscriptions.invoices"
						parentId={subscription.id}
						title="Invoices"
						noun="invoices"
						columns={INVOICE_TABLE_COLUMNS}
						filterLabels={INVOICE_FILTER_LABELS}
					/>

					<RelatedPagedTable
						relation="subscriptions.payment-intents"
						parentId={subscription.id}
						title="Payment intents"
						noun="payment intents"
						columns={PAYMENT_INTENT_TABLE_COLUMNS}
						filterLabels={PAYMENT_INTENT_FILTER_LABELS}
					/>

					<RelatedPagedTable
						relation="subscriptions.benefit-grants"
						parentId={subscription.id}
						title="Benefit grants"
						noun="benefit grants"
						columns={SUBSCRIPTION_BENEFIT_GRANT_COLUMNS}
						filterLabels={BENEFIT_GRANT_FILTER_LABELS}
					/>

					<RelatedPagedTable
						relation="subscriptions.events"
						parentId={subscription.id}
						title="Events"
						noun="events"
						columns={EVENT_TABLE_COLUMNS}
					/>

					<RawDataCard
						record={raw}
						table="subscriptions"
						id={subscription.id}
					/>

					{dialog.action === "cancel" || dialog.action === "cancel_now" ? (
						<SubscriptionCancelDialog
							{...dialogProps}
							immediateOnly={dialog.action === "cancel_now"}
						/>
					) : null}

					{dialog.action === "keep" ? (
						<SubscriptionKeepDialog {...dialogProps} />
					) : null}

					{dialog.action === "pause" ? (
						<SubscriptionPauseDialog {...dialogProps} />
					) : null}

					{dialog.action === "resume" ? (
						<SubscriptionResumeDialog {...dialogProps} />
					) : null}

					{pendingChange === null ? null : (
						<SubscriptionCancelChangeDialog
							{...dialogProps}
							scheduleId={pendingChange.scheduleId}
							open={changeDialogOpen}
							onOpenChange={setChangeDialogOpen}
						/>
					)}

					{dialog.action === "threshold" ? (
						<SubscriptionThresholdDialog {...dialogProps} />
					) : null}
				</>
			}
		/>
	);
};
