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
import {
	getRouteApi,
	Link,
	useLocation,
	useRouter,
} from "@tanstack/react-router";
import { ArrowLeft, Check, Copy } from "lucide-react";
import { useState } from "react";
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
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { initialPaymentIntentsSearch } from "./search";

const route = getRouteApi("/payment-intents/$id");

const COPIED_MS = 1600;

/** A one-off id copy button; the domain detail's only interactive chrome. */
const useCopy = (): {
	copied: boolean;
	copy: (value: string) => void;
} => {
	const [copied, setCopied] = useState(false);
	const copy = (value: string): void => {
		void navigator.clipboard
			?.writeText(value)
			.then(() => {
				setCopied(true);
				setTimeout(() => setCopied(false), COPIED_MS);
			})
			.catch(() => undefined);
	};
	return { copied, copy };
};

/** Passthrough JSON the provider owns; the detail displays, never interprets. */
const toJson = (value: unknown): string => JSON.stringify(value, null, 2);

/** A labelled field in the Details card; `—` when the value is absent. */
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

export const PaymentIntentDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = usePaymentIntent(client, id);
	const { copied, copy } = useCopy();
	const router = useRouter();
	const location = useLocation();

	return (
		<div className="domain-detail">
			<div className="domain-detail__head">
				<Link
					to="/payment-intents"
					search={initialPaymentIntentsSearch}
					className="domain-detail__back"
					onClick={(event) => {
						if (
							event.defaultPrevented ||
							event.button !== 0 ||
							event.metaKey ||
							event.ctrlKey ||
							event.shiftKey ||
							event.altKey ||
							location.state.from !== "list" ||
							!router.history.canGoBack()
						)
							return;
						event.preventDefault();
						router.history.back();
					}}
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
								<span className="domain-detail__amount">
									{formatMoney(intent.amount, intent.currency)}
								</span>
								<Badge
									variant="secondary"
									className="domain-status"
									data-tone={statusTone(intent.status)}
								>
									{intent.status}
								</Badge>
								<button
									type="button"
									className="domain-idchip"
									aria-label="Copy payment intent id"
									onClick={() => copy(intent.id)}
								>
									<code>{intent.id}</code>
									{copied ? (
										<Check size={12} aria-hidden="true" />
									) : (
										<Copy size={12} aria-hidden="true" />
									)}
								</button>
							</div>

							<Card className="domain-card">
								<h2 className="domain-card__title">Details</h2>
								<div className="domain-fields">
									<Field label="Provider">{intent.provider}</Field>
									<Field label="Customer">
										{intent.customerId === null ? (
											"—"
										) : (
											<Link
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
									<Field label="Idempotency key">
										{orDash(intent.idempotencyKey)}
									</Field>
									<Field label="Provider transaction id">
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
									<p className="domain-empty__body">
										No events reference this intent yet.
									</p>
								) : (
									<Table className="domain-rows__table">
										<TableHeader>
											<TableRow>
												<TableHead>Event</TableHead>
												<TableHead>Type</TableHead>
												<TableHead>Deliveries</TableHead>
												<TableHead>Created</TableHead>
											</TableRow>
										</TableHeader>
										<TableBody>
											{events.map((event) => (
												<TableRow key={event.id}>
													<TableCell title={event.id}>
														<Link to="/events/$id" params={{ id: event.id }}>
															{shortId(event.id)}
														</Link>
													</TableCell>
													<TableCell className="domain-cell--muted">
														{event.type}
													</TableCell>
													<TableCell>
														{event.successfulDeliveries}/{event.deliveryCount}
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
									<p className="domain-empty__body">
										No transactions settled this intent.
									</p>
								) : (
									<Table className="domain-rows__table">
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
													<TableCell title={txn.id}>
														<Link
															to="/transactions/$id"
															params={{ id: txn.id }}
														>
															{shortId(txn.id)}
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
									<p className="domain-empty__body">
										No refunds against this intent.
									</p>
								) : (
									<Table className="domain-rows__table">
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
													<TableCell className="domain-cell--muted">
														{orDash(refund.reason)}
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
