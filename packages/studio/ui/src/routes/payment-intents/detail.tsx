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
import {
	formatDate,
	formatDateTime,
	formatMoney,
	orDash,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import { usePaymentIntent } from "../../lib/queries";
import { useBackToList } from "../customers/back-to-list";
import { useDomainClient } from "../customers/client";
import { IdChip } from "../customers/copy";
import { DomainErrorPanel } from "../customers/errors";

import "../domain.css";
import { PAYMENT_INTENT_STATUS_LABELS } from "./format";
import { initialPaymentIntentsSearch } from "./search";

const route = getRouteApi("/payment-intents/$id");

const COUNT = new Intl.NumberFormat();

/** Passthrough JSON the provider owns; the detail displays, never interprets. */
const toJson = (value: unknown): string => JSON.stringify(value, null, 2);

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

export const PaymentIntentDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = usePaymentIntent(client, id);
	const backToList = useBackToList();

	return (
		<div className="domain-detail" aria-busy={detail.isPending}>
			<div className="domain-detail__head">
				<Link
					to="/payment-intents"
					search={initialPaymentIntentsSearch}
					className="domain-detail__back"
					onClick={backToList}
				>
					<ArrowLeft size={14} aria-hidden="true" />
					Payment intents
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
					const { intent, events, transactions, refunds } = detail.data;
					return (
						<>
							<div className="domain-detail__title">
								<h1 className="domain-detail__amount">
									{formatMoney(intent.amount, intent.currency)}
								</h1>
								<Badge
									variant="secondary"
									className="domain-status"
									data-tone={statusTone(intent.status)}
								>
									{PAYMENT_INTENT_STATUS_LABELS[intent.status]}
								</Badge>
								<IdChip id={intent.id} label="Copy payment intent id" />
							</div>

							<Card className="domain-card">
								<h2 className="domain-card__title">Details</h2>
								<div className="domain-fields">
									<Field label="Provider">{intent.provider}</Field>
									<Field label="Customer" id={intent.customerId}>
										{intent.customerId === null ? (
											"—"
										) : (
											<Link
												className="domain-field__link"
												to="/customers/$id"
												params={{ id: intent.customerId }}
											>
												{intent.customerId}
											</Link>
										)}
									</Field>
									<Field label="Phone">{orDash(intent.phoneNumber)}</Field>
									<Field label="Description">
										{orDash(intent.description)}
									</Field>
									<Field label="Idempotency key" id={intent.idempotencyKey}>
										{orDash(intent.idempotencyKey)}
									</Field>
									<Field
										label="Provider transaction id"
										id={intent.providerTransactionId}
									>
										{orDash(intent.providerTransactionId)}
									</Field>
									<Field label="Completed at">
										{intent.completedAt === null
											? "—"
											: formatDateTime(intent.completedAt)}
									</Field>
									<Field label="Canceled at">
										{intent.canceledAt === null
											? "—"
											: formatDateTime(intent.canceledAt)}
									</Field>
								</div>
								{intent.lastError === null ||
								intent.lastError === undefined ? null : (
									<div className="domain-card__json">
										<h3 className="domain-card__subtitle">Last error</h3>
										<JsonCode value={toJson(intent.lastError)} />
									</div>
								)}
								<div className="domain-card__json">
									<h3 className="domain-card__subtitle">Metadata</h3>
									<JsonCode value={toJson(intent.metadata)} />
								</div>
							</Card>

							<Card className="domain-card">
								<h2 className="domain-card__title">
									Timeline
									<Badge variant="secondary">{events.length}</Badge>
								</h2>
								{events.length === 0 ? (
									<p className="domain-panel__empty">
										No events reference this intent yet.
									</p>
								) : (
									<Table className="domain-related-table">
										<TableHeader>
											<TableRow>
												<TableHead>Event</TableHead>
												<TableHead>Type</TableHead>
												<TableHead className="domain-cell--amount">
													Succeeded
												</TableHead>
												<TableHead className="domain-cell--amount">
													Failed
												</TableHead>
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
															<span
																className="domain-row-link__id"
																translate="no"
															>
																{shortId(event.id)}
															</span>
														</Link>
													</TableCell>
													<TableCell className="domain-cell--muted">
														{event.type}
													</TableCell>
													<TableCell className="domain-cell--amount">
														{COUNT.format(event.successfulDeliveries)}
													</TableCell>
													<TableCell className="domain-cell--amount">
														{COUNT.format(event.failedDeliveries)}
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

							<Card className="domain-card">
								<h2 className="domain-card__title">
									Transactions
									<Badge variant="secondary">{transactions.length}</Badge>
								</h2>
								{transactions.length === 0 ? (
									<p className="domain-panel__empty">
										No transactions settled this intent.
									</p>
								) : (
									<Table className="domain-related-table">
										<TableHeader>
											<TableRow>
												<TableHead>Transaction</TableHead>
												<TableHead>Type</TableHead>
												<TableHead>Status</TableHead>
												<TableHead className="domain-cell--amount">
													Amount
												</TableHead>
												<TableHead>Created</TableHead>
											</TableRow>
										</TableHeader>
										<TableBody>
											{transactions.map((txn) => (
												<TableRow key={txn.id}>
													<TableCell>
														<Link
															to="/transactions/$id"
															params={{ id: txn.id }}
															className="domain-row-link"
															title={`Open ${txn.id}`}
														>
															<span className="domain-row-link__id">
																{shortId(txn.id)}
															</span>
														</Link>
													</TableCell>
													<TableCell className="domain-cell--muted">
														{txn.type}
													</TableCell>
													<TableCell>
														<Badge
															variant="secondary"
															className="domain-status"
															data-tone={statusTone(txn.status)}
														>
															{txn.status}
														</Badge>
													</TableCell>
													<TableCell className="domain-cell--amount">
														{formatMoney(txn.amount, txn.currency)}
													</TableCell>
													<TableCell title={txn.createdAt}>
														{formatDate(txn.createdAt)}
													</TableCell>
												</TableRow>
											))}
										</TableBody>
									</Table>
								)}
							</Card>

							<Card className="domain-card">
								<h2 className="domain-card__title">
									Refunds
									<Badge variant="secondary">{refunds.length}</Badge>
								</h2>
								{refunds.length === 0 ? (
									<p className="domain-panel__empty">
										No refunds against this intent.
									</p>
								) : (
									<Table className="domain-related-table">
										<TableHeader>
											<TableRow>
												<TableHead>Refund</TableHead>
												<TableHead>Status</TableHead>
												<TableHead className="domain-cell--amount">
													Amount
												</TableHead>
												<TableHead>Reason</TableHead>
												<TableHead>Created</TableHead>
											</TableRow>
										</TableHeader>
										<TableBody>
											{refunds.map((refund) => (
												<TableRow key={refund.id}>
													<TableCell
														className="domain-rows__id"
														title={refund.id}
													>
														{shortId(refund.id)}
													</TableCell>
													<TableCell>
														<Badge
															variant="secondary"
															className="domain-status"
															data-tone={statusTone(refund.status)}
														>
															{refund.status}
														</Badge>
													</TableCell>
													<TableCell className="domain-cell--amount">
														{formatMoney(refund.amount, refund.currency)}
													</TableCell>
													<TableCell
														className="domain-cell--muted"
														title={refund.reason ?? undefined}
													>
														<span className="domain-cell__clip">
															{orDash(refund.reason)}
														</span>
													</TableCell>
													<TableCell title={refund.createdAt}>
														{formatDate(refund.createdAt)}
													</TableCell>
												</TableRow>
											))}
										</TableBody>
									</Table>
								)}
							</Card>
						</>
					);
				})()
			)}
		</div>
	);
};
