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
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, Search, X } from "lucide-react";
import { useMemo, useRef } from "react";
import type { ReactElement } from "react";

import {
	providerCallbackKindSchema,
	providerCallbackOutcomeSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	ProviderCallbackOutcome,
	ProviderCallbackSummary,
} from "../../../../src/lanes/domain/contract";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { StatusBadge, StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { formatMoney, shortId } from "../../lib/domain-format";
import { providerLabel } from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useProviderCallbackList } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import {
	CALLBACK_KIND_LABELS,
	CALLBACK_OUTCOME_LABELS,
	CALLBACK_OUTCOME_TONES,
	callbackQueryFromSearch,
} from "./search";
import type { CallbacksSearch } from "./search";

const route = getRouteApi("/callbacks/");

const ALL = "__all";

const SEARCH_LABEL = "reference or receipt number";

const SEARCH_PLACEHOLDER = "Reference or receipt number";

const KIND_ITEMS: Record<string, string> = {
	[ALL]: "All kinds",
	...CALLBACK_KIND_LABELS,
};

const OUTCOME_ITEMS: Record<string, string> = {
	[ALL]: "All outcomes",
	...CALLBACK_OUTCOME_LABELS,
};

const empty = <span className="domain-cell__empty">—</span>;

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

const CALLBACK_COLUMNS: ReadonlyArray<DomainColumn<ProviderCallbackSummary>> = [
	idColumn((callback) => callback.id),
	{
		id: "received",
		header: "Received",
		kind: "datetime",
		priority: 1,
		cell: (callback) => (
			<Link
				to="/callbacks/$id"
				params={{ id: callback.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				<TimeCell iso={callback.createdAt} />
			</Link>
		),
	},
	{
		id: "provider",
		header: "Provider",
		kind: "text",
		priority: 2,
		cell: (callback) => providerLabel(callback.provider),
	},
	{
		id: "kind",
		header: "Kind",
		kind: "text",
		priority: 2,
		cell: (callback) => CALLBACK_KIND_LABELS[callback.kind],
	},
	{
		id: "outcome",
		header: "Outcome",
		kind: "status",
		priority: 1,
		cell: (callback) => (
			<StatusCell>
				<CallbackOutcomeBadge
					outcome={callback.outcome}
					code={callback.outcomeCode}
				/>
			</StatusCell>
		),
	},
	{
		id: "resultCode",
		header: "Result code",
		kind: "id",
		priority: 3,
		cell: (callback) =>
			callback.resultCode === null ? (
				empty
			) : (
				<span translate="no">{callback.resultCode}</span>
			),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 2,
		cell: (callback) =>
			callback.amount === null
				? empty
				: formatMoney(callback.amount, callback.currency),
	},
	{
		id: "reference",
		header: "Reference",
		kind: "id",
		priority: 3,
		title: (callback) => callback.providerReference ?? undefined,
		cell: (callback) =>
			callback.providerReference === null ? (
				empty
			) : (
				<span className="domain-cell__clip" translate="no">
					{callback.providerReference}
				</span>
			),
	},
	{
		id: "paymentIntent",
		header: "Payment intent",
		kind: "id",
		priority: 3,
		title: (callback) => callback.paymentIntentId ?? undefined,
		cell: (callback) =>
			callback.paymentIntentId === null ? (
				empty
			) : (
				<Link
					to="/payment-intents/$id"
					params={{ id: callback.paymentIntentId }}
					className="domain-row-link"
					translate="no"
				>
					{shortId(callback.paymentIntentId)}
				</Link>
			),
	},
];

export const CallbacksListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => callbackQueryFromSearch(search), [search]);
	const list = useProviderCallbackList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<CallbacksSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const box = useSearchTerm(search.q ?? "", (term) =>
		setSearch({ q: term.trim() === "" ? undefined : term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	const committed = (search.q ?? "").trim();

	const rows = list.data?.data ?? [];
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
	if (search.kind !== undefined) {
		filters.push({
			kind: "value",
			label: "kind",
			value: CALLBACK_KIND_LABELS[search.kind],
		});
	}
	if (search.outcome !== undefined) {
		filters.push({
			kind: "value",
			label: "outcome",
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
	const clearFilters = (): void => {
		box.clear();
		setSearch({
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
						items={KIND_ITEMS}
						value={search.kind ?? ALL}
						onValueChange={(next: unknown) => {
							const value = String(next);
							setSearch({
								kind:
									value === ALL
										? undefined
										: providerCallbackKindSchema.parse(value),
								...firstPage,
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by kind"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>{KIND_ITEMS[ALL]}</SelectItem>
							{providerCallbackKindSchema.options.map((kind) => (
								<SelectItem key={kind} value={kind}>
									{CALLBACK_KIND_LABELS[kind]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<div className="domain-list__group">
						<Select
							items={OUTCOME_ITEMS}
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
								aria-label="Filter by outcome"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={ALL}>{OUTCOME_ITEMS[ALL]}</SelectItem>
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
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No callbacks yet"
									body="STK, C2B, Transaction Status and Reversal callbacks from M-Pesa appear here with their outcome."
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
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
