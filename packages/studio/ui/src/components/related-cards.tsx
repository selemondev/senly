import { Badge } from "@senly/ui/badge";
import { Card } from "@senly/ui/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type {
	EventSummary,
	PaymentIntentSummary,
} from "../../../src/lanes/domain/contract";
import {
	formatDate,
	formatDateTime,
	formatMoney,
	shortId,
	statusTone,
} from "../lib/domain-format";
import { PAYMENT_INTENT_STATUS_LABELS } from "../routes/payment-intents/format";

const COUNT = new Intl.NumberFormat();

/**
 * A detail page's payment intents. `record` names what the page shows
 * ("invoice", "subscription") in the empty state.
 */
export const PaymentIntentsCard = ({
	intents,
	record,
}: {
	intents: PaymentIntentSummary[];
	record: string;
}): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">
			Payment intents
			<Badge variant="secondary">{intents.length}</Badge>
		</h2>
		{intents.length === 0 ? (
			<p className="domain-panel__empty">
				{`No payment intents for this ${record} yet.`}
			</p>
		) : (
			<Table className="domain-related-table">
				<TableHeader>
					<TableRow>
						<TableHead>Payment intent</TableHead>
						<TableHead>Status</TableHead>
						<TableHead className="domain-cell--amount">Amount</TableHead>
						<TableHead>Created</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{intents.map((intent) => (
						<TableRow key={intent.id}>
							<TableCell>
								<Link
									to="/payment-intents/$id"
									params={{ id: intent.id }}
									className="domain-row-link"
									title={`Open ${intent.id}`}
								>
									<span className="domain-row-link__id" translate="no">
										{shortId(intent.id)}
									</span>
								</Link>
							</TableCell>
							<TableCell>
								<Badge
									variant="secondary"
									className="domain-status"
									data-tone={statusTone(intent.status)}
								>
									{PAYMENT_INTENT_STATUS_LABELS[intent.status]}
								</Badge>
							</TableCell>
							<TableCell className="domain-cell--amount">
								{formatMoney(intent.amount, intent.currency)}
							</TableCell>
							<TableCell title={intent.createdAt}>
								{formatDate(intent.createdAt)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		)}
	</Card>
);

/**
 * The events that reference a detail page's record. `record` names it in the
 * empty state.
 */
export const TimelineCard = ({
	events,
	record,
}: {
	events: EventSummary[];
	record: string;
}): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">
			Timeline
			<Badge variant="secondary">{events.length}</Badge>
		</h2>
		{events.length === 0 ? (
			<p className="domain-panel__empty">
				{`No events reference this ${record} yet.`}
			</p>
		) : (
			<Table className="domain-related-table">
				<TableHeader>
					<TableRow>
						<TableHead>Event</TableHead>
						<TableHead>Type</TableHead>
						<TableHead className="domain-cell--amount">Succeeded</TableHead>
						<TableHead className="domain-cell--amount">Failed</TableHead>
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
									<span className="domain-row-link__id" translate="no">
										{shortId(event.id)}
									</span>
								</Link>
							</TableCell>
							<TableCell className="domain-cell--muted">{event.type}</TableCell>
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
);
