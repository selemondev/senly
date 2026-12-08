import { Tabs, TabsContent, TabsList, TabsTrigger } from "@senly/ui/react/tabs";
import type { RawHotkeyChord } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Pencil, Plus, Scale } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { DetailActions } from "../../components/detail-actions";
import { RawDataCard } from "../../components/detail-layout";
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
import {
	EVENT_TABLE_COLUMNS,
	PAYMENT_INTENT_TABLE_COLUMNS,
	TRANSACTION_TABLE_COLUMNS,
} from "../../components/related-cards";
import { RelatedPagedTable } from "../../components/related-table";
import { TimeCell } from "../../components/time-cell";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	TRANSACTION_STATUS_LABELS,
	TRANSACTION_TYPE_LABELS,
} from "../../lib/domain-labels";
import { useCustomer } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { initialCheckoutSessionsSearch } from "../checkout-sessions/search";
import {
	CREDIT_NOTE_OUTCOME_LABELS,
	CREDIT_NOTE_STATUS_LABELS,
} from "../credit-notes/format";
import { PAYMENT_INTENT_STATUS_LABELS } from "../payment-intents/format";
import { PaymentMethodCreateSheet } from "../payment-methods/write";
import { PAYOUT_STATUS_LABELS } from "../payouts/format";
import { SUBSCRIPTION_STATUS_LABELS } from "../subscriptions/format";
import { BalanceAdjustSheet, BalanceHistoryCard } from "./balance";
import { useDomainClient } from "./client";

import "../domain.css";
import "./customer-detail.css";
import { BenefitsCard } from "./current-benefits";
import { customerName } from "./format";
import {
	CREDIT_NOTE_TABLE_COLUMNS,
	INVOICE_TABLE_COLUMNS,
	PAYOUT_TABLE_COLUMNS,
} from "./related-columns";
import {
	PAYMENT_METHOD_LIST_TABLE_COLUMNS,
	SUBSCRIPTION_LIST_TABLE_COLUMNS,
} from "./related-table-columns";
import { initialCustomersSearch } from "./search";
import { UsageLimitsCard } from "./usage-limits";
import { CustomerDeleteDialog, CustomerEditDialog } from "./write";

const route = getRouteApi("/customers/$id");

const EDIT_HOTKEY: RawHotkeyChord = { key: "E" };

const SUBSCRIPTION_FILTER_LABELS = {
	status: SUBSCRIPTION_STATUS_LABELS,
};

const CREDIT_NOTE_FILTER_LABELS = {
	status: CREDIT_NOTE_STATUS_LABELS,
	outcome: CREDIT_NOTE_OUTCOME_LABELS,
};

const PAYMENT_INTENT_FILTER_LABELS = {
	status: PAYMENT_INTENT_STATUS_LABELS,
};

const TRANSACTION_FILTER_LABELS = {
	status: TRANSACTION_STATUS_LABELS,
	type: TRANSACTION_TYPE_LABELS,
};

const PAYOUT_FILTER_LABELS = {
	status: PAYOUT_STATUS_LABELS,
};

const SKELETON: SkeletonLayout = {
	main: [
		{ kind: "table", title: "Balance", rows: 2 },
		{ kind: "table", title: "Benefits", rows: 2 },
		{ kind: "table", title: "Usage limits", rows: 2 },
		{ kind: "table", title: "Subscriptions", rows: 3 },
		{ kind: "table", title: "Invoices", rows: 3 },
		{ kind: "table", title: "Credit notes", rows: 2 },
		{ kind: "table", title: "Payment intents", rows: 3 },
		{ kind: "table", title: "Payment methods", rows: 2 },
		{ kind: "table", title: "Transactions", rows: 3 },
		{ kind: "table", title: "Payouts", rows: 2 },
		{ kind: "table", title: "Events", rows: 3 },
		{ kind: "json", title: "Raw data" },
	],
};

export const CustomerDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const { tab } = route.useSearch();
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
	const hasBalance = Object.values(detail.data?.customer.balances ?? {}).some(
		(amount) => amount > 0,
	);
	const deletable = !hasBalance;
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
				notFound="unknown_customer"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { customer, usageAlerts, counts, testClock } = detail.data;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const name = customerName(customer);

	const paymentsCount =
		counts.paymentIntents +
		counts.transactions +
		counts.creditNotes +
		counts.payouts;
	const benefitsCount = counts.benefitGrants + usageAlerts.length;

	return (
		<DetailPage
			title={name}
			section="Customers"
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					recordType="Customer"
					title={name}
					testClock={
						testClock === null
							? null
							: { id: testClock.id, name: testClock.name }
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
										(hasBalance
											? "A customer with a non-zero balance cannot be deleted. Debit every currency balance to zero first."
											: null),
									onSelect: () => setRemoving(true),
								},
							]}
						/>
					}
				/>
			}
			main={
				<>
					<Tabs
						value={tab ?? "overview"}
						onValueChange={(next) => {
							const value = String(next);
							void navigate({
								search:
									value === "payments" ||
									value === "benefits" ||
									value === "activity"
										? { tab: value }
										: {},
								replace: true,
							});
						}}
						className="domain-tabs"
					>
						<TabsList className="domain-tabs__list">
							<TabsTrigger value="overview">Overview</TabsTrigger>
							<TabsTrigger value="payments">
								Payments
								{paymentsCount > 0 ? (
									<span className="domain-tabs__count">{paymentsCount}</span>
								) : null}
							</TabsTrigger>
							<TabsTrigger value="benefits">
								Benefits & usage
								{benefitsCount > 0 ? (
									<span className="domain-tabs__count">{benefitsCount}</span>
								) : null}
							</TabsTrigger>
							<TabsTrigger value="activity">
								Activity
								{counts.events > 0 ? (
									<span className="domain-tabs__count">{counts.events}</span>
								) : null}
							</TabsTrigger>
						</TabsList>

						<TabsContent value="overview" className="domain-tabs__panel">
							<RelatedPagedTable
								relation="customers.subscriptions"
								parentId={customer.id}
								title="Subscriptions"
								noun="subscriptions"
								columns={SUBSCRIPTION_LIST_TABLE_COLUMNS}
								filterLabels={SUBSCRIPTION_FILTER_LABELS}
							/>

							<RelatedPagedTable
								relation="customers.invoices"
								parentId={customer.id}
								title="Invoices"
								noun="invoices"
								columns={INVOICE_TABLE_COLUMNS}
							/>

							<RelatedPagedTable
								relation="customers.payment-methods"
								parentId={customer.id}
								title="Payment methods"
								noun="payment methods"
								columns={PAYMENT_METHOD_LIST_TABLE_COLUMNS}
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
								balances={customer.balances}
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
						</TabsContent>

						<TabsContent value="payments" className="domain-tabs__panel">
							<RelatedPagedTable
								relation="customers.payment-intents"
								parentId={customer.id}
								title="Payment intents"
								noun="payment intents"
								columns={PAYMENT_INTENT_TABLE_COLUMNS}
								filterLabels={PAYMENT_INTENT_FILTER_LABELS}
							/>

							<RelatedPagedTable
								relation="customers.transactions"
								parentId={customer.id}
								title="Transactions"
								noun="transactions"
								columns={TRANSACTION_TABLE_COLUMNS}
								filterLabels={TRANSACTION_FILTER_LABELS}
							/>

							<RelatedPagedTable
								relation="customers.credit-notes"
								parentId={customer.id}
								title="Credit notes"
								noun="credit notes"
								columns={CREDIT_NOTE_TABLE_COLUMNS}
								filterLabels={CREDIT_NOTE_FILTER_LABELS}
							/>

							<RelatedPagedTable
								relation="customers.payouts"
								parentId={customer.id}
								title="Payouts"
								noun="payouts"
								columns={PAYOUT_TABLE_COLUMNS}
								filterLabels={PAYOUT_FILTER_LABELS}
							/>
						</TabsContent>

						<TabsContent value="benefits" className="domain-tabs__panel">
							<BenefitsCard
								client={client}
								customerId={customer.id}
								enabled={!deleted}
							/>

							<UsageLimitsCard
								client={client}
								customerId={customer.id}
								alerts={usageAlerts}
								enabled={!deleted}
							/>
						</TabsContent>

						<TabsContent value="activity" className="domain-tabs__panel">
							<RelatedPagedTable
								relation="customers.events"
								parentId={customer.id}
								title="Events"
								noun="events"
								columns={EVENT_TABLE_COLUMNS}
							/>

							<RawDataCard
								record={customer}
								table="customers"
								id={customer.id}
							/>
						</TabsContent>
					</Tabs>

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
							void navigate({
								to: "/customers",
								search: initialCustomersSearch,
							});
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
						balances={customer.balances}
						open={adjusting}
						onOpenChange={setAdjusting}
					/>
				</>
			}
		/>
	);
};
