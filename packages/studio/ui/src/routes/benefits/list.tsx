import { Button } from "@senly/ui/react/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/react/input-group";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Plus, RefreshCw, Search, Ticket, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import {
	benefitStateSchema,
	benefitTypeSchema,
} from "../../../../src/lanes/domain/contract";
import type { BenefitSummary } from "../../../../src/lanes/domain/contract";
import { CountCell, IdCell, TextCell } from "../../components/cells";
import { DataTableToolbar } from "../../components/data-table/data-table-toolbar";
import { FacetFilter } from "../../components/data-table/facet-filter";
import {
	orderParam,
	SORT_ORDER_DEFAULT,
} from "../../components/data-table/search-fields";
import { SortMenu } from "../../components/data-table/sort-menu";
import type { SortState } from "../../components/data-table/sort-menu";
import { useListColumns } from "../../components/data-table/use-list-columns";
import { ViewMenu } from "../../components/data-table/view-menu";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager, listTotal } from "../../components/domain-pager";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { emptyFilterCopy, facetValueText } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useBenefitList,
	useFacetCounts,
	useListTotal,
} from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { initialBenefitGrantsSearch } from "../benefit-grants/search";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { benefitQueryFromSearch } from "./search";
import type { BenefitsSearch } from "./search";
import {
	BENEFIT_STATE_LABELS,
	BENEFIT_STATE_TONES,
	BENEFIT_TYPE_LABELS,
	BenefitStateBadge,
} from "./state";
import { BenefitsTabs } from "./tabs";
import { BenefitCreateSheet } from "./write";

import "../domain.css";
import "./benefits.css";

const route = getRouteApi("/benefits/");

const TYPE_OPTIONS = benefitTypeSchema.options.map((type) => ({
	value: type,
	label: BENEFIT_TYPE_LABELS[type],
}));

const STATE_OPTIONS = benefitStateSchema.options.map((state) => ({
	value: state,
	label: BENEFIT_STATE_LABELS[state],
	tone: BENEFIT_STATE_TONES[state],
}));

const CREATE_LABEL = "Create benefit";
const SEARCH_LABEL = "Search name or slug";

const BENEFIT_COLUMNS: ReadonlyArray<DomainColumn<BenefitSummary>> = [
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
		required: true,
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
		id: "slug",
		header: "Slug",
		kind: "id",
		priority: 2,
		cell: (benefit) => <IdCell value={benefit.slug} subject="slug" />,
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
		cell: (benefit) => <BenefitStateBadge state={benefit.state} />,
	},
	{
		id: "configuration",
		header: "Configuration",
		kind: "text",
		priority: 3,
		hiddenByDefault: true,
		title: (benefit) => benefit.configuration ?? undefined,
		cell: (benefit) => (
			<TextCell value={benefit.configuration} clip identifier />
		),
	},
	{
		id: "products",
		header: "Products",
		kind: "count",
		priority: 3,
		cell: (benefit) => <CountCell value={benefit.productCount} />,
	},
	{
		id: "activeGrants",
		header: "Active grants",
		kind: "count",
		priority: 2,
		cell: (benefit) =>
			benefit.grantedCount === 0 ? (
				<CountCell value={0} />
			) : (
				<Link
					to="/benefit-grants"
					search={{
						...initialBenefitGrantsSearch,
						benefit: benefit.id,
						status: ["GRANTED"],
					}}
					className="domain-row-link"
					title="Grants held by customers"
				>
					{benefit.grantedCount}
				</Link>
			),
	},
	{
		id: "revoked",
		header: "Revoked grants",
		kind: "count",
		priority: 3,
		hiddenByDefault: true,
		cell: (benefit) =>
			benefit.revokedCount === 0 ? (
				<CountCell value={0} />
			) : (
				<Link
					to="/benefit-grants"
					search={{
						...initialBenefitGrantsSearch,
						benefit: benefit.id,
						status: ["REVOKED"],
					}}
					className="domain-row-link"
					title="Grants taken back after a cancellation or removal"
				>
					{benefit.revokedCount}
				</Link>
			),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		sortable: true,
		cell: (benefit) => <TimeCell iso={benefit.createdAt} />,
	},
	idColumn((benefit) => benefit.id),
];

export const BenefitsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => benefitQueryFromSearch(search), [search]);
	const list = useBenefitList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<BenefitsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns("benefits", search.columns, (columns) =>
		setSearch({ columns }),
	);

	const box = useSearchTerm(search.q ?? "", (term) =>
		setSearch({ q: term.trim() === "" ? undefined : term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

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

	const typeCounts = useFacetCounts(client, "benefits", "type");
	const stateCounts = useFacetCounts(client, "benefits", "state");
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};

	const filters: ListFilter[] = [];
	if (committed !== "") {
		filters.push({ kind: "term", label: "name or slug", value: committed });
	}
	if (search.type !== undefined) {
		filters.push({
			kind: "value",
			label: "type",
			value: facetValueText(
				search.type.map((type) => BENEFIT_TYPE_LABELS[type]),
			),
		});
	}
	if (search.state !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: facetValueText(
				search.state.map((state) => BENEFIT_STATE_LABELS[state]),
			),
		});
	}
	const filtered = emptyFilterCopy("benefits", filters);
	const total = listTotal(
		useListTotal(client, "benefits", filtered === null),
		filters.length,
		[
			{ counts: typeCounts, selected: search.type },
			{ counts: stateCounts, selected: search.state },
		],
	);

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
						aria-label={
							handshake.readOnly
								? disabledActionLabel(CREATE_LABEL, READ_ONLY_REASON)
								: CREATE_LABEL
						}
						onClick={() => setCreating(true)}
					>
						<Plus aria-hidden="true" data-icon="inline-start" />
						{CREATE_LABEL}
					</Button>
				</div>
			</div>

			<DataTableToolbar
				search={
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
										searchInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
				}
				filters={
					<>
						<FacetFilter
							title="Type"
							options={TYPE_OPTIONS}
							counts={typeCounts}
							selected={search.type ?? []}
							onChange={(values) => {
								const parsed = benefitTypeSchema.array().safeParse(values);
								setSearch({
									type:
										parsed.success && parsed.data.length > 0
											? parsed.data
											: undefined,
									...firstPage,
								});
							}}
						/>
						<FacetFilter
							title="Status"
							options={STATE_OPTIONS}
							counts={stateCounts}
							selected={search.state ?? []}
							onChange={(values) => {
								const parsed = benefitStateSchema.array().safeParse(values);
								setSearch({
									state:
										parsed.success && parsed.data.length > 0
											? parsed.data
											: undefined,
									...firstPage,
								});
							}}
						/>
					</>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh benefits"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={BENEFIT_COLUMNS}
							value={shownColumns.value}
							onChange={shownColumns.onChange}
						/>
					</>
				}
			/>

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
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(benefit) => ({
							open: (
								<Link
									to="/benefits/$id"
									params={{ id: benefit.id }}
									state={{ from: "list" }}
								/>
							),
							table: "benefits",
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<Ticket />}
									title="No benefits yet"
									body="Benefits appear here when the app creates one or Studio adds one."
									action={
										handshake.readOnly ? undefined : (
											<Button
												variant="outline"
												size="sm"
												onClick={() => setCreating(true)}
											>
												<Plus aria-hidden="true" data-icon="inline-start" />
												{CREATE_LABEL}
											</Button>
										)
									}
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
						total={total}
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
