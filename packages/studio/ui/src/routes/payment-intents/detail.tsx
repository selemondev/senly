import { getRouteApi, Link } from "@tanstack/react-router";
import { RotateCcw } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import type { RefundFull } from "../../../../src/lanes/domain/contract";
import {
	CALLBACK_FILTER_LABELS,
	CALLBACK_TABLE_COLUMNS,
} from "../../components/callback-columns";
import { DetailActions } from "../../components/detail-actions";
import {
	ActivityCard,
	AttentionBanner,
	RawDataCard,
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
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { failureTitle } from "../../components/payment-error";
import { TRANSACTION_TABLE_COLUMNS } from "../../components/related-cards";
import { RelatedPagedTable } from "../../components/related-table";
import { StatusBadge } from "../../components/status-badge";
import {
	CALLBACK_OUTCOME_LABELS,
	CALLBACK_OUTCOME_TONES,
	callbackKindLabel,
} from "../../lib/callback-labels";
import {
	callbackActivityRow,
	eventActivityRow,
} from "../../lib/detail-activity";
import { physicalId, READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	formatMoney,
	PAYMENT_INTENT_STATUS_TONES,
	shortId,
} from "../../lib/domain-format";
import { usePaymentIntent } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { initialEventsSearch } from "../events/search";
import { RefundCreateSheet, RefundTransferSheet } from "../refunds/write";
import { PAYMENT_INTENT_STATUS_LABELS } from "./format";
import { AttemptTimelineCard } from "./lifecycle-card";
import { ReconciliationCard } from "./reconciliation";
import {
	REFUND_TABLE_COLUMNS,
	TRANSACTION_FILTER_LABELS,
} from "./related-columns";
import { initialPaymentIntentsSearch } from "./search";

const route = getRouteApi("/payment-intents/$id");

const SECTION = "Payment intents";

const TABLE = "payment_intents";

const SKELETON: SkeletonLayout = {
	main: [
		{ kind: "fields", title: "Attempt timeline", count: 3 },
		{ kind: "table", title: "Callbacks", rows: 1 },
		{ kind: "table", title: "Transactions", rows: 1 },
		{ kind: "table", title: "Refunds", rows: 1 },
		{ kind: "table", title: "Activity", rows: 2 },
		{ kind: "json", title: "Raw data" },
	],
};

export const PaymentIntentDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = usePaymentIntent(client, id);
	const [creatingRefund, setCreatingRefund] = useState(false);
	const [recordedRefund, setRecordedRefund] = useState<RefundFull | null>(null);
	const heading = useRef<HTMLHeadingElement>(null);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});
	const back = (
		<DetailBackLink to="/payment-intents" search={initialPaymentIntentsSearch}>
			{SECTION}
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section={SECTION}
				notFound="unknown_payment_intent"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const {
		intent,
		events,
		callbacks,
		refunds,
		refundTarget,
		checkoutSessionId,
	} = detail.data;
	const target = refundTarget ?? {
		mode: "provider" as const,
		network: null,
		networkName: null,
		payer: null,
		step: 1,
		refundable: intent.amount,
	};
	const amount = formatMoney(intent.amount, intent.currency);

	const customerId = intent.customerId;

	const failureReason =
		intent.error?.message ?? intent.failureMessage ?? "No reason was recorded.";
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;

	return (
		<DetailPage
			title={amount}
			section={SECTION}
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					recordType="Payment intent"
					title={amount}
					kind="money"
					status={
						<StatusBadge
							tone={PAYMENT_INTENT_STATUS_TONES[intent.status]}
							title={failureTitle(intent.failureCode, intent.failureMessage)}
						>
							{PAYMENT_INTENT_STATUS_LABELS[intent.status]}
						</StatusBadge>
					}
					meta={[
						customerId === null ? null : (
							<DetailStamp key="customer">
								{intent.customerName ?? (
									<span translate="no">{shortId(customerId)}</span>
								)}
							</DetailStamp>
						),
					]}
					createdAt={intent.createdAt}
					updatedAt={intent.updatedAt}
					id={intent.id}
					idSubject="payment intent ID"
					actions={
						<DetailActions
							menuLabel="More payment intent actions"
							secondary={
								intent.status === "SUCCEEDED"
									? [
											{
												id: "refund",
												label: "Refund",
												icon: (
													<RotateCcw
														aria-hidden="true"
														data-icon="inline-start"
													/>
												),
												disabledReason:
													readOnly ??
													(target.mode === "none"
														? "This network does not take refunds"
														: target.refundable === 0
															? "This payment is fully refunded"
															: null),
												onSelect: () => setCreatingRefund(true),
											},
										]
									: []
							}
							menu={[openInDatabaseMenuItem({ table: TABLE, id })]}
						/>
					}
				/>
			}
			attention={
				intent.status === "FAILED" ? (
					<AttentionBanner
						title="Payment failed"
						action={
							intent.invoiceId !== null ? (
								<Link
									className="domain-field__link"
									to="/invoices/$id"
									params={{ id: intent.invoiceId }}
								>
									Open the invoice
								</Link>
							) : checkoutSessionId !== null ? (
								<Link
									className="domain-field__link"
									to="/checkout-sessions/$id"
									params={{ id: checkoutSessionId }}
								>
									Open the checkout session
								</Link>
							) : undefined
						}
					>
						{failureReason}
					</AttentionBanner>
				) : null
			}
			main={
				<>
					<AttemptTimelineCard detail={detail.data} />

					<ReconciliationCard key={intent.id} intent={intent} />

					<RelatedPagedTable
						relation="payment-intents.callbacks"
						parentId={intent.id}
						title="Callbacks"
						noun="callbacks"
						columns={CALLBACK_TABLE_COLUMNS}
						filterLabels={CALLBACK_FILTER_LABELS}
					/>

					<RelatedPagedTable
						relation="payment-intents.transactions"
						parentId={intent.id}
						title="Transactions"
						noun="transactions"
						columns={TRANSACTION_TABLE_COLUMNS}
						filterLabels={TRANSACTION_FILTER_LABELS}
					/>

					<RelatedPagedTable
						relation="payment-intents.refunds"
						parentId={intent.id}
						title="Refunds"
						noun="refunds"
						columns={REFUND_TABLE_COLUMNS}
					/>

					<ActivityCard
						record="payment intent"
						rows={[
							...events.map((event) => eventActivityRow(event)),
							...callbacks.map((callback) =>
								callbackActivityRow(
									callback,
									`${callbackKindLabel(callback.kind)} callback`,
									{
										label: CALLBACK_OUTCOME_LABELS[callback.outcome],
										tone: CALLBACK_OUTCOME_TONES[callback.outcome],
									},
								),
							),
						]}
						viewAll={{
							link: {
								to: "/events",
								search: {
									...initialEventsSearch,
									objectType: "payment_intent",
									objectId: physicalId(intent.id),
								},
							},
							subject: "timeline events",
						}}
					/>

					<RawDataCard
						table={TABLE}
						id={intent.id}
						record={{
							providerMetadata: intent.providerMetadata,
							lastError: intent.lastError,
						}}
					/>

					<RefundCreateSheet
						paymentIntentId={intent.id}
						currency={intent.currency}
						target={target}
						existingRefunds={refunds}
						open={creatingRefund}
						onOpenChange={setCreatingRefund}
						onRecorded={setRecordedRefund}
					/>

					{recordedRefund === null ? null : (
						<RefundTransferSheet
							refund={recordedRefund}
							step
							open
							onOpenChange={(open) => {
								if (!open) setRecordedRefund(null);
							}}
						/>
					)}
				</>
			}
		/>
	);
};
