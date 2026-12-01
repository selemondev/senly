import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/input-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@senly/ui/tabs";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { providerCallbackOutcomeSchema } from "../../../../src/lanes/domain/contract";
import type {
	ProviderCallbackListRow,
	ProviderCallbackObjectType,
	ProviderCallbackOutcome,
} from "../../../../src/lanes/domain/contract";
import {
	EmptyCell,
	IdCell,
	LinkedRecordCell,
	MoneyCell,
	TextCell,
} from "../../components/cells";
import { ColumnsMenu } from "../../components/columns-menu";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { JsonCard } from "../../components/json-card";
import { StatusBadge } from "../../components/status-badge";
import { StreamTimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { jsonText } from "../../lib/detail-copy";
import { formatDuration, shortId } from "../../lib/domain-format";
import { providerLabel } from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useListTotal,
	useProviderCallback,
	useProviderCallbackList,
	useProviderReport,
} from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import "./callbacks.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import {
	CALLBACK_CORRELATION_LABEL,
	CALLBACK_OUTCOME_LABELS,
	CALLBACK_OUTCOME_TONES,
	callbackKindLabel,
	callbackQueryFromSearch,
	callbackResponseOf,
	providerResultOf,
} from "./search";
import type { CallbacksSearch } from "./search";

const route = getRouteApi("/callbacks/");

const ALL = "__all";

const SEARCH_LABEL = "receipt or provider reference";

const SEARCH_PLACEHOLDER = "Receipt or provider reference";

const HANDLED_ITEMS: Record<string, string> = {
	[ALL]: "All handled",
	...CALLBACK_OUTCOME_LABELS,
};

const VIEW_ALL = "all";
const VIEW_UNMATCHED = "unmatched";

const OBJECT_LABELS: Record<ProviderCallbackObjectType, string> = {
	payment_intent: "Payment intent",
	receipt: "Receipt",
	payout: "Payout",
	refund: "Refund",
};

export const CallbackOutcomeBadge = ({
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

const ObjectCell = ({
	object,
}: {
	object: ProviderCallbackListRow["object"];
}): ReactElement => {
	if (object === null) return <EmptyCell />;
	const label = `${OBJECT_LABELS[object.type]} ${shortId(object.id)}`;
	switch (object.type) {
		case "payment_intent":
			return (
				<LinkedRecordCell
					link={{ to: "/payment-intents/$id", params: { id: object.id } }}
					id={object.id}
					label={label}
				/>
			);
		case "receipt":
			return (
				<LinkedRecordCell
					link={{ to: "/receipts/$id", params: { id: object.id } }}
					id={object.id}
					label={label}
				/>
			);
		case "payout":
			return (
				<LinkedRecordCell
					link={{ to: "/payouts/$id", params: { id: object.id } }}
					id={object.id}
					label={label}
				/>
			);
		case "refund":
			return (
				<LinkedRecordCell
					link={{ to: "/refunds/$id", params: { id: object.id } }}
					id={object.id}
					label={label}
				/>
			);
	}
};

export const CALLBACK_COLUMNS: ReadonlyArray<
	DomainColumn<ProviderCallbackListRow>
> = [
	{
		id: "received",
		header: "Received",
		kind: "datetime",
		priority: 1,
		required: true,
		cell: (callback) => (
			<Link
				to="/callbacks/$id"
				params={{ id: callback.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				<StreamTimeCell iso={callback.createdAt} />
			</Link>
		),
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
		id: "object",
		header: "Object",
		kind: "id",
		priority: 2,
		cell: (callback) => <ObjectCell object={callback.object} />,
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

const CallbackPayload = ({ id }: { id: string }): ReactElement => {
	const client = useDomainClient();
	const detail = useProviderCallback(client, id);
	if (detail.isPending) {
		return (
			<p className="domain-related__empty" role="status">
				Loading payload…
			</p>
		);
	}
	if (detail.error !== null) {
		return (
			<div className="callback-payload">
				<p className="domain-related__empty">
					The payload could not be loaded.
				</p>
				<Button
					variant="outline"
					size="sm"
					onClick={() => {
						void detail.refetch();
					}}
				>
					Retry
				</Button>
			</div>
		);
	}
	const { headers, body, responseBody } = detail.data;
	const sections = [
		{ label: "Body", value: body },
		{
			label: "Headers",
			value: Object.keys(headers).length === 0 ? null : headers,
		},
		{ label: "Response", value: responseBody },
	].filter((section) => jsonText(section.value) !== null);
	return (
		<div className="callback-payload">
			{sections.length === 0 ? (
				<p className="domain-related__empty">No payload stored.</p>
			) : (
				<JsonCard title="Raw payload" sections={sections} />
			)}
		</div>
	);
};

export const CallbacksListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => callbackQueryFromSearch(search), [search]);
	const list = useProviderCallbackList(client, query);
	const report = useProviderReport(client);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<CallbacksSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const box = useSearchTerm(search.q ?? "", (term) =>
		setSearch({ q: term.trim() === "" ? undefined : term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

	const committed = (search.q ?? "").trim();

	const rows = list.data?.data ?? [];
	const providerOptions = useMemo(() => {
		const seen = new Set<string>();
		for (const entry of report.data?.providers ?? []) {
			seen.add(entry.name.toUpperCase());
		}
		for (const row of rows) {
			if (row.provider !== "") seen.add(row.provider.toUpperCase());
		}
		if (search.provider !== undefined) seen.add(search.provider.toUpperCase());
		return [...seen].sort();
	}, [report.data, rows, search.provider]);

	const providerItems = useMemo<Record<string, string>>(
		() => ({
			[ALL]: "All providers",
			...Object.fromEntries(
				providerOptions.map((name) => [name, providerLabel(name)]),
			),
		}),
		[providerOptions],
	);

	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "callbacks",
		search: { ref: searchInput, label: "Search callbacks" },
		hasRows: list.error === null && rows.length > 0,
	});

	const filters: ListFilter[] = [];
	if (committed !== "") {
		filters.push({ kind: "term", label: SEARCH_LABEL, value: committed });
	}
	if (search.provider !== undefined) {
		filters.push({
			kind: "value",
			label: "provider",
			value: providerLabel(search.provider),
		});
	}
	if (search.kind !== undefined) {
		filters.push({
			kind: "value",
			label: "kind",
			value: callbackKindLabel(search.kind),
		});
	}
	if (search.outcome !== undefined) {
		filters.push({
			kind: "value",
			label: "handled",
			value: CALLBACK_OUTCOME_LABELS[search.outcome],
		});
	}
	if (search.paymentIntent !== undefined) {
		filters.push({
			kind: "value",
			label: "payment intent",
			value: shortId(search.paymentIntent),
		});
	}
	const filtered = emptyFilterCopy("callbacks", filters);
	const total = useListTotal(client, "callbacks", filtered === null);
	const clearFilters = (): void => {
		box.clear();
		setSearch({
			provider: undefined,
			kind: undefined,
			outcome: undefined,
			paymentIntent: undefined,
			...firstPage,
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Callbacks</h1>
				</div>

				<div className="domain-list__tools">
					<Tabs
						value={
							search.outcome === undefined
								? VIEW_ALL
								: search.outcome === "unmatched"
									? VIEW_UNMATCHED
									: ""
						}
						onValueChange={(next: unknown) =>
							setSearch({
								outcome: next === VIEW_UNMATCHED ? "unmatched" : undefined,
								...firstPage,
							})
						}
					>
						<TabsList aria-label="Callback view">
							<TabsTrigger value={VIEW_ALL}>All</TabsTrigger>
							<TabsTrigger value={VIEW_UNMATCHED}>Unmatched</TabsTrigger>
						</TabsList>
					</Tabs>
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={searchInput}
							value={box.term}
							placeholder={SEARCH_PLACEHOLDER}
							aria-label={`Search callbacks by ${SEARCH_LABEL}`}
							aria-keyshortcuts="/"
							autoComplete="off"
							spellCheck={false}
							onChange={(event) => box.change(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter") box.submit();
							}}
						/>
						<InputGroupAddon>
							<Search aria-hidden="true" />
						</InputGroupAddon>
						{box.term === "" ? null : (
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									size="icon-xs"
									aria-label="Clear search"
									onClick={() => {
										box.clear();
										searchInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
					<Select
						items={providerItems}
						value={search.provider?.toUpperCase() ?? ALL}
						onValueChange={(next: unknown) => {
							const value = String(next);
							setSearch({
								provider: value === ALL ? undefined : value,
								...firstPage,
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by provider"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>{providerItems[ALL]}</SelectItem>
							{providerOptions.map((provider) => (
								<SelectItem key={provider} value={provider}>
									{providerLabel(provider)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<div className="domain-list__group">
						<Select
							items={HANDLED_ITEMS}
							value={search.outcome ?? ALL}
							onValueChange={(next: unknown) => {
								const value = String(next);
								setSearch({
									outcome:
										value === ALL
											? undefined
											: providerCallbackOutcomeSchema.parse(value),
									...firstPage,
								});
							}}
						>
							<SelectTrigger
								className="domain-filter"
								aria-label="Filter by handled"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={ALL}>{HANDLED_ITEMS[ALL]}</SelectItem>
								{providerCallbackOutcomeSchema.options.map((outcome) => (
									<SelectItem key={outcome} value={outcome}>
										{CALLBACK_OUTCOME_LABELS[outcome]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh callbacks"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
					</div>
					<ColumnsMenu
						columns={CALLBACK_COLUMNS}
						value={search.columns}
						onChange={(columns) => setSearch({ columns })}
					/>
				</div>
			</div>

			{search.paymentIntent === undefined ? null : (
				<div className="domain-chip-group domain-chip-group--filter">
					<Badge
						variant="outline"
						className="domain-chip"
						title={search.paymentIntent}
					>
						<span className="domain-chip__value domain-chip__value--name">
							payment intent{" "}
							<span translate="no">{shortId(search.paymentIntent)}</span>
						</span>
					</Badge>
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label="Clear payment intent filter"
						onClick={() =>
							setSearch({ paymentIntent: undefined, ...firstPage })
						}
					>
						<X aria-hidden="true" />
					</Button>
				</div>
			)}

			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void list.refetch();
					}}
				>
					{filtered === null ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<DomainListTable
						label="Callbacks"
						columns={CALLBACK_COLUMNS}
						visibleColumns={search.columns}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						expandedRow={{
							isExpanded: (row) => expanded.has(row.id),
							onToggle: (row) => {
								setExpanded((current) => {
									const next = new Set(current);
									if (!next.delete(row.id)) next.add(row.id);
									return next;
								});
							},
							toggleLabel: (row) =>
								`${expanded.has(row.id) ? "Hide" : "Show"} raw payload of callback ${shortId(row.id)}`,
							render: (row) => <CallbackPayload id={row.id} />,
						}}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No callbacks yet"
									body="Incoming provider callbacks appear here with their provider code and how Senly handled them."
								/>
							) : (
								<DomainEmpty
									title={filtered.title}
									body={filtered.body}
									action={
										<Button variant="outline" size="sm" onClick={clearFilters}>
											{filtered.action}
										</Button>
									}
								/>
							)
						}
					/>
					<DomainPager
						pager={pager}
						limit={search.limit}
						noun="Callbacks"
						total={total}
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
