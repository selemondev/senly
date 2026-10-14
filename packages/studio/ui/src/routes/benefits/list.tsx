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
import { Plus, RefreshCw, Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import {
	benefitStateSchema,
	benefitTypeSchema,
} from "../../../../src/lanes/domain/contract";
import type { BenefitSummary } from "../../../../src/lanes/domain/contract";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { STATUS_FILTER_LABEL } from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useBenefitList } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { benefitQueryFromSearch } from "./search";
import type { BenefitsSearch } from "./search";
import {
	ALL_LIVE_LABEL,
	BENEFIT_STATE_LABELS,
	BENEFIT_TYPE_LABELS,
	BenefitStateBadge,
} from "./state";
import { BenefitsTabs } from "./tabs";
import { BenefitCreateSheet } from "./write";

import "../domain.css";
import "./benefits.css";

const route = getRouteApi("/benefits/");

/** A filter's "no filter" option — a Select needs a non-empty value. */
const ALL = "__all";

const ALL_TYPES_LABEL = "All types";

const TYPE_ITEMS: Record<string, string> = {
	[ALL]: ALL_TYPES_LABEL,
	...BENEFIT_TYPE_LABELS,
};

const STATE_ITEMS: Record<string, string> = {
	[ALL]: ALL_LIVE_LABEL,
	...BENEFIT_STATE_LABELS,
};

const CREATE_LABEL = "Create benefit";
const SEARCH_LABEL = "Search name or slug";

const COUNT = new Intl.NumberFormat("en-US");

const BENEFIT_COLUMNS: ReadonlyArray<DomainColumn<BenefitSummary>> = [
	idColumn((benefit) => benefit.id),
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
		className: "domain-rows__name",
		title: (benefit) => benefit.description ?? benefit.name,
		cell: (benefit) => (
			<Link
				to="/benefits/$id"
				params={{ id: benefit.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				<span className="domain-cell__clip">{benefit.name}</span>
			</Link>
		),
	},
	{
		id: "type",
		header: "Type",
		kind: "text",
		priority: 3,
		cell: (benefit) => BENEFIT_TYPE_LABELS[benefit.type],
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (benefit) => (
			<StatusCell>
				<BenefitStateBadge state={benefit.state} />
			</StatusCell>
		),
	},
	{
		id: "slug",
		header: "Slug",
		kind: "id",
		priority: 3,
		title: (benefit) => benefit.slug,
		cell: (benefit) => (
			<span className="domain-cell__clip" translate="no">
				{benefit.slug}
			</span>
		),
	},
	{
		id: "products",
		header: "Products",
		kind: "count",
		priority: 3,
		cell: (benefit) => COUNT.format(benefit.productCount),
	},
	{
		id: "granted",
		header: "Granted",
		kind: "count",
		priority: 2,
		cell: (benefit) => COUNT.format(benefit.grantedCount),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (benefit) => <TimeCell iso={benefit.createdAt} />,
	},
];

export const BenefitsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => benefitQueryFromSearch(search), [search]);
	const list = useBenefitList(client, query);

	const setSearch = (patch: Partial<BenefitsSearch>): void => {
		// `replace` so paging does not fill history the back button must walk out of.
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// Untrimmed, so typing a space survives; a new term resets the cursor to page one.
	const box = useSearchTerm(search.q ?? "", (term) =>
		setSearch({ q: term.trim() === "" ? undefined : term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	// The box runs ahead of the fetch, so the empty state names the term the lane answered.
	const committed = (search.q ?? "").trim();

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "benefits",
		search: { ref: searchInput, label: "Search benefits" },
		hasRows: list.error === null && rows.length > 0,
		create: handshake.readOnly
			? undefined
			: { label: CREATE_LABEL, run: () => setCreating(true) },
	});

	const filters: ListFilter[] = [];
	if (committed !== "") {
		filters.push({ kind: "term", label: "name or slug", value: committed });
	}
	if (search.type !== undefined) {
		filters.push({
			kind: "value",
			label: "type",
			value: BENEFIT_TYPE_LABELS[search.type],
		});
	}
	if (search.state !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: BENEFIT_STATE_LABELS[search.state],
		});
	}
	const filtered = emptyFilterCopy("benefits", filters);

	const clearFilters = (): void => {
		box.clear();
		setSearch({ type: undefined, state: undefined, ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<BenefitsTabs view="benefits" />
				</div>

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						// Disabled, not hidden, so the reason reaches screen readers instead of a tooltip.
						aria-label={
							handshake.readOnly
								? disabledActionLabel(CREATE_LABEL, READ_ONLY_REASON)
								: CREATE_LABEL
						}
						onClick={() => setCreating(true)}
					>
						<Plus size={14} aria-hidden="true" data-icon="inline-start" />
						{CREATE_LABEL}
					</Button>
				</div>

				<div className="domain-list__tools">
					<InputGroup className="domain-search benefit-search">
						<InputGroupInput
							ref={searchInput}
							value={box.term}
							placeholder={SEARCH_LABEL}
							aria-label={SEARCH_LABEL}
							aria-keyshortcuts="/"
							autoComplete="off"
							spellCheck={false}
							maxLength={100}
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
										// The button leaves with the term, so focus returns to the box.
										searchInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
					<Select
						items={TYPE_ITEMS}
						value={search.type ?? ALL}
						onValueChange={(next: unknown) => {
							const parsed = benefitTypeSchema.safeParse(next);
							setSearch({
								type: parsed.success ? parsed.data : undefined,
								...firstPage,
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by type"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>{ALL_TYPES_LABEL}</SelectItem>
							{benefitTypeSchema.options.map((type) => (
								<SelectItem key={type} value={type}>
									{BENEFIT_TYPE_LABELS[type]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<div className="domain-list__group">
						<Select
							items={STATE_ITEMS}
							value={search.state ?? ALL}
							onValueChange={(next: unknown) => {
								const parsed = benefitStateSchema.safeParse(next);
								setSearch({
									state: parsed.success ? parsed.data : undefined,
									...firstPage,
								});
							}}
						>
							<SelectTrigger
								className="domain-filter"
								aria-label={STATUS_FILTER_LABEL}
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={ALL}>{ALL_LIVE_LABEL}</SelectItem>
								{benefitStateSchema.options.map((state) => (
									<SelectItem key={state} value={state}>
										{BENEFIT_STATE_LABELS[state]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Button
							variant="ghost"
							size="icon"
							className="domain-list__refresh"
							aria-label="Refresh"
							data-busy={list.isFetching}
							onClick={() => {
								void list.refetch();
							}}
						>
							<RefreshCw size={14} aria-hidden="true" />
						</Button>
					</div>
				</div>
			</div>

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
						label="Benefits"
						columns={BENEFIT_COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No benefits yet"
									body="Benefits appear here when the app creates one or Studio adds one."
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
						noun="Benefits"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
			<BenefitCreateSheet open={creating} onOpenChange={setCreating} />
		</div>
	);
};
