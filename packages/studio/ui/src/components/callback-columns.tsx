import type { ReactElement } from "react";

import type {
	ProviderCallbackListRow,
	ProviderCallbackOutcome,
} from "../../../src/lanes/domain/contract";
import {
	CALLBACK_CORRELATION_LABEL,
	CALLBACK_OUTCOME_LABELS,
	CALLBACK_OUTCOME_TONES,
	callbackKindLabel,
	callbackResponseOf,
	providerResultOf,
} from "../lib/callback-labels";
import { formatDuration } from "../lib/domain-format";
import { providerLabel } from "../lib/domain-labels";
import { EmptyCell, IdCell, MoneyCell, TextCell } from "./cells";
import type { DomainColumn } from "./domain-columns";
import { idColumn } from "./domain-columns";
import { withSortKeys } from "./related-columns";
import type { RelatedColumn } from "./related-columns";
import { StatusBadge } from "./status-badge";
import { StreamTimeCell } from "./time-cell";

const CallbackOutcomeBadge = ({
	outcome,
	code,
}: {
	outcome: ProviderCallbackOutcome;
	code: string | null;
}): ReactElement => (
	<StatusBadge tone={CALLBACK_OUTCOME_TONES[outcome]} title={code ?? undefined}>
		{CALLBACK_OUTCOME_LABELS[outcome]}
	</StatusBadge>
);

const CALLBACK_COLUMNS: ReadonlyArray<DomainColumn<ProviderCallbackListRow>> = [
	{
		id: "received",
		header: "Received",
		kind: "datetime",
		priority: 1,
		required: true,
		cell: (callback) => <StreamTimeCell iso={callback.createdAt} />,
	},
	{
		id: "provider",
		header: "Provider",
		kind: "text",
		priority: 1,
		cell: (callback) => providerLabel(callback.provider),
	},
	{
		id: "kind",
		header: "Kind",
		kind: "text",
		priority: 1,
		cell: (callback) => callbackKindLabel(callback.kind),
	},
	{
		id: "outcome",
		header: "Outcome",
		kind: "status",
		priority: 1,
		cell: (callback) => {
			const result = providerResultOf(callback.providerCode);
			return result === null ? (
				<EmptyCell />
			) : (
				<StatusBadge
					tone={result.tone}
					title={callback.resultDescription ?? undefined}
				>
					{result.label}
				</StatusBadge>
			);
		},
	},
	{
		id: "providerCode",
		header: "Provider code",
		kind: "text",
		priority: 2,
		title: (callback) =>
			[callback.providerCode, callback.resultDescription]
				.filter((part) => part !== null)
				.join(" ") || undefined,
		cell: (callback) =>
			callback.providerCode === null && callback.resultDescription === null ? (
				<EmptyCell />
			) : (
				<span className="domain-cell__clip">
					{callback.providerCode === null ? null : (
						<span translate="no">{callback.providerCode}</span>
					)}
					{callback.providerCode !== null && callback.resultDescription !== null
						? " "
						: null}
					{callback.resultDescription}
				</span>
			),
	},
	{
		id: "handled",
		header: "Handled",
		kind: "status",
		priority: 1,
		cell: (callback) => (
			<CallbackOutcomeBadge
				outcome={callback.outcome}
				code={callback.outcomeCode}
			/>
		),
	},
	{
		id: "response",
		header: "Response",
		kind: "text",
		priority: 3,
		cell: (callback) => {
			const response = callbackResponseOf(callback);
			return response === null ? (
				<EmptyCell />
			) : (
				<span>
					{response.status}
					{response.verdict === null ? null : ` · ${response.verdict}`}
				</span>
			);
		},
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 2,
		cell: (callback) =>
			callback.amount === null ? (
				<EmptyCell />
			) : (
				<MoneyCell amount={callback.amount} currency={callback.currency} />
			),
	},
	{
		id: "phone",
		header: "Payer",
		kind: "id",
		priority: 3,
		title: (callback) =>
			callback.phone === null
				? undefined
				: "Stored masked when the provider masks identifiers",
		cell: (callback) => <TextCell value={callback.phone} identifier />,
	},
	{
		id: "receipt",
		header: "Receipt",
		kind: "id",
		priority: 2,
		cell: (callback) => (
			<IdCell value={callback.receiptNumber} subject="receipt" />
		),
	},
	{
		id: "correlation",
		header: "Reference",
		kind: "id",
		priority: 3,
		title: () => CALLBACK_CORRELATION_LABEL,
		cell: (callback) => (
			<IdCell
				value={callback.providerReference}
				subject={CALLBACK_CORRELATION_LABEL}
			/>
		),
	},
	{
		id: "duration",
		header: "Duration",
		kind: "count",
		priority: 3,
		hiddenByDefault: true,
		cell: (callback) =>
			callback.durationMs === null ? (
				<EmptyCell />
			) : (
				formatDuration(callback.durationMs)
			),
	},
	{
		...idColumn((callback: ProviderCallbackListRow) => callback.id),
		priority: 3,
		hiddenByDefault: true,
	},
];

const SECONDARY_COLUMNS: ReadonlySet<string> = new Set([
	"response",
	"phone",
	"correlation",
	"provider",
]);

export const CALLBACK_TABLE_COLUMNS: RelatedColumn<ProviderCallbackListRow>[] =
	withSortKeys(
		CALLBACK_COLUMNS.map((column) =>
			SECONDARY_COLUMNS.has(column.id)
				? { ...column, hiddenByDefault: true }
				: column,
		),
		{ received: "created", handled: "outcome" },
	);

export const CALLBACK_FILTER_LABELS = { outcome: CALLBACK_OUTCOME_LABELS };
