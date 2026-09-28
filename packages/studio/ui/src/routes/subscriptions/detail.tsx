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
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import type {
	EventSummary,
	InvoiceSummary,
	PaymentIntentSummary,
	SubscriptionFull,
	SubscriptionItem,
	SubscriptionStatus,
} from "../../../../src/lanes/domain/contract";
import {
	formatDate,
	formatDateTime,
	formatMoney,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import { useSubscription } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useBackToList } from "../customers/back-to-list";
import { useDomainClient } from "../customers/client";
import { IdChip } from "../customers/copy";
import { DomainErrorPanel } from "../customers/errors";

import "../domain.css";
import { InvoiceStatusBadge } from "../invoices/detail";
import { COLLECTION_METHOD_LABELS } from "../invoices/write-form";
import { subscriptionActionsFor } from "./actions";
import type { SubscriptionAction } from "./actions";
import { formatBilledPrice, SUBSCRIPTION_STATUS_LABELS } from "./format";
import { initialSubscriptionsSearch } from "./search";
import {
	SubscriptionCancelDialog,
	SubscriptionKeepDialog,
	SubscriptionPauseDialog,
	SubscriptionResumeDialog,
} from "./write";

const route = getRouteApi("/subscriptions/$id");

const COUNT = new Intl.NumberFormat();

/** The status the SDK stores; the badge always carries the word. */
export const SubscriptionStatusBadge = ({
	status,
}: {
	status: SubscriptionStatus;
}): ReactElement => (
	<Badge
		variant="secondary"
		className="domain-status"
		data-tone={statusTone(status)}
	>
		{SUBSCRIPTION_STATUS_LABELS[status]}
	</Badge>
);

/** Each action's button label, in the order `subscriptionActionsFor` gives. */
const ACTION_LABELS: Record<SubscriptionAction, string> = {
	cancel: "Cancel subscription",
	cancel_now: "Cancel now",
	keep: "Keep subscription",
	pause: "Pause",
	resume: "Resume",
};

/** A labelled value in a card. */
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

/** A lifecycle timestamp, shown only once the subscription reached it. */
const StampField = ({
	label,
	at,
}: {
	label: string;
	at: string | null;
}): ReactElement | null =>
	at === null ? null : (
		<Field label={label}>
			<span title={at}>{formatDateTime(at)}</span>
		</Field>
	);

const periodLabel = (start: string | null, end: string | null): string =>
	start === null && end === null
		? "—"
		: `${formatDate(start)}–${formatDate(end)}`;

/**
 * `resumesAt` is left out on purpose: the SDK stores it but nothing resumes
 * a subscription on that date, so showing it would promise a resume that
 * never happens. `canceledAt` is when the cancel was asked for, which for a
 * scheduled cancel is not when the subscription ends.
 */
const SubscriptionFields = ({
	subscription,
}: {
	subscription: SubscriptionFull;
}): ReactElement => (
	<div className="domain-fields">
		<Field label="Customer">
			<Link
				className="domain-field__link"
				to="/customers/$id"
				params={{ id: subscription.customerId }}
				title={subscription.customerId}
			>
				{subscription.customerName ?? subscription.customerId}
			</Link>
		</Field>
		<Field label="Collection method">
			{COLLECTION_METHOD_LABELS[subscription.collectionMethod]}
		</Field>
		{subscription.daysUntilDue === null ? null : (
			<Field label="Days until due">
				{COUNT.format(subscription.daysUntilDue)}
			</Field>
		)}
		<Field label="Current period">
			{periodLabel(
				subscription.currentPeriodStart,
				subscription.currentPeriodEnd,
			)}
		</Field>
		{subscription.trialStart === null &&
		subscription.trialEnd === null ? null : (
			<Field label="Trial">
				{periodLabel(subscription.trialStart, subscription.trialEnd)}
			</Field>
		)}
		{subscription.cancelAtPeriodEnd ? (
			<Field label="Cancels">At period end</Field>
		) : null}
		<StampField label="Cancel requested" at={subscription.canceledAt} />
		<StampField label="Ended" at={subscription.endedAt} />
		<StampField label="Paused" at={subscription.pausedAt} />
	</div>
);

const ItemsCard = ({ items }: { items: SubscriptionItem[] }): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">
			Items
			<Badge variant="secondary">{items.length}</Badge>
		</h2>
		{items.length === 0 ? (
			<p className="domain-panel__empty">This subscription has no items.</p>
		) : (
			<Table className="domain-related-table">
				<TableHeader>
					<TableRow>
						<TableHead>Product</TableHead>
						<TableHead>Price</TableHead>
						<TableHead className="domain-cell--amount">Quantity</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{items.map((item) => (
						<TableRow key={item.id}>
							<TableCell>
								<Link
									to="/products/$id"
									params={{ id: item.productId }}
									className="domain-row-link"
									title={`Open ${item.productId}`}
								>
									{item.productName}
								</Link>
							</TableCell>
							<TableCell>
								<Link
									to="/prices/$id"
									params={{ id: item.priceId }}
									className="domain-row-link"
									title={`Open ${item.priceId}`}
								>
									{formatBilledPrice(item)}
								</Link>
							</TableCell>
							<TableCell className="domain-cell--amount">
								{COUNT.format(item.quantity)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		)}
	</Card>
);

/**
 * Assigned seats across every item. The lane sends each item's first few;
 * when an item holds more, the card says how many it shows.
 */
const SeatsCard = ({ items }: { items: SubscriptionItem[] }): ReactElement => {
	const assigned = items.reduce((sum, item) => sum + item.seats.assigned, 0);
	const rows = items.flatMap((item) =>
		item.seats.list.map((seat) => ({ seat, item })),
	);
	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">
				Seats
				<Badge variant="secondary">{COUNT.format(assigned)}</Badge>
			</h2>
			{rows.length === 0 ? (
				<p className="domain-panel__empty">
					No seats are assigned on this subscription.
				</p>
			) : (
				<>
					<Table className="domain-related-table">
						<TableHeader>
							<TableRow>
								<TableHead>Seat</TableHead>
								<TableHead>Product</TableHead>
								<TableHead>Assigned</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{rows.map(({ seat, item }) => (
								<TableRow key={seat.id}>
									<TableCell>
										<span className="domain-row-link__id" translate="no">
											{seat.externalSeatId}
										</span>
									</TableCell>
									<TableCell className="domain-cell--muted">
										{item.productName}
									</TableCell>
									<TableCell title={seat.assignedAt}>
										{formatDate(seat.assignedAt)}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
					{rows.length < assigned ? (
						<p className="domain-panel__empty">
							{`Showing ${COUNT.format(rows.length)} of ${COUNT.format(assigned)} assigned seats.`}
						</p>
					) : null}
				</>
			)}
		</Card>
	);
};

const InvoicesCard = ({
	invoices,
}: {
	invoices: InvoiceSummary[];
}): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">
			Invoices
			<Badge variant="secondary">{invoices.length}</Badge>
		</h2>
		{invoices.length === 0 ? (
			<p className="domain-panel__empty">
				No invoices for this subscription yet.
			</p>
		) : (
			<Table className="domain-related-table">
				<TableHeader>
					<TableRow>
						<TableHead>Invoice</TableHead>
						<TableHead>Status</TableHead>
						<TableHead className="domain-cell--amount">Total</TableHead>
						<TableHead>Created</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{invoices.map((invoice) => (
						<TableRow key={invoice.id}>
							<TableCell>
								<Link
									to="/invoices/$id"
									params={{ id: invoice.id }}
									className="domain-row-link"
									title={`Open ${invoice.id}`}
								>
									<span className="domain-row-link__id" translate="no">
										{invoice.number}
									</span>
								</Link>
							</TableCell>
							<TableCell>
								<InvoiceStatusBadge status={invoice.status} />
							</TableCell>
							<TableCell className="domain-cell--amount">
								{formatMoney(invoice.total, invoice.currency)}
							</TableCell>
							<TableCell title={invoice.createdAt}>
								{formatDate(invoice.createdAt)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		)}
	</Card>
);

const PaymentIntentsCard = ({
	intents,
}: {
	intents: PaymentIntentSummary[];
}): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">
			Payment intents
			<Badge variant="secondary">{intents.length}</Badge>
		</h2>
		{intents.length === 0 ? (
			<p className="domain-panel__empty">
				No payment intents for this subscription yet.
			</p>
		) : (
			<Table className="domain-related-table">
				<TableHeader>
					<TableRow>
						<TableHead>Payment intent</TableHead>
						<TableHead>Status</TableHead>
						<TableHead className="domain-cell--amount">Amount</TableHead>
						<TableHead>Created</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{intents.map((intent) => (
						<TableRow key={intent.id}>
							<TableCell>
								<Link
									to="/payment-intents/$id"
									params={{ id: intent.id }}
									className="domain-row-link"
									title={`Open ${intent.id}`}
								>
									<span className="domain-row-link__id" translate="no">
										{shortId(intent.id)}
									</span>
								</Link>
							</TableCell>
							<TableCell>
								<Badge
									variant="secondary"
									className="domain-status"
									data-tone={statusTone(intent.status)}
								>
									{intent.status}
								</Badge>
							</TableCell>
							<TableCell className="domain-cell--amount">
								{formatMoney(intent.amount, intent.currency)}
							</TableCell>
							<TableCell title={intent.createdAt}>
								{formatDate(intent.createdAt)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		)}
	</Card>
);

const TimelineCard = ({ events }: { events: EventSummary[] }): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">
			Timeline
			<Badge variant="secondary">{events.length}</Badge>
		</h2>
		{events.length === 0 ? (
			<p className="domain-panel__empty">
				No events reference this subscription yet.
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
							<TableCell className="domain-cell--muted">{event.type}</TableCell>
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
);

export const SubscriptionDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useSubscription(client, id);
	const backToList = useBackToList();
	// Keeps its action while closing, so the exit never shows another dialog.
	const [dialog, setDialog] = useState<{
		open: boolean;
		action: SubscriptionAction;
	}>({ open: false, action: "cancel" });
	// A status change unmounts the button that made it; focus lands here
	// rather than falling to the document.
	const heading = useRef<HTMLHeadingElement>(null);

	const back = (
		<Link
			to="/subscriptions"
			search={initialSubscriptionsSearch}
			className="domain-detail__back"
			onClick={backToList}
		>
			<ArrowLeft size={14} aria-hidden="true" />
			Subscriptions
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

	const { subscription, items, invoices, paymentIntents, timeline } =
		detail.data;
	const offers = subscriptionActionsFor(
		subscription.status,
		subscription.cancelAtPeriodEnd,
	);
	const writeLabel = (action: string, reason: string | null): string => {
		if (handshake.readOnly) {
			return `${action} — unavailable, this connector is read-only`;
		}
		return reason === null ? action : `${action} — ${reason}`;
	};
	const dialogProps = {
		subscription,
		landing: heading,
		open: dialog.open,
		onOpenChange: (open: boolean) =>
			setDialog((current) => ({ ...current, open })),
	};

	const title = <h2 className="domain-card__title">Subscription</h2>;

	return (
		<div className="domain-detail">
			{back}

			<div className="domain-detail__heading">
				<div className="domain-detail__head">
					<h1
						ref={heading}
						className="domain-detail__title domain-detail__title--id"
						translate="no"
						tabIndex={-1}
					>
						{subscription.id}
					</h1>
				</div>
				<div className="domain-detail__meta">
					<SubscriptionStatusBadge status={subscription.status} />
					<IdChip id={subscription.id} label="Copy subscription id" />
					<span
						className="domain-detail__stamp"
						title={subscription.createdAt}
					>{`Created ${formatDate(subscription.createdAt)}`}</span>
				</div>
			</div>

			<Card className="domain-card">
				{/* The head row pushes its last child to the trailing edge, so a
				    subscription with no actions keeps its title bare. */}
				{offers.length === 0 ? (
					title
				) : (
					<div className="domain-card__head">
						{title}
						<div className="domain-detail__actions">
							{offers.map((offer) => (
								<Button
									key={offer.action}
									variant="outline"
									size="sm"
									disabled={handshake.readOnly || offer.disabledReason !== null}
									focusableWhenDisabled
									aria-label={writeLabel(
										ACTION_LABELS[offer.action],
										offer.disabledReason,
									)}
									title={
										offer.disabledReason === null
											? undefined
											: writeLabel(
													ACTION_LABELS[offer.action],
													offer.disabledReason,
												)
									}
									onClick={() =>
										setDialog({ open: true, action: offer.action })
									}
								>
									{ACTION_LABELS[offer.action]}
								</Button>
							))}
						</div>
					</div>
				)}
				<SubscriptionFields subscription={subscription} />
			</Card>

			<ItemsCard items={items} />
			<SeatsCard items={items} />
			<InvoicesCard invoices={invoices} />
			<PaymentIntentsCard intents={paymentIntents} />
			<TimelineCard events={timeline} />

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
		</div>
	);
};
