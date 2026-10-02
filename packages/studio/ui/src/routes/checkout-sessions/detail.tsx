import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type {
	CheckoutSessionLineItem,
	CheckoutSessionMode,
	CheckoutSessionStatus,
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
import {
	PaymentIntentsCard,
	RelatedCard,
	TimelineCard,
} from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { physicalId, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatMoney, shortId, statusTone } from "../../lib/domain-format";
import { useCheckoutSession } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { CopyIcon, useCopy } from "../customers/copy";
import { initialEventsSearch } from "../events/search";
import { initialCheckoutSessionsSearch } from "./search";
import { CheckoutSessionExpireDialog } from "./write";

const route = getRouteApi("/checkout-sessions/$id");

const COUNT = new Intl.NumberFormat();

export const CHECKOUT_SESSION_STATUS_LABELS: Record<
	CheckoutSessionStatus,
	string
> = {
	OPEN: "Open",
	COMPLETE: "Complete",
	EXPIRED: "Expired",
};

export const MODE_LABELS: Record<CheckoutSessionMode, string> = {
	PAYMENT: "Payment",
	SUBSCRIPTION: "Subscription",
};

/** The status the SDK stores; the badge always carries the word. */
export const CheckoutSessionStatusBadge = ({
	status,
}: {
	status: CheckoutSessionStatus;
}): ReactElement => (
	<StatusBadge tone={statusTone(status)}>
		{CHECKOUT_SESSION_STATUS_LABELS[status]}
	</StatusBadge>
);

/** `currency` is null only for a session with no lines, whose amount is 0. */
export const formatSessionAmount = (session: {
	amount: number;
	currency: string | null;
}): string =>
	session.currency === null
		? "—"
		: formatMoney(session.amount, session.currency);

/** The link works only while the session is open; after that it is a record. */
const CheckoutLinkValue = ({
	linkUrl,
	open,
}: {
	linkUrl: string | null;
	open: boolean;
}): ReactElement => {
	const [copied, copy] = useCopy();
	if (linkUrl === null) {
		return (
			<span className="domain-field__value--empty">No shareable link</span>
		);
	}
	if (!open) {
		return (
			<>
				<span
					className="domain-field__value--mono domain-field__value--empty"
					translate="no"
				>
					{linkUrl}
				</span>
				<span className="domain-note">No longer works</span>
			</>
		);
	}
	return (
		<span className="checkout-link">
			<span className="domain-field__value--mono" translate="no">
				{linkUrl}
			</span>
			{/* Same confirmation as IdChip: a stable name, the icon swap as
			    the visible cue, and an always-mounted status for readers. */}
			<Button
				variant="ghost"
				size="xs"
				aria-label="Copy checkout link"
				onClick={() => copy(linkUrl)}
			>
				<CopyIcon copied={copied} placement="inline-start" />
				Copy
			</Button>
			<span className="studio-visually-hidden" role="status">
				{copied ? "Copied checkout link" : ""}
			</span>
		</span>
	);
};

/** Two lines can bill the same price, so the row id carries its position. */
type LineItemRow = CheckoutSessionLineItem & { id: string };

const LINE_ITEM_COLUMNS: ReadonlyArray<DomainColumn<LineItemRow>> = [
	{
		id: "product",
		header: "Product",
		kind: "text",
		priority: 1,
		title: (line) => line.productName,
		cell: (line) => (
			<Link
				to="/products/$id"
				params={{ id: line.productId }}
				className="domain-field__link"
				title={`Open ${line.productId}`}
			>
				<span className="domain-cell__clip">{line.productName}</span>
			</Link>
		),
	},
	{
		id: "quantity",
		header: "Quantity",
		kind: "count",
		priority: 2,
		cell: (line) => COUNT.format(line.quantity),
	},
	{
		id: "unit",
		header: "Unit amount",
		kind: "money",
		priority: 3,
		cell: (line) => formatMoney(line.unitAmount, line.currency),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (line) => formatMoney(line.amount, line.currency),
	},
];

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 6 },
	{ kind: "table", title: "Line items", rows: 2 },
	{ kind: "table", title: "Payment intents", rows: 1 },
	{ kind: "table", title: "Timeline", rows: 3 },
];

export const CheckoutSessionDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useCheckoutSession(client, id);
	const [expiring, setExpiring] = useState(false);
	// Expire unmounts the item that opened it; focus lands here rather than
	// falling to the document.
	const heading = useRef<HTMLHeadingElement>(null);
	const loaded =
		detail.error === null && !handshake.readOnly ? detail.data : undefined;
	const status = loaded?.session.status;
	// Palette-only, with no key: an expire cannot be undone.
	const actions = useMemo<StudioAction[]>(
		() =>
			status !== "OPEN"
				? []
				: [
						{
							id: "checkout_session.expire",
							label: "Expire session…",
							group: "This page",
							keywords: ["cancel", "close", "invalidate"],
							run: () => setExpiring(true),
						},
					],
		[status],
	);
	useRegisterActions(actions);

	const back = (
		<DetailBackLink
			to="/checkout-sessions"
			search={initialCheckoutSessionsSearch}
		>
			Checkout sessions
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Checkout sessions"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}

	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { session, lineItems, paymentIntent, timeline, metadata } = detail.data;
	const amount = formatSessionAmount(session);
	const customerEmail =
		session.customerEmail === "" ? null : session.customerEmail;
	const lineRows: LineItemRow[] = lineItems.map((line, index) => ({
		...line,
		id: `${String(index)}:${line.priceId}`,
	}));

	return (
		<DetailPage title={amount} section="Checkout sessions">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={amount}
				kind="money"
				status={
					<>
						<CheckoutSessionStatusBadge status={session.status} />
						{session.pastExpiry ? (
							<StatusBadge tone="warning">Past expiry</StatusBadge>
						) : null}
					</>
				}
				meta={[
					<DetailStamp key="customer">
						{session.customerName ?? customerEmail ?? (
							<span translate="no">{shortId(session.customerId)}</span>
						)}
					</DetailStamp>,
					<CreatedStamp key="created" iso={session.createdAt} />,
				]}
				id={session.id}
				idLabel="Copy session id"
				actions={
					<DetailActions
						menuLabel="More checkout session actions"
						menu={
							session.status === "OPEN"
								? [
										{
											id: "expire",
											label: "Expire session…",
											destructive: true,
											disabledReason: handshake.readOnly
												? READ_ONLY_REASON
												: null,
											onSelect: () => setExpiring(true),
										},
									]
								: []
						}
					/>
				}
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field label="Mode" value={MODE_LABELS[session.mode]} />
					<Field
						label="Customer"
						mono={session.customerName === null}
						value={
							<Link
								className="domain-field__link"
								to="/customers/$id"
								params={{ id: session.customerId }}
								title={customerEmail ?? session.customerId}
							>
								{session.customerName ?? shortId(session.customerId)}
							</Link>
						}
					/>
					<Field
						label="Subscription"
						mono
						hideWhenNull
						value={
							session.subscriptionId === null ? null : (
								<Link
									className="domain-field__link"
									to="/subscriptions/$id"
									params={{ id: session.subscriptionId }}
									title={session.subscriptionId}
								>
									{shortId(session.subscriptionId)}
								</Link>
							)
						}
					/>
					{/* A completed session never expires; an expired one says so in the past tense. */}
					{session.status === "COMPLETE" ? null : (
						<Field
							label={session.status === "EXPIRED" ? "Expired" : "Expires"}
							value={timeValue(session.expiresAt)}
						/>
					)}
					<Field
						label="Completed"
						value={timeValue(session.completedAt)}
						hideWhenNull
					/>
					<Field label="Success path" mono value={detail.data.successPath} />
					<Field label="Cancel path" mono value={detail.data.cancelPath} />
					<Field
						label="Checkout link"
						span="full"
						value={
							<CheckoutLinkValue
								linkUrl={session.linkUrl}
								open={session.status === "OPEN"}
							/>
						}
					/>
				</FieldGrid>
			</Card>

			<RelatedCard
				title="Line items"
				columns={LINE_ITEM_COLUMNS}
				rows={lineRows}
				empty="This session has no line items."
			/>
			<PaymentIntentsCard
				intents={paymentIntent === null ? [] : [paymentIntent]}
				record="checkout session"
			/>
			<TimelineCard
				events={timeline}
				record="checkout session"
				viewAll={
					<Link
						to="/events"
						search={{
							...initialEventsSearch,
							objectType: "checkout_session",
							objectId: physicalId(session.id),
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
				sections={[{ label: "Metadata", value: metadata }]}
			/>

			<CheckoutSessionExpireDialog
				session={session}
				landing={heading}
				open={expiring}
				onOpenChange={setExpiring}
			/>
		</DetailPage>
	);
};
