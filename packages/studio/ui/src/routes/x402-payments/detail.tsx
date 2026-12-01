import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import type {
	RefundFull,
	X402PaymentSummary,
} from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import type {
	DetailAction,
	DetailMenuItem,
} from "../../components/detail-actions";
import { KeyFacts, RawDataCard } from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonLayout } from "../../components/detail-page";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { StatusBadge } from "../../components/status-badge";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { explainDomainError } from "../../lib/domain-errors";
import { formatDateTime, formatMoney } from "../../lib/domain-format";
import { usePaymentIntent, useX402Payment } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { RefundCreateSheet, RefundTransferSheet } from "../refunds/write";
import {
	initialX402PaymentsSearch,
	X402_PAYMENT_STATUS_LABELS,
	X402_PAYMENT_STATUS_TONES,
} from "./format";
import { X402KeepSheet } from "./keep";

const route = getRouteApi("/x402-payments/$id");

const SECTION = "x402 payments";

const TABLE = "x402_payments";

const SKELETON: SkeletonLayout = {
	aside: [{ kind: "fields", title: "Details", count: 8 }],
	main: [{ kind: "json", title: "Raw data" }],
};

const X402RefundSheets = ({
	payment,
	open,
	onOpenChange,
}: {
	payment: X402PaymentSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement | null => {
	const client = useDomainClient();
	const intent = usePaymentIntent(client, payment.paymentIntentId);
	const [recorded, setRecorded] = useState<RefundFull | null>(null);
	if (intent.data === undefined) return null;
	const target = intent.data.refundTarget ?? {
		mode: "provider" as const,
		network: null,
		networkName: null,
		payer: null,
		step: 1,
		refundable: payment.amount,
	};
	return (
		<>
			<RefundCreateSheet
				paymentIntentId={payment.paymentIntentId}
				currency={payment.currency}
				target={target}
				existingRefunds={intent.data.refunds}
				open={open}
				onOpenChange={onOpenChange}
				onRecorded={setRecorded}
			/>
			{recorded === null ? null : (
				<RefundTransferSheet
					refund={recorded}
					step
					open
					onOpenChange={(next) => {
						if (!next) setRecorded(null);
					}}
				/>
			)}
		</>
	);
};

const RefundableActions = ({
	payment,
	keep,
	onRefund,
	databaseItem,
}: {
	payment: X402PaymentSummary;
	keep: DetailAction;
	onRefund: () => void;
	databaseItem: DetailMenuItem;
}): ReactElement | null => {
	const client = useDomainClient();
	const intent = usePaymentIntent(client, payment.paymentIntentId);
	const refund: DetailMenuItem = {
		id: "refund",
		label: "Refund payment…",
		disabledReason:
			intent.error !== null
				? `The payment intent didn't load. ${explainDomainError(intent.error).body}`
				: intent.data === undefined
					? "Loading the payment intent…"
					: null,
		onSelect: onRefund,
	};
	return (
		<DetailActions
			menuLabel="More x402 payment actions"
			primary={keep}
			menu={[refund, databaseItem]}
		/>
	);
};

export const X402PaymentDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useX402Payment(client, id);
	const [keeping, setKeeping] = useState(false);
	const [refunding, setRefunding] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});
	const back = (
		<DetailBackLink to="/x402-payments" search={initialX402PaymentsSearch}>
			{SECTION}
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section={SECTION}
				notFound="unknown_x402_payment"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { payment } = detail.data;
	const amount = formatMoney(payment.amount, payment.currency);
	const undelivered = payment.status === "UNDELIVERED";
	const settleable = undelivered && payment.keptAt === null;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const unsettleableReason = !undelivered
		? "Only a payment that was paid but not delivered can be kept or refunded here."
		: payment.keptAt !== null
			? "This payment was already kept as revenue."
			: null;

	const keep: DetailAction = {
		id: "keep",
		label: "Keep payment",
		disabledReason: readOnly ?? unsettleableReason,
		onSelect: () => setKeeping(true),
	};
	const refund: DetailMenuItem = {
		id: "refund",
		label: "Refund payment…",
		disabledReason: readOnly ?? unsettleableReason,
		onSelect: () => setRefunding(true),
	};
	const databaseItem = openInDatabaseMenuItem({ table: TABLE, id });

	return (
		<DetailPage
			title={amount}
			section={SECTION}
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					recordType="x402 payment"
					title={amount}
					kind="money"
					status={
						<StatusBadge tone={X402_PAYMENT_STATUS_TONES[payment.status]}>
							{X402_PAYMENT_STATUS_LABELS[payment.status]}
						</StatusBadge>
					}
					meta={[
						<DetailStamp key="resource">
							<span translate="no">
								{payment.method} {payment.resourceUrl}
							</span>
						</DetailStamp>,
						<DetailStamp key="payer">
							<span translate="no">{payment.payer}</span>
						</DetailStamp>,
					]}
					createdAt={payment.createdAt}
					id={payment.id}
					idSubject="x402 payment ID"
					actions={
						settleable && readOnly === null ? (
							<RefundableActions
								payment={payment}
								keep={keep}
								onRefund={() => setRefunding(true)}
								databaseItem={databaseItem}
							/>
						) : (
							<DetailActions
								menuLabel="More x402 payment actions"
								primary={undelivered ? keep : undefined}
								menu={[...(undelivered ? [refund] : []), databaseItem]}
							/>
						)
					}
				/>
			}
			aside={
				<>
					<KeyFacts
						facts={[
							{
								label: "Resource",
								mono: true,
								value: `${payment.method} ${payment.resourceUrl}`,
							},
							{ label: "Payer", mono: true, value: payment.payer },
							{ label: "Network", value: payment.networkName },
							{
								label: "Transaction",
								mono: true,
								hideWhenNull: true,
								value:
									payment.transaction ===
									null ? null : payment.transactionUrl === null ? (
										payment.transaction
									) : (
										<a
											className="domain-field__link"
											href={payment.transactionUrl}
											target="_blank"
											rel="noreferrer"
										>
											{payment.transaction}
										</a>
									),
							},
							{
								label: "Payment intent",
								mono: true,
								value: (
									<Link
										className="domain-field__link"
										to="/payment-intents/$id"
										params={{ id: payment.paymentIntentId }}
									>
										{payment.paymentIntentId}
									</Link>
								),
							},
							{
								label: "Agent identity",
								mono: true,
								hideWhenNull: true,
								value: payment.agentIdentityId,
							},
							{
								label: "Customer",
								mono: true,
								hideWhenNull: true,
								value:
									payment.customerId === null ? null : (
										<Link
											className="domain-field__link"
											to="/customers/$id"
											params={{ id: payment.customerId }}
										>
											{payment.customerId}
										</Link>
									),
							},
							{
								label: "Delivered",
								hideWhenNull: true,
								value:
									payment.deliveredAt === null
										? null
										: formatDateTime(payment.deliveredAt),
							},
							{
								label: "Kept",
								hideWhenNull: true,
								value:
									payment.keptAt === null
										? null
										: formatDateTime(payment.keptAt),
							},
						]}
					/>
				</>
			}
			main={
				<>
					<RawDataCard table={TABLE} id={payment.id} record={payment} />

					{settleable && readOnly === null ? (
						<>
							<X402KeepSheet
								payment={payment}
								open={keeping}
								onOpenChange={setKeeping}
							/>
							<X402RefundSheets
								payment={payment}
								open={refunding}
								onOpenChange={setRefunding}
							/>
						</>
					) : null}
				</>
			}
		/>
	);
};
