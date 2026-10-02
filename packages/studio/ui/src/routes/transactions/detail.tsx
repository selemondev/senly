import { Badge } from "@senly/ui/badge";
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
import type { ReactElement, ReactNode } from "react";

import { JsonCode } from "../../components/json-code";
import { StatusBadge } from "../../components/status-badge";
import {
	formatDateTime,
	formatMoney,
	orDash,
	statusTone,
} from "../../lib/domain-format";
import {
	providerLabel,
	TRANSACTION_STATUS_LABELS,
	TRANSACTION_TYPE_LABELS,
} from "../../lib/domain-labels";
import { useTransaction } from "../../lib/queries";
import { useBackToList } from "../customers/back-to-list";
import { useDomainClient } from "../customers/client";
import { IdChip } from "../customers/copy";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { signedAmount } from "./list";
import { groupLedgerEntries, initialTransactionsSearch } from "./search";

const route = getRouteApi("/transactions/$id");

/** Passthrough JSON the provider owns; the detail displays, never interprets. */
const toJson = (value: unknown): string => JSON.stringify(value, null, 2);

/** The last eight characters of a group id: enough to tell groups apart. */
const shortId = (id: string): string => id.slice(-8);

/**
 * A labelled field in the Details card; `—` when the value is absent. An
 * `id` field is an identifier: mono, one line, cut with an ellipsis and
 * whole in its title.
 */
const Field = ({
	label,
	id,
	children,
}: {
	label: string;
	id?: string | null;
	children: ReactNode;
}): ReactElement => (
	<div className="domain-field">
		<span className="domain-field__label">{label}</span>
		<span
			className={
				typeof id === "string" && id !== ""
					? "domain-field__value domain-field__value--mono domain-field__value--truncate"
					: "domain-field__value"
			}
			title={id ?? undefined}
			translate={typeof id === "string" ? "no" : undefined}
		>
			{children}
		</span>
	</div>
);

export const TransactionDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = useTransaction(client, id);
	const backToList = useBackToList();

	return (
		<div className="domain-detail" aria-busy={detail.isPending}>
			<div className="domain-detail__head">
				<Link
					to="/transactions"
					search={initialTransactionsSearch}
					className="domain-detail__back"
					onClick={backToList}
				>
					<ArrowLeft size={14} aria-hidden="true" />
					Transactions
				</Link>
			</div>

			{detail.error !== null ? (
				<DomainErrorPanel
					error={detail.error}
					onRetry={() => {
						void detail.refetch();
					}}
				/>
			) : detail.isPending ? (
				<Skeleton className="domain-detail__skeleton" />
			) : (
				(() => {
					const { transaction, ledger } = detail.data;
					const groups = groupLedgerEntries(ledger);
					return (
						<>
							<div className="domain-detail__title">
								<h1 className="domain-detail__amount">
									{signedAmount(transaction)}
								</h1>
								<span className="domain-detail__stamp">
									{TRANSACTION_TYPE_LABELS[transaction.type]}
								</span>
								<StatusBadge tone={statusTone(transaction.status)}>
									{TRANSACTION_STATUS_LABELS[transaction.status]}
								</StatusBadge>
								<IdChip id={transaction.id} label="Copy transaction id" />
							</div>

							<Card className="domain-card">
								<h2 className="domain-card__title">Details</h2>
								<div className="domain-fields">
									<Field label="Provider">
										{providerLabel(transaction.provider)}
									</Field>
									<Field label="Reference" id={transaction.providerReference}>
										{orDash(transaction.providerReference)}
									</Field>
									<Field label="Customer" id={transaction.customerId}>
										{transaction.customerId === null ? (
											"—"
										) : (
											<Link
												className="domain-field__link"
												to="/customers/$id"
												params={{ id: transaction.customerId }}
											>
												{transaction.customerId}
											</Link>
										)}
									</Field>
									<Field
										label="Payment intent"
										id={transaction.paymentIntentId}
									>
										<Link
											className="domain-field__link"
											to="/payment-intents/$id"
											params={{ id: transaction.paymentIntentId }}
										>
											{transaction.paymentIntentId}
										</Link>
									</Field>
									<Field label="Description">
										{orDash(transaction.description)}
									</Field>
									<Field label="Created">
										{formatDateTime(transaction.createdAt)}
									</Field>
									<Field label="Updated">
										{formatDateTime(transaction.updatedAt)}
									</Field>
								</div>
								<div className="domain-card__json">
									<h3 className="domain-card__subtitle">Provider metadata</h3>
									<JsonCode value={toJson(transaction.providerMetadata)} />
								</div>
								<div className="domain-card__json">
									<h3 className="domain-card__subtitle">Metadata</h3>
									<JsonCode value={toJson(transaction.metadata)} />
								</div>
							</Card>

							<Card className="domain-card">
								<h2 className="domain-card__title">
									Ledger entries
									<Badge variant="secondary">{ledger.length}</Badge>
								</h2>
								{groups.length === 0 ? (
									<p className="domain-panel__empty">
										No ledger entries recorded for this transaction.
									</p>
								) : (
									groups.map((group) => (
										<div
											key={group.entryGroupId}
											className="domain-ledger-group"
										>
											<div className="domain-ledger-group__head">
												<span
													className="domain-ledger-group__id"
													title={group.entryGroupId}
												>
													entry group {shortId(group.entryGroupId)}
												</span>
												<span className="domain-ledger-group__count">
													{group.legs.length}{" "}
													{group.legs.length === 1 ? "entry" : "entries"}
												</span>
												<Badge
													variant="secondary"
													className="domain-status"
													data-tone={group.balanced ? "positive" : "negative"}
												>
													{group.balanced ? "balanced" : "unbalanced"}
												</Badge>
											</div>
											<Table className="domain-related-table" density="compact">
												<TableHeader>
													<TableRow>
														<TableHead>Account</TableHead>
														<TableHead>Direction</TableHead>
														<TableHead className="domain-cell--amount">
															Amount
														</TableHead>
														<TableHead>Source</TableHead>
													</TableRow>
												</TableHeader>
												<TableBody>
													{group.legs.map((leg) => (
														<TableRow key={leg.id}>
															<TableCell>{leg.account}</TableCell>
															<TableCell>
																<Badge variant="secondary">
																	{leg.direction}
																</Badge>
															</TableCell>
															<TableCell className="domain-cell--amount">
																{formatMoney(leg.amount, leg.currency)}
															</TableCell>
															<TableCell
																className="domain-cell--muted"
																title={leg.sourceId}
															>
																{leg.sourceType}
															</TableCell>
														</TableRow>
													))}
												</TableBody>
											</Table>
										</div>
									))
								)}
							</Card>
						</>
					);
				})()
			)}
		</div>
	);
};
