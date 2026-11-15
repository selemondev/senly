import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { DETAIL_RELATED_LIMIT } from "../../../../src/lanes/domain/contract";
import type {
	InvoiceSummary,
	SeatSummary,
	SubscriptionItem,
	SubscriptionPastDue,
	SubscriptionStatus,
} from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import type {
	DetailAction,
	DetailMenuItem,
} from "../../components/detail-actions";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import {
	ActivityCard,
	AttentionBanner,
	KeyFacts,
	MetadataCard,
	RawDataCard,
	RecordLink,
	RelatedRecords,
} from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import {
	PAYMENT_INTENT_COLUMNS,
	RelatedCard,
} from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { eventActivityRow } from "../../lib/detail-activity";
import { physicalId, READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	formatDate,
	formatDateTime,
	formatMoney,
	shortId,
	SUBSCRIPTION_STATUS_TONES,
} from "../../lib/domain-format";
import { useSubscription } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { BALANCE_HISTORY_ANCHOR } from "../customers/balance";

import "../domain.css";
import { useDomainClient } from "../customers/client";
import { initialEventsSearch } from "../events/search";
import { InvoiceStatusBadge } from "../invoices/detail";
import {
	attemptOf,
	dueOrPaid,
	invoiceNumberLabel,
	nextAttempt,
} from "../invoices/format";
import { ZonedTime } from "../invoices/related";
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
	SubscriptionBenefitGrantsCard,
	SubscriptionDiscountsCard,
	SubscriptionNextCard,
	SubscriptionUpcomingCard,
	SubscriptionUsageCard,
	subscriptionStatusReason,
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

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "What happens next", count: 2 },
	{ kind: "fields", title: "Details", count: 6 },
	{ kind: "table", title: "Items", rows: 2 },
	{ kind: "table", title: "Seats", rows: 2 },
	{ kind: "table", title: "Invoices", rows: 3 },
	{ kind: "table", title: "Payment intents", rows: 3 },
	{ kind: "table", title: "Benefit grants", rows: 2 },
	{ kind: "table", title: "Activity", rows: 3 },
	{ kind: "json", title: "Metadata" },
	{ kind: "json", title: "Raw data" },
];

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

type SeatRow = { id: string; seat: SeatSummary; item: SubscriptionItem };

const SEAT_COLUMNS: ReadonlyArray<DomainColumn<SeatRow>> = [
	{
		id: "seat",
		header: "Seat",
		kind: "id",
		priority: 1,
		cell: ({ seat }) => (
			<span className="domain-row-link__id" translate="no">
				{seat.externalSeatId}
			</span>
		),
	},
	{
		id: "product",
		header: "Product",
		kind: "text",
		priority: 1,
		className: "domain-cell--muted",
		title: ({ item }) => item.productName,
		cell: ({ item }) => (
			<span className="domain-cell__clip">{item.productName}</span>
		),
	},
	{
		id: "assigned",
		header: "Assigned",
		kind: "date",
		priority: 2,
		cell: ({ seat }) => <TimeCell iso={seat.assignedAt} format="date" />,
	},
];

const INVOICE_COLUMNS: ReadonlyArray<DomainColumn<InvoiceSummary>> = [
	{
		id: "number",
		header: "Number",
		kind: "id",
		priority: 1,
		cell: (invoice) => (
			<Link
				to="/invoices/$id"
				params={{ id: invoice.id }}
				className="domain-row-link"
				title={invoice.id}
			>
				<span className="domain-row-link__id" translate="no">
					{invoiceNumberLabel(invoice)}
				</span>
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (invoice) => (
			<InvoiceStatusBadge status={invoice.status} dueDate={invoice.dueDate} />
		),
	},
	{
		id: "total",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (invoice) => formatMoney(invoice.total, invoice.currency),
	},
	{
		id: "duePaid",
		header: "Due / Paid",
		kind: "date",
		priority: 2,
		cell: (invoice) => {
			const stamp = dueOrPaid(invoice);
			return stamp === null ? (
				muted
			) : (
				<TimeCell iso={stamp.at} format="date" prefix={stamp.prefix} />
			);
		},
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (invoice) => <TimeCell iso={invoice.createdAt} />,
	},
];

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
			{"Next M-PESA prompt "}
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
		invoices,
		paymentIntents,
		timeline,
		pastDue,
		balanceCredit,
		metadata,
		updatedAt,
		testClock,
		raw,
		discounts,
		paymentMethod,
		usage,
		benefitGrants,
		upcomingInvoice,
	} = detail.data;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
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
	const seats = items.flatMap((item) =>
		item.seats.list.map((seat) => ({ id: seat.id, seat, item })),
	);
	const assigned = items.reduce((sum, item) => sum + item.seats.assigned, 0);
	const dialogProps = {
		subscription,
		landing: heading,
		open: dialog.open,
		onOpenChange: (next: boolean) =>
			setDialog((current) => ({ ...current, open: next })),
	};

	return (
		<DetailPage title={title} section="Subscriptions">
			<DetailHeader
				back={back}
				headingRef={heading}
				recordType="Subscription"
				title={title}
				status={<SubscriptionStatusBadge status={subscription.status} />}
				statusReason={subscriptionStatusReason(subscription, pastDue)}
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
			{subscription.status === "PAST_DUE" && pastDue !== null ? (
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
			) : null}
			<SubscriptionNextCard
				subscription={subscription}
				pastDue={pastDue}
				pendingChange={pendingChange}
				upcoming={upcomingInvoice}
			/>
			{upcomingInvoice === null ? null : (
				<SubscriptionUpcomingCard
					upcoming={upcomingInvoice}
					zone={subscription.billingTimeZone}
				/>
			)}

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
								: formatMoney(subscription.billingThresholdAmountGte, "KES"),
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
									{formatMoney(balanceCredit.amount, balanceCredit.currency)}
								</Link>
							),
					},
				]}
			/>

			{pendingChange === null ? null : (
				<Card className="domain-card" aria-labelledby="pending-change-title">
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

			<RelatedCard
				title="Items"
				columns={ITEM_COLUMNS}
				rows={items}
				empty="No items on this subscription yet."
			/>
			<RelatedCard
				title="Seats"
				columns={SEAT_COLUMNS}
				rows={seats}
				total={assigned}
				empty="No seats for this subscription yet."
			/>
			{usage.length === 0 ? null : <SubscriptionUsageCard usage={usage} />}
			<RelatedRecords
				title="Invoices"
				columns={INVOICE_COLUMNS}
				rows={invoices}
				limit={DETAIL_RELATED_LIMIT}
				empty="No invoices for this subscription yet. The first invoice is created when the period renews or the trial ends."
			/>
			<RelatedRecords
				title="Payment intents"
				columns={PAYMENT_INTENT_COLUMNS}
				rows={paymentIntents}
				limit={DETAIL_RELATED_LIMIT}
				empty="No payment intents for this subscription yet. Each M-PESA prompt creates one."
			/>
			<SubscriptionBenefitGrantsCard grants={benefitGrants} />
			<SubscriptionDiscountsCard discounts={discounts} />
			<ActivityCard
				record="subscription"
				rows={timeline.map((event) => eventActivityRow(event))}
				viewAll={{
					link: {
						to: "/events",
						search: {
							...initialEventsSearch,
							objectType: "subscription",
							objectId: physicalId(subscription.id),
						},
					},
					subject: "timeline events",
				}}
			/>
			<MetadataCard metadata={metadata} />
			<RawDataCard record={raw} table="subscriptions" id={subscription.id} />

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
		</DetailPage>
	);
};
