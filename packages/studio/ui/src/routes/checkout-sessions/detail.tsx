import { CopyButton, useCopy } from "@senly/ui/react/copy-button";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Copy, ExternalLink } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type {
	CheckoutSessionLineItem,
	CheckoutSessionMode,
	CheckoutSessionStatus,
} from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import type {
	DetailAction,
	DetailMenuItem,
} from "../../components/detail-actions";
import { timeValue } from "../../components/detail-fields";
import {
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
import type { SkeletonLayout } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import {
	EVENT_TABLE_COLUMNS,
	PaymentIntentsCard,
} from "../../components/related-cards";
import { RelatedPagedTable } from "../../components/related-table";
import { StatusBadge } from "../../components/status-badge";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	CHECKOUT_SESSION_STATUS_TONES,
	formatMoney,
	shortId,
} from "../../lib/domain-format";
import { useCheckoutSession } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { initialCheckoutSessionsSearch } from "./search";
import { CheckoutSessionExpireDialog } from "./write";

const route = getRouteApi("/checkout-sessions/$id");

const TABLE = "checkout_sessions";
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

export const CheckoutSessionStatusBadge = ({
	status,
}: {
	status: CheckoutSessionStatus;
}): ReactElement => (
	<StatusBadge tone={CHECKOUT_SESSION_STATUS_TONES[status]}>
		{CHECKOUT_SESSION_STATUS_LABELS[status]}
	</StatusBadge>
);

export const formatSessionAmount = (session: {
	amount: number;
	currency: string | null;
}): string =>
	session.currency === null
		? "—"
		: formatMoney(session.amount, session.currency);

const CheckoutLinkValue = ({
	linkUrl,
	open,
}: {
	linkUrl: string | null;
	open: boolean;
}): ReactElement => {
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
			</>
		);
	}
	return (
		<span className="checkout-link">
			<span className="domain-field__value--mono" translate="no">
				{linkUrl}
			</span>
			<CopyButton value={linkUrl} subject="checkout link">
				Copy link
			</CopyButton>
		</span>
	);
};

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
				className="domain-row-link"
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

const SKELETON: SkeletonLayout = {
	aside: [
		{ kind: "fields", title: "Details", count: 8 },
		{ kind: "fields", title: "Totals", count: 3 },
		{ kind: "fields", title: "Metadata", count: 2 },
	],
	main: [
		{ kind: "table", title: "Line items", rows: 2 },
		{ kind: "table", title: "Payment intents", rows: 1 },
		{ kind: "table", title: "Events", rows: 3 },
	],
};

export const CheckoutSessionDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useCheckoutSession(client, id);
	const copy = useCopy();
	const [expiring, setExpiring] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	const loaded =
		detail.error === null && !handshake.readOnly ? detail.data : undefined;
	const status = loaded?.session.status;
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
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});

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
				notFound="unknown_checkout_session"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}

	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const {
		session,
		lineItems,
		paymentIntent,
		metadata,
		totals,
		invoice,
		testClock,
		raw,
		discount,
	} = detail.data;
	const amount =
		totals === null || totals.total === null
			? formatSessionAmount(session)
			: formatMoney(totals.total, totals.currency);
	const customerEmail =
		session.customerEmail === "" ? null : session.customerEmail;
	const lineRows: LineItemRow[] = lineItems.map((line, index) => ({
		...line,
		id: `${String(index)}:${line.priceId}`,
	}));
	const linkUrl = session.status === "OPEN" ? session.linkUrl : null;
	const primary: DetailAction | undefined =
		linkUrl === null
			? undefined
			: {
					id: "open_checkout",
					label: "Open checkout",
					icon: <ExternalLink aria-hidden="true" data-icon="inline-start" />,
					onSelect: () => {
						window.open(linkUrl, "_blank", "noopener,noreferrer");
					},
				};
	const secondary: DetailAction[] =
		linkUrl === null
			? []
			: [
					{
						id: "copy_link",
						label: "Copy link",
						icon: <Copy aria-hidden="true" data-icon="inline-start" />,
						onSelect: () => copy({ text: linkUrl, subject: "checkout link" }),
					},
				];
	const menu: DetailMenuItem[] = [openInDatabaseMenuItem({ table: TABLE, id })];
	if (session.status === "OPEN") {
		menu.push({
			id: "expire",
			label: "Expire session…",
			destructive: true,
			disabledReason: handshake.readOnly ? READ_ONLY_REASON : null,
			onSelect: () => setExpiring(true),
		});
	}

	return (
		<DetailPage
			title={amount}
			section="Checkout sessions"
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					recordType="Checkout session"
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
					]}
					createdAt={session.createdAt}
					testClock={testClock}
					id={session.id}
					idSubject="session ID"
					actions={
						<DetailActions
							menuLabel="More checkout session actions"
							primary={primary}
							secondary={secondary}
							menu={menu}
						/>
					}
				/>
			}
			aside={
				<>
					<KeyFacts
						facts={[
							{ label: "Mode", value: MODE_LABELS[session.mode] },
							{
								label: "Customer",
								mono: session.customerName === null,
								title: customerEmail ?? session.customerId,
								value: (
									<RecordLink
										link={{
											to: "/customers/$id",
											params: { id: session.customerId },
										}}
										id={session.customerId}
										label={session.customerName}
									/>
								),
							},
							{
								label: "Invoice",
								mono: true,
								hideWhenNull: true,
								value:
									invoice === null ? null : (
										<RecordLink
											link={{ to: "/invoices/$id", params: { id: invoice.id } }}
											id={invoice.id}
											label={invoice.number}
										/>
									),
							},
							{
								label: "Subscription",
								mono: true,
								hideWhenNull: true,
								value:
									session.subscriptionId === null ? null : (
										<RecordLink
											link={{
												to: "/subscriptions/$id",
												params: { id: session.subscriptionId },
											}}
											id={session.subscriptionId}
										/>
									),
							},
							{
								label: "Promotion code",
								mono: true,
								hideWhenNull: true,
								value:
									discount === null ? null : (
										<Link
											className="domain-field__link"
											to="/discounts/$id"
											params={{ id: discount.id }}
											title={discount.id}
											translate="no"
										>
											{discount.code ?? shortId(discount.id)}
										</Link>
									),
							},
							{
								label: "Payment link",
								mono: true,
								hideWhenNull: true,
								value:
									detail.data.paymentLinkId === null ? null : (
										<span translate="no" title={detail.data.paymentLinkId}>
											{detail.data.paymentLinkId}
										</span>
									),
							},
							...(session.status === "COMPLETE"
								? []
								: [
										{
											label:
												session.status === "EXPIRED" ? "Expired" : "Expires",
											value: timeValue(session.expiresAt),
										},
									]),
							{
								label: "Completed",
								value: timeValue(session.completedAt),
								hideWhenNull: true,
							},
							{
								label: "Success path",
								mono: true,
								value: detail.data.successPath,
							},
							{
								label: "Success URL",
								mono: true,
								hideWhenNull: true,
								value: detail.data.successUrl,
							},
							{
								label: "Cancel path",
								mono: true,
								value: detail.data.cancelPath,
							},
							{
								label: "Cancel URL",
								mono: true,
								hideWhenNull: true,
								value: detail.data.cancelUrl,
							},
							{
								label: "Checkout link",
								value: (
									<CheckoutLinkValue
										linkUrl={session.linkUrl}
										open={session.status === "OPEN"}
									/>
								),
							},
						]}
					/>

					{totals === null ? null : (
						<KeyFacts
							title="Totals"
							facts={[
								{
									label: "Subtotal",
									value: formatMoney(totals.subtotal, totals.currency),
								},
								{
									label: "Discount",
									hideWhenNull: true,
									value:
										totals.discount !== null && totals.discount > 0
											? `−${formatMoney(totals.discount, totals.currency)}`
											: !totals.fromInvoice && discount !== null
												? `Code ${discount.code ?? shortId(discount.id)}`
												: null,
								},
								{
									label: "VAT",
									hideWhenNull: true,
									value:
										totals.tax === null
											? null
											: formatMoney(totals.tax, totals.currency),
								},
								{
									label: "Total",
									hideWhenNull: true,
									value:
										totals.total === null
											? null
											: formatMoney(totals.total, totals.currency),
								},
							]}
						/>
					)}

					<MetadataCard metadata={metadata} />
				</>
			}
			main={
				<>
					<RelatedRecords
						title="Line items"
						columns={LINE_ITEM_COLUMNS}
						rows={lineRows}
						empty="This session has no line items."
					/>

					<PaymentIntentsCard
						intents={paymentIntent === null ? [] : [paymentIntent]}
						record="checkout session"
					/>

					<RelatedPagedTable
						relation="checkout-sessions.events"
						parentId={session.id}
						title="Events"
						noun="events"
						columns={EVENT_TABLE_COLUMNS}
					/>

					<RawDataCard table={TABLE} id={session.id} record={raw} />

					<CheckoutSessionExpireDialog
						session={session}
						landing={heading}
						open={expiring}
						onOpenChange={setExpiring}
					/>
				</>
			}
		/>
	);
};
