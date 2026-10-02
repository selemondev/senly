import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { DETAIL_RELATED_LIMIT } from "../../../../src/lanes/domain/contract";
import type {
	InvoiceSummary,
	SeatSummary,
	SubscriptionItem,
	SubscriptionStatus,
} from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import type {
	DetailAction,
	DetailMenuItem,
} from "../../components/detail-actions";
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
import {
	PaymentIntentsCard,
	RelatedCard,
	TimelineCard,
} from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { physicalId, READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	formatDate,
	formatMoney,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import { useSubscription } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { initialEventsSearch } from "../events/search";
import { InvoiceStatusBadge } from "../invoices/detail";
import { dueOrPaid } from "../invoices/format";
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
import { initialSubscriptionsSearch } from "./search";
import {
	SubscriptionCancelDialog,
	SubscriptionKeepDialog,
	SubscriptionPauseDialog,
	SubscriptionResumeDialog,
} from "./write";

const route = getRouteApi("/subscriptions/$id");

const COUNT = new Intl.NumberFormat();

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 4 },
	{ kind: "table", title: "Items", rows: 2 },
	{ kind: "table", title: "Seats", rows: 2 },
	{ kind: "table", title: "Invoices", rows: 3 },
	{ kind: "table", title: "Payment intents", rows: 3 },
	{ kind: "table", title: "Timeline", rows: 3 },
];

/** The status the SDK stores; the badge always carries the word. */
export const SubscriptionStatusBadge = ({
	status,
}: {
	status: SubscriptionStatus;
}): ReactElement => (
	<StatusBadge tone={statusTone(status)}>
		{SUBSCRIPTION_STATUS_LABELS[status]}
	</StatusBadge>
);

/** Pause, Resume and Keep can be undone, so they sit in the header as buttons. */
const SECONDARY_ACTIONS: Partial<
	Record<SubscriptionAction, { label: string; name: string }>
> = {
	pause: { label: "Pause", name: "Pause subscription" },
	resume: { label: "Resume", name: "Resume subscription" },
	keep: { label: "Keep subscription", name: "Keep subscription" },
};

/** Cancels end the subscription, so they sit behind the ⋯ menu. */
const MENU_ACTIONS: Partial<Record<SubscriptionAction, string>> = {
	cancel: "Cancel subscription…",
	cancel_now: "Cancel now…",
};

/**
 * Every action changes what the customer is billed, so each is palette-only
 * and opens the same confirmation its button does.
 */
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
};

const periodLabel = (
	start: string | null,
	end: string | null,
): string | null =>
	start === null && end === null
		? null
		: `${formatDate(start)}–${formatDate(end)}`;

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
					{invoice.number}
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
			const stamp =
				invoice.status === "UNCOLLECTIBLE" ? null : dueOrPaid(invoice);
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

export const SubscriptionDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useSubscription(client, id);
	// Keeps its action while closing, so the exit never shows another dialog.
	const [dialog, setDialog] = useState<{
		open: boolean;
		action: SubscriptionAction;
	}>({ open: false, action: "cancel" });
	// A status change unmounts the button that made it; focus lands here
	// rather than falling to the document.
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

	const { subscription, items, invoices, paymentIntents, timeline } =
		detail.data;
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
				title={title}
				status={<SubscriptionStatusBadge status={subscription.status} />}
				meta={[
					<DetailStamp key="plan" title={planAmountTitle(subscription.plan)}>
						{formatPlanAmount(subscription.plan)}
					</DetailStamp>,
					<CreatedStamp key="created" iso={subscription.createdAt} />,
				]}
				id={subscription.id}
				idLabel="Copy subscription id"
				actions={
					<DetailActions
						menuLabel="More subscription actions"
						secondary={secondary}
						menu={menu}
					/>
				}
			/>

			{/* `resumesAt` is left out on purpose: nothing resumes a subscription
			    on that date. `canceledAt` is when the cancel was asked for, which
			    for a scheduled cancel is not when the subscription ends. */}
			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field
						label="Customer"
						mono={subscription.customerName === null}
						value={
							<Link
								className="domain-field__link"
								to="/customers/$id"
								params={{ id: subscription.customerId }}
								title={subscription.customerId}
							>
								{subscription.customerName ?? shortId(subscription.customerId)}
							</Link>
						}
					/>
					<Field
						label="Collection method"
						value={COLLECTION_METHOD_LABELS[subscription.collectionMethod]}
					/>
					<Field
						label="Current period"
						value={periodLabel(
							subscription.currentPeriodStart,
							subscription.currentPeriodEnd,
						)}
					/>
					<Field
						label="Days until due"
						value={
							subscription.daysUntilDue === null
								? null
								: COUNT.format(subscription.daysUntilDue)
						}
						hideWhenNull
					/>
					<Field
						label="Trial"
						value={periodLabel(subscription.trialStart, subscription.trialEnd)}
						hideWhenNull
					/>
					<Field
						label="Cancels"
						value={cancelsAtPeriodEnd(subscription) ? "At period end" : null}
						hideWhenNull
					/>
					<Field
						label="Cancel requested"
						value={timeValue(subscription.canceledAt)}
						hideWhenNull
					/>
					<Field
						label="Ended"
						value={timeValue(subscription.endedAt)}
						hideWhenNull
					/>
					<Field
						label="Paused"
						value={timeValue(subscription.pausedAt)}
						hideWhenNull
					/>
				</FieldGrid>
			</Card>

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
			<RelatedCard
				title="Invoices"
				columns={INVOICE_COLUMNS}
				rows={invoices}
				limit={DETAIL_RELATED_LIMIT}
				empty="No invoices for this subscription yet."
			/>
			<PaymentIntentsCard intents={paymentIntents} record="subscription" />
			<TimelineCard
				events={timeline}
				record="subscription"
				viewAll={
					<Link
						to="/events"
						search={{
							...initialEventsSearch,
							objectType: "subscription",
							objectId: physicalId(subscription.id),
						}}
						className="domain-field__link"
						aria-label="View all timeline events"
					>
						View all
					</Link>
				}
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
		</DetailPage>
	);
};
