import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Pencil, Plus, Scale } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { DetailActions } from "../../components/detail-actions";
import { timeValue } from "../../components/detail-fields";
import {
	KeyFacts,
	MetadataCard,
	RawDataCard,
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
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import {
	PAYMENT_INTENT_COLUMNS,
	TIMELINE_COLUMNS,
	TRANSACTION_COLUMNS,
} from "../../components/related-cards";
import { TimeCell } from "../../components/time-cell";
import { physicalId, READ_ONLY_REASON } from "../../lib/detail-copy";
import { relatedEmptyText } from "../../lib/detail-vocabulary";
import { handshakeTimeZone } from "../../lib/domain-format";
import { useCustomer } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { initialCheckoutSessionsSearch } from "../checkout-sessions/search";
import { initialCreditNotesSearch } from "../credit-notes/search";
import { initialEventsSearch } from "../events/search";
import { initialInvoicesSearch } from "../invoices/search";
import { initialPaymentIntentsSearch } from "../payment-intents/search";
import { initialPaymentMethodsSearch } from "../payment-methods/search";
import { PaymentMethodCreateSheet } from "../payment-methods/write";
import { initialPayoutsSearch } from "../payouts/search";
import { initialSubscriptionsSearch } from "../subscriptions/search";
import { initialTransactionsSearch } from "../transactions/search";
import {
	BalanceAdjustSheet,
	BalanceHistoryCard,
	formatBalance,
} from "./balance";
import { useDomainClient } from "./client";

import "../domain.css";
import "./customer-detail.css";
import { BenefitsCard } from "./current-benefits";
import { customerName, defaultTimeZoneLabel } from "./format";
import {
	CREDIT_NOTE_COLUMNS,
	INVOICE_COLUMNS,
	PAYMENT_METHOD_COLUMNS,
	PAYOUT_COLUMNS,
	SUBSCRIPTION_COLUMNS,
} from "./related-columns";
import { initialCustomersSearch } from "./search";
import { CustomerSummaryStrip } from "./summary";
import { UsageLimitsCard } from "./usage-limits";
import { CustomerDeleteDialog, CustomerEditDialog } from "./write";

const route = getRouteApi("/customers/$id");

const EDIT_HOTKEY: RawHotkey = { key: "E" };

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Summary", count: 4 },
	{ kind: "fields", title: "Details", count: 5 },
	{ kind: "table", title: "Subscriptions", rows: 3 },
	{ kind: "table", title: "Invoices", rows: 3 },
	{ kind: "table", title: "Payment intents", rows: 3 },
	{ kind: "table", title: "Balance", rows: 2 },
	{ kind: "table", title: "Benefits", rows: 2 },
	{ kind: "table", title: "Transactions", rows: 3 },
	{ kind: "table", title: "Timeline", rows: 3 },
	{ kind: "json", title: "Raw data" },
];

export const CustomerDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [deleted, setDeleted] = useState(false);
	const detail = useCustomer(client, id, !deleted);
	const [editing, setEditing] = useState(false);
	const [removing, setRemoving] = useState(false);
	const [addingMethod, setAddingMethod] = useState(false);
	const [adjusting, setAdjusting] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	const writable =
		detail.error === null && detail.data !== undefined && !handshake.readOnly;
	const deletable = (detail.data?.customer.balance ?? 0) === 0;
	const actions = useMemo<StudioAction[]>(
		() =>
			writable
				? [
						{
							id: "customer.edit",
							label: "Edit customer",
							group: "This page",
							hotkey: EDIT_HOTKEY,
							keywords: ["update", "change"],
							run: () => setEditing(true),
						},
						{
							id: "customer.balance",
							label: "Grant or debit balance…",
							group: "This page",
							keywords: ["credit", "balance", "adjust"],
							run: () => setAdjusting(true),
						},
						...(deletable
							? [
									{
										id: "customer.delete",
										label: "Delete customer…",
										group: "This page",
										keywords: ["remove"],
										run: () => setRemoving(true),
									},
								]
							: []),
					]
				: [],
		[writable, deletable],
	);
	useRegisterActions(actions);
	useOpenInDatabaseAction({
		table: "customers",
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});

	const back = (
		<DetailBackLink to="/customers" search={initialCustomersSearch}>
			Customers
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Customers"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const {
		customer,
		subscriptions,
		paymentIntents,
		transactions,
		invoices,
		creditNotes,
		payouts,
		events,
		paymentMethods,
		benefitGrants,
		usageAlerts,
		summary,
		counts,
		testClock,
	} = detail.data;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const name = customerName(customer);

	return (
		<DetailPage title={name} section="Customers">
			<DetailHeader
				back={back}
				headingRef={heading}
				recordType="Customer"
				title={name}
				createdAt={customer.createdAt}
				testClock={
					testClock === null ? null : { id: testClock.id, name: testClock.name }
				}
				meta={
					testClock === null
						? []
						: [
								<DetailStamp
									key="clock"
									title="Time on this customer's test clock"
								>
									Clock time <TimeCell iso={testClock.frozenTime} />
								</DetailStamp>,
							]
				}
				id={customer.id}
				idSubject="customer ID"
				actions={
					<DetailActions
						menuLabel="More customer actions"
						secondary={[
							{
								id: "edit",
								label: "Edit",
								name: "Edit customer",
								icon: <Pencil aria-hidden="true" data-icon="inline-start" />,
								disabledReason: readOnly,
								onSelect: () => setEditing(true),
							},
						]}
						menu={[
							openInDatabaseMenuItem({ table: "customers", id: customer.id }),
							{
								id: "checkout",
								label: "View all checkout sessions",
								render: (
									<Link
										to="/checkout-sessions"
										search={{
											...initialCheckoutSessionsSearch,
											customer: customer.id,
										}}
									/>
								),
							},
							{
								id: "delete",
								label: "Delete customer…",
								destructive: true,
								disabledReason:
									readOnly ??
									(customer.balance > 0
										? `A customer with a balance of ${formatBalance(customer.balance)} cannot be deleted. Debit the balance to ${formatBalance(0)} first.`
										: null),
								onSelect: () => setRemoving(true),
							},
						]}
					/>
				}
			/>

			<CustomerSummaryStrip
				summary={summary}
				subscriptionCount={counts.subscriptions}
			/>

			<div className="customer-detail">
				<div className="customer-detail__body">
					<div className="customer-detail__details">
						<KeyFacts
							facts={[
								{
									label: "Email",
									value:
										customer.email === null || customer.email === "" ? null : (
											<a
												className="domain-field__link"
												href={`mailto:${customer.email}`}
											>
												{customer.email}
											</a>
										),
									title: customer.email ?? undefined,
								},
								{
									label: "Phone",
									value:
										customer.phoneNumber === null ||
										customer.phoneNumber === "" ? null : (
											<a
												className="domain-field__link"
												href={`tel:${customer.phoneNumber}`}
												translate="no"
											>
												{customer.phoneNumber}
											</a>
										),
								},
								{
									label: "External ID",
									value: customer.externalId,
									mono: true,
								},
								{
									label: "Time zone",
									value:
										customer.timeZone ??
										defaultTimeZoneLabel(handshakeTimeZone(handshake)),
									mono: customer.timeZone !== null,
								},
								{ label: "Created", value: timeValue(customer.createdAt) },
							]}
						/>
					</div>

					<div className="customer-detail__main">
						<RelatedRecords
							title="Subscriptions"
							columns={SUBSCRIPTION_COLUMNS}
							rows={subscriptions}
							count={counts.subscriptions}
							empty={relatedEmptyText(
								"subscriptions",
								"customer",
								"A subscription appears once the customer subscribes to a recurring price.",
							)}
							viewAll={{
								link: {
									to: "/subscriptions",
									search: {
										...initialSubscriptionsSearch,
										customer: customer.id,
									},
								},
								subject: "subscriptions",
							}}
						/>
						<RelatedRecords
							title="Invoices"
							columns={INVOICE_COLUMNS}
							rows={invoices}
							count={counts.invoices}
							empty={relatedEmptyText(
								"invoices",
								"customer",
								"An invoice appears when a subscription bills or an invoice is created for the customer.",
							)}
							viewAll={{
								link: {
									to: "/invoices",
									search: { ...initialInvoicesSearch, customer: customer.id },
								},
								subject: "invoices",
							}}
						/>
						<RelatedRecords
							title="Credit notes"
							columns={CREDIT_NOTE_COLUMNS}
							rows={creditNotes}
							count={counts.creditNotes}
							empty={relatedEmptyText(
								"credit notes",
								"customer",
								"A credit note appears when an invoice of the customer is credited.",
							)}
							viewAll={{
								link: {
									to: "/credit-notes",
									search: {
										...initialCreditNotesSearch,
										customer: customer.id,
									},
								},
								subject: "credit notes",
							}}
						/>
						<RelatedRecords
							title="Payment intents"
							columns={PAYMENT_INTENT_COLUMNS}
							rows={paymentIntents}
							count={counts.paymentIntents}
							empty={relatedEmptyText(
								"payment intents",
								"customer",
								"A payment intent appears when an M-PESA payment starts for the customer.",
							)}
							viewAll={{
								link: {
									to: "/payment-intents",
									search: {
										...initialPaymentIntentsSearch,
										customer: customer.id,
									},
								},
								subject: "payment intents",
							}}
						/>
						<RelatedRecords
							title="Payment methods"
							columns={PAYMENT_METHOD_COLUMNS}
							rows={paymentMethods}
							count={counts.paymentMethods}
							empty={relatedEmptyText(
								"payment methods",
								"customer",
								"Saved M-PESA phone numbers appear here.",
							)}
							viewAll={{
								link: {
									to: "/payment-methods",
									search: {
										...initialPaymentMethodsSearch,
										customer: customer.id,
									},
								},
								subject: "payment methods",
							}}
							actions={
								<DetailActions
									menuLabel="More payment method actions"
									secondary={[
										{
											id: "add-payment-method",
											label: "Add payment method",
											icon: (
												<Plus aria-hidden="true" data-icon="inline-start" />
											),
											disabledReason: readOnly,
											onSelect: () => setAddingMethod(true),
										},
									]}
								/>
							}
						/>
						<BalanceHistoryCard
							client={client}
							customerId={customer.id}
							balance={customer.balance}
							enabled={!deleted}
							actions={
								<DetailActions
									menuLabel="More balance actions"
									secondary={[
										{
											id: "adjust-balance",
											label: "Grant or debit",
											name: "Grant or debit balance",
											icon: (
												<Scale aria-hidden="true" data-icon="inline-start" />
											),
											disabledReason: readOnly,
											onSelect: () => setAdjusting(true),
										},
									]}
								/>
							}
						/>
						<BenefitsCard
							client={client}
							customerId={customer.id}
							grants={benefitGrants}
							grantCount={counts.benefitGrants}
							enabled={!deleted}
						/>
						<RelatedRecords
							title="Transactions"
							columns={TRANSACTION_COLUMNS}
							rows={transactions}
							count={counts.transactions}
							empty={relatedEmptyText(
								"transactions",
								"customer",
								"A transaction appears when a payment or refund is recorded for the customer.",
							)}
							viewAll={{
								link: {
									to: "/transactions",
									search: {
										...initialTransactionsSearch,
										customer: customer.id,
									},
								},
								subject: "transactions",
							}}
						/>
						<RelatedRecords
							title="Payouts"
							columns={PAYOUT_COLUMNS}
							rows={payouts}
							count={counts.payouts}
							empty={relatedEmptyText(
								"payouts",
								"customer",
								"A payout appears when money is sent to the customer's M-PESA number.",
							)}
							viewAll={{
								link: {
									to: "/payouts",
									search: { ...initialPayoutsSearch, customer: customer.id },
								},
								subject: "payouts",
							}}
						/>
						<RelatedRecords
							title="Timeline"
							columns={TIMELINE_COLUMNS}
							rows={events}
							count={counts.events}
							empty="No events reference this customer yet. Events such as customer.updated appear here."
							viewAll={{
								link: {
									to: "/events",
									search: {
										...initialEventsSearch,
										objectType: "customer",
										objectId: physicalId(customer.id),
									},
								},
								subject: "timeline events",
							}}
						/>
						<RawDataCard record={customer} table="customers" id={customer.id} />
					</div>

					<div className="customer-detail__usage">
						<UsageLimitsCard
							client={client}
							customerId={customer.id}
							alerts={usageAlerts}
							enabled={!deleted}
						/>
					</div>

					<div className="customer-detail__metadata">
						<MetadataCard metadata={customer.metadata} />
					</div>
				</div>
			</div>

			<CustomerEditDialog
				customer={customer}
				open={editing}
				onOpenChange={setEditing}
			/>
			<CustomerDeleteDialog
				customer={customer}
				open={removing}
				onOpenChange={setRemoving}
				onDeleted={() => {
					setDeleted(true);
					void navigate({ to: "/customers", search: initialCustomersSearch });
				}}
			/>
			<PaymentMethodCreateSheet
				customerId={customer.id}
				open={addingMethod}
				onOpenChange={setAddingMethod}
			/>
			<BalanceAdjustSheet
				customerId={customer.id}
				customerName={name}
				balance={customer.balance}
				open={adjusting}
				onOpenChange={setAdjusting}
			/>
		</DetailPage>
	);
};
