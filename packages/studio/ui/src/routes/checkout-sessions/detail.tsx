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
import { useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import type {
	CheckoutSessionDetail,
	CheckoutSessionLineItem,
	CheckoutSessionMode,
	CheckoutSessionStatus,
	PaymentIntentSummary,
} from "../../../../src/lanes/domain/contract";
import { TimelineCard } from "../../components/related-cards";
import {
	formatDateTime,
	formatMoney,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import { useCheckoutSession } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useBackToList } from "../customers/back-to-list";
import { useDomainClient } from "../customers/client";
import { CopyIcon, IdChip, useCopy } from "../customers/copy";
import { DomainErrorPanel } from "../customers/errors";

import "../domain.css";
import { PAYMENT_INTENT_STATUS_LABELS } from "../payment-intents/format";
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
	<Badge
		variant="secondary"
		className="domain-status"
		data-tone={statusTone(status)}
	>
		{CHECKOUT_SESSION_STATUS_LABELS[status]}
	</Badge>
);

/** `currency` is null only for a session with no lines, whose amount is 0. */
export const formatSessionAmount = (session: {
	amount: number;
	currency: string | null;
}): string =>
	session.currency === null
		? "—"
		: formatMoney(session.amount, session.currency);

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

/** A path the buyer is sent to, or a dash when the session stored none. */
const PathField = ({
	label,
	path,
}: {
	label: string;
	path: string | null;
}): ReactElement => (
	<Field label={label}>
		{path === null ? (
			"—"
		) : (
			<span className="domain-field__value--mono" translate="no">
				{path}
			</span>
		)}
	</Field>
);

/** The link works only while the session is open; after that it is a record. */
const CheckoutLinkField = ({
	linkUrl,
	open,
}: {
	linkUrl: string | null;
	open: boolean;
}): ReactElement => {
	const [copied, copy] = useCopy();
	return (
		<Field label="Checkout link">
			{linkUrl === null ? (
				<span className="domain-field__value--empty">No shareable link</span>
			) : !open ? (
				<>
					<span
						className="domain-field__value--mono domain-field__value--empty"
						translate="no"
					>
						{linkUrl}
					</span>
					<span className="domain-note">No longer works</span>
				</>
			) : (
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
			)}
		</Field>
	);
};

const SessionFields = ({
	detail,
}: {
	detail: CheckoutSessionDetail;
}): ReactElement => {
	const { session } = detail;
	return (
		<div className="domain-fields">
			<Field label="Status">
				<CheckoutSessionStatusBadge status={session.status} />
			</Field>
			<Field label="Mode">{MODE_LABELS[session.mode]}</Field>
			<Field label="Customer">
				<Link
					className="domain-field__link"
					to="/customers/$id"
					params={{ id: session.customerId }}
					title={session.customerId}
				>
					{session.customerName ?? (
						<span translate="no">{shortId(session.customerId)}</span>
					)}
				</Link>
			</Field>
			<Field label="Amount">{formatSessionAmount(session)}</Field>
			<Field label="Created">
				<span title={session.createdAt}>
					{formatDateTime(session.createdAt)}
				</span>
			</Field>
			<Field label="Expires">
				<span title={session.expiresAt}>
					{formatDateTime(session.expiresAt)}
				</span>
				{session.pastExpiry ? (
					<span className="domain-note">Past expiry</span>
				) : null}
			</Field>
			{session.completedAt === null ? null : (
				<Field label="Completed">
					<span title={session.completedAt}>
						{formatDateTime(session.completedAt)}
					</span>
				</Field>
			)}
			<PathField label="Success path" path={detail.successPath} />
			<PathField label="Cancel path" path={detail.cancelPath} />
			<CheckoutLinkField
				linkUrl={session.linkUrl}
				open={session.status === "OPEN"}
			/>
		</div>
	);
};

const LineItemsCard = ({
	lineItems,
}: {
	lineItems: CheckoutSessionLineItem[];
}): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">
			Line items
			<Badge variant="secondary">{lineItems.length}</Badge>
		</h2>
		{lineItems.length === 0 ? (
			<p className="domain-panel__empty">This session has no line items.</p>
		) : (
			<Table className="domain-related-table" density="compact">
				<TableHeader>
					<TableRow>
						<TableHead>Product</TableHead>
						<TableHead className="domain-cell--amount">Unit price</TableHead>
						<TableHead className="domain-cell--amount">Quantity</TableHead>
						<TableHead className="domain-cell--amount">Amount</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{/* Two lines can bill the same price, so the price id alone is no key. */}
					{lineItems.map((line, index) => (
						<TableRow key={`${index}:${line.priceId}`}>
							<TableCell>
								<Link
									to="/products/$id"
									params={{ id: line.productId }}
									className="domain-row-link"
									title={`Open ${line.productId}`}
								>
									<span className="domain-cell__clip" title={line.productName}>
										{line.productName}
									</span>
								</Link>
							</TableCell>
							<TableCell className="domain-cell--amount">
								{formatMoney(line.unitAmount, line.currency)}
							</TableCell>
							<TableCell className="domain-cell--amount">
								{COUNT.format(line.quantity)}
							</TableCell>
							<TableCell className="domain-cell--amount">
								{formatMoney(line.amount, line.currency)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		)}
	</Card>
);

/** The intent the session produced; its own badge says whether it succeeded. */
const PaymentIntentCard = ({
	intent,
}: {
	intent: PaymentIntentSummary;
}): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">Payment intent</h2>
		<div className="domain-fields">
			<Field label="ID">
				<Link
					className="domain-field__link"
					to="/payment-intents/$id"
					params={{ id: intent.id }}
					title={`Open ${intent.id}`}
					translate="no"
				>
					<span className="domain-row-link__id">{shortId(intent.id)}</span>
				</Link>
			</Field>
			<Field label="Status">
				<Badge
					variant="secondary"
					className="domain-status"
					data-tone={statusTone(intent.status)}
				>
					{PAYMENT_INTENT_STATUS_LABELS[intent.status]}
				</Badge>
			</Field>
		</div>
	</Card>
);

export const CheckoutSessionDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useCheckoutSession(client, id);
	const backToList = useBackToList();
	const [expiring, setExpiring] = useState(false);
	// Expire unmounts the button that opened it; focus lands here rather
	// than falling to the document.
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
		<Link
			to="/checkout-sessions"
			search={initialCheckoutSessionsSearch}
			className="domain-detail__back"
			onClick={backToList}
		>
			<ArrowLeft size={14} aria-hidden="true" />
			Checkout sessions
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

	const { session, lineItems, paymentIntent, timeline } = detail.data;
	const expireLabel = handshake.readOnly
		? "Expire session — unavailable, this connector is read-only"
		: "Expire session";
	const title = <h2 className="domain-card__title">Session</h2>;

	return (
		<div className="domain-detail">
			{back}

			<div className="domain-detail__heading">
				<div className="domain-detail__title">
					<h1 ref={heading} className="domain-detail__amount" tabIndex={-1}>
						{formatSessionAmount(session)}
					</h1>
				</div>
				<div className="domain-detail__meta">
					<CheckoutSessionStatusBadge status={session.status} />
					<IdChip id={session.id} label="Copy session id" />
				</div>
			</div>

			<Card className="domain-card">
				{/* The head row pushes its last child to the trailing edge, so a
				    session that can no longer expire keeps its title bare. */}
				{session.status === "OPEN" ? (
					<div className="domain-card__head">
						{title}
						<div className="domain-detail__actions">
							<Button
								variant="outline"
								size="sm"
								disabled={handshake.readOnly}
								focusableWhenDisabled
								aria-label={expireLabel}
								title={handshake.readOnly ? expireLabel : undefined}
								onClick={() => setExpiring(true)}
							>
								Expire session
							</Button>
						</div>
					</div>
				) : (
					title
				)}
				<SessionFields detail={detail.data} />
			</Card>

			<LineItemsCard lineItems={lineItems} />
			{paymentIntent === null ? null : (
				<PaymentIntentCard intent={paymentIntent} />
			)}
			<TimelineCard events={timeline} record="checkout session" />

			<CheckoutSessionExpireDialog
				session={session}
				landing={heading}
				open={expiring}
				onOpenChange={setExpiring}
			/>
		</div>
	);
};
