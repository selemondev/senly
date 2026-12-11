import { Alert, AlertDescription, AlertTitle } from "@senly/ui/react/alert";
import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/react/input-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import { Skeleton } from "@senly/ui/react/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/react/table";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
	columnVisibilityFeature,
	coreFeatures,
	flexRender,
	functionalUpdate,
	rowSortingFeature,
	useTable,
} from "@tanstack/react-table";
import type {
	ColumnDef,
	SortingState,
	ColumnVisibilityState,
} from "@tanstack/react-table";
import {
	ArrowDown,
	ArrowUp,
	ChevronLeft,
	ChevronRight,
	ChevronsUpDown,
	RefreshCw,
	Search,
	TriangleAlert,
	X,
} from "lucide-react";
import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { ReactElement, ReactNode } from "react";

import { RELATED } from "../../../src/lanes/domain/related/contract";
import type {
	RelatedKey,
	RelatedRow,
} from "../../../src/lanes/domain/related/contract";
import { explainDomainError } from "../lib/domain-errors";
import { emptyFilterCopy, facetValueText } from "../lib/empty-filter-copy";
import type { ListFilter } from "../lib/empty-filter-copy";
import { useRelatedList } from "../lib/related-queries";
import {
	hasActiveFilters,
	isRelatedPageSize,
	mergeSearch,
	nextOffset,
	previousOffset,
	readRelatedState,
	relatedWireQuery,
	relationFilters,
	relatedRange,
	relatedSearchPatch,
	RELATED_PAGE_SIZES,
} from "../lib/related-table-state";
import type {
	RelatedFilter,
	RelatedFilterLabels,
	RelatedTablePage,
	RelatedPatch,
	RelatedState,
	RelatedStateConfig,
} from "../lib/related-table-state";
import { useSearchTerm } from "../lib/search-term";
import { useRefresh } from "../lib/use-refresh";
import { useDomainClient } from "../routes/customers/client";
import { ViewMenu } from "./data-table/view-menu";
import {
	cellClassName,
	headerClassName,
	skeletonRowCount,
} from "./domain-columns";
import { visibleColumnIds } from "./domain-columns";
import { DomainEmpty } from "./domain-list-table";
import type { RelatedColumn } from "./related-columns";

import "../routes/domain.css";
import "./related-table.css";

const COUNT = new Intl.NumberFormat("en-US");
const ALL = "__all";

const DESC_FIRST_KINDS: ReadonlySet<string> = new Set([
	"date",
	"datetime",
	"money",
	"count",
]);

const SORT_ICONS = {
	asc: ArrowUp,
	desc: ArrowDown,
} as const;

type Features = typeof relatedFeatures;

const relatedFeatures = {
	...coreFeatures,
	rowSortingFeature,
	columnVisibilityFeature,
};

export type RelatedTableViewProps<T extends object> = {
	id?: string | undefined;
	title: string;
	noun: string;
	columns: ReadonlyArray<RelatedColumn<T>>;
	filters: ReadonlyArray<RelatedFilter>;
	searchHint?: string | undefined;
	state: RelatedState;
	page: RelatedTablePage<T> | undefined;
	pending: boolean;
	fetching: boolean;
	error: Error | null;
	empty: string;
	actions?: ReactNode;
	stickyLastColumn?: boolean;
	refreshing?: boolean;
	onChange: (patch: RelatedPatch) => void;
	onRetry: () => void;
	onRefresh?: () => void;
};

const RelatedSearch = ({
	noun,
	hint,
	applied,
	onApply,
}: {
	noun: string;
	hint: string;
	applied: string;
	onApply: (term: string) => void;
}): ReactElement => {
	const input = useRef<HTMLInputElement>(null);
	const box = useSearchTerm(applied, onApply);
	return (
		<InputGroup className="domain-search">
			<InputGroupInput
				ref={input}
				value={box.term}
				placeholder={hint}
				aria-label={`Search ${noun}: ${hint.toLowerCase()}`}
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
							input.current?.focus();
						}}
					>
						<X aria-hidden="true" />
					</InputGroupButton>
				</InputGroupAddon>
			)}
		</InputGroup>
	);
};

const FilterSelect = ({
	filter,
	noun,
	value,
	onChange,
}: {
	filter: RelatedFilter;
	noun: string;
	value: string | undefined;
	onChange: (next: string | undefined) => void;
}): ReactElement => {
	const items = useMemo(
		() => ({
			[ALL]: filter.allLabel,
			...Object.fromEntries(
				filter.options.map((option) => [option.value, option.label]),
			),
		}),
		[filter],
	);
	return (
		<Select
			items={items}
			value={value ?? ALL}
			onValueChange={(next: string | null) =>
				onChange(next === null || next === ALL ? undefined : next)
			}
		>
			<SelectTrigger
				className="domain-filter"
				aria-label={`Filter ${noun} by ${filter.label.toLowerCase()}`}
			>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value={ALL}>{filter.allLabel}</SelectItem>
				{filter.options.map((option) => (
					<SelectItem key={option.value} value={option.value}>
						{option.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
};

export const RelatedPager = ({
	noun,
	state,
	page,
	onChange,
}: {
	noun: string;
	state: RelatedState;
	page: RelatedTablePage<unknown>;
	onChange: (patch: RelatedPatch) => void;
}): ReactElement | null => {
	const range = relatedRange(state, page.data.length, page.total);
	const previous = previousOffset(state);
	const next = nextOffset(state, page);
	if (page.total <= RELATED_PAGE_SIZES[0] && previous === null) return null;
	return (
		<div className="domain-pager related-table__pager">
			<span className="domain-pager__range" role="status">
				{range === null
					? null
					: `Showing ${COUNT.format(range.from)}–${COUNT.format(range.to)} of ${COUNT.format(range.total)}`}
			</span>
			<div className="domain-pager__controls">
				<Select
					value={String(state.limit)}
					onValueChange={(value: string | null) => {
						if (value === null) return;
						const size = Number(value);
						if (isRelatedPageSize(size)) onChange({ limit: size });
					}}
				>
					<SelectTrigger
						className="domain-pager__size"
						aria-label={`${noun} per page`}
					>
						<SelectValue>
							{(selected: string | null) => `${String(selected)} per page`}
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						{RELATED_PAGE_SIZES.map((size) => (
							<SelectItem key={size} value={String(size)}>
								{size} per page
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Button
					variant="outline"
					size="icon"
					aria-label="Previous page"
					disabled={previous === null}
					focusableWhenDisabled
					onClick={() => {
						if (previous !== null) onChange({ offset: previous });
					}}
				>
					<ChevronLeft aria-hidden="true" />
				</Button>
				<Button
					variant="outline"
					size="icon"
					aria-label="Next page"
					disabled={next === null}
					focusableWhenDisabled
					onClick={() => {
						if (next !== null) onChange({ offset: next });
					}}
				>
					<ChevronRight aria-hidden="true" />
				</Button>
			</div>
		</div>
	);
};

const activeFilters = (
	state: RelatedState,
	filters: ReadonlyArray<RelatedFilter>,
): ListFilter[] => {
	const active: ListFilter[] = [];
	if (state.q !== "") {
		active.push({ kind: "term", label: "search", value: state.q });
	}
	for (const filter of filters) {
		const value = state.filters[filter.key];
		if (value === undefined) continue;
		active.push({
			kind: "value",
			label: filter.label.toLowerCase(),
			value:
				filter.options.find((option) => option.value === value)?.label ?? value,
		});
	}
	return active;
};

type ReportEmpty = (noun: string, empty: boolean) => void;

const RelatedEmptyContext = createContext<ReportEmpty | null>(null);

export const RelatedGroup = ({
	children,
}: {
	children: ReactNode;
}): ReactElement => {
	const [entries, setEntries] = useState<
		ReadonlyArray<{ noun: string; empty: boolean }>
	>([]);
	const report = useCallback<ReportEmpty>((noun, empty) => {
		setEntries((current) => {
			const known = current.find((entry) => entry.noun === noun);
			if (known === undefined) return [...current, { noun, empty }];
			if (known.empty === empty) return current;
			return current.map((entry) =>
				entry.noun === noun ? { noun, empty } : entry,
			);
		});
	}, []);
	const empty = entries
		.filter((entry) => entry.empty)
		.map((entry) => entry.noun);
	return (
		<RelatedEmptyContext.Provider value={report}>
			{children}
			{empty.length === 0 ? null : (
				<Card className="domain-card">
					<p className="domain-related__empty">
						{`No ${facetValueText(empty)} yet.`}
					</p>
				</Card>
			)}
		</RelatedEmptyContext.Provider>
	);
};

export const RelatedTableView = <T extends object>({
	id,
	title,
	noun,
	columns,
	filters,
	searchHint,
	state,
	page,
	pending,
	fetching,
	error,
	empty,
	actions,
	stickyLastColumn = false,
	refreshing = false,
	onChange,
	onRetry,
	onRefresh,
}: RelatedTableViewProps<T>): ReactElement | null => {
	const rows = useMemo(
		() => (page === undefined ? [] : [...page.data]),
		[page],
	);
	const total = page?.total;
	const filtered = hasActiveFilters(state);
	const reportEmpty = useContext(RelatedEmptyContext);
	const collapsed =
		reportEmpty !== null &&
		actions === undefined &&
		!pending &&
		error === null &&
		total === 0 &&
		!filtered;
	useEffect(() => {
		reportEmpty?.(noun, collapsed);
	}, [reportEmpty, noun, collapsed]);

	const byId = useMemo(
		() => new Map(columns.map((column) => [column.id, column])),
		[columns],
	);

	const visibility = useMemo<ColumnVisibilityState>(() => {
		const visible = new Set(visibleColumnIds(columns, state.columns));
		return Object.fromEntries(
			columns.map((column) => [column.id, visible.has(column.id)]),
		);
	}, [columns, state.columns]);

	const sorting = useMemo<SortingState>(() => {
		if (state.sort === null) return [];
		const column = columns.find((entry) => entry.sortKey === state.sort?.key);
		return column === undefined
			? []
			: [{ id: column.id, desc: state.sort.order === "desc" }];
	}, [columns, state.sort]);

	const columnDefs = useMemo<ColumnDef<Features, T>[]>(
		() =>
			columns.map((column) => ({
				id: column.id,
				header: column.header,
				accessorFn: (_row: T, index: number) => index,
				enableSorting: column.sortKey !== undefined,
				sortDescFirst: DESC_FIRST_KINDS.has(column.kind),
				cell: ({ row }) => column.cell(row.original),
			})),
		[columns],
	);

	const table = useTable<Features, T>({
		features: relatedFeatures,
		data: rows,
		columns: columnDefs,
		getRowId: (_row, index) => String(state.offset + index),
		manualSorting: true,
		enableSortingRemoval: true,
		state: { sorting, columnVisibility: visibility },
		onSortingChange: (updater) => {
			const next = functionalUpdate(updater, sorting)[0];
			const column = next === undefined ? undefined : byId.get(next.id);
			onChange({
				sort:
					next === undefined || column?.sortKey === undefined
						? null
						: { key: column.sortKey, order: next.desc ? "desc" : "asc" },
			});
		},
	});

	const heading = (
		<div className="domain-related__head">
			<h2 className="domain-card__title">
				{title}
				{total === undefined ? null : (
					<Badge variant="secondary">{COUNT.format(total)}</Badge>
				)}
			</h2>
			{actions === undefined || actions === null ? null : (
				<div className="domain-related__actions">{actions}</div>
			)}
		</div>
	);

	if (error !== null && page === undefined) {
		const copy = explainDomainError(error);
		return (
			<Card id={id} className="domain-card related-table">
				{heading}
				<Alert variant="destructive" className="domain-error">
					<TriangleAlert aria-hidden="true" />
					<AlertTitle className="domain-error__head">
						<h3 className="domain-error__title">{copy.title}</h3>
					</AlertTitle>
					<AlertDescription>
						<p className="domain-error__body">{copy.body}</p>
						<div className="domain-error__actions">
							<Button variant="outline" size="sm" onClick={onRetry}>
								Try again
							</Button>
						</div>
					</AlertDescription>
				</Alert>
			</Card>
		);
	}

	if (collapsed) return null;

	if (!pending && total === 0 && !filtered) {
		return (
			<Card id={id} className="domain-card related-table">
				{heading}
				<p className="domain-related__empty">{empty}</p>
			</Card>
		);
	}

	const filterCopy = emptyFilterCopy(noun, activeFilters(state, filters));
	const stranded = !pending && rows.length === 0 && (total ?? 0) > 0;
	const sortable = columns.some((column) => column.sortKey !== undefined);
	let lastVisibleBelow56Id: string | undefined;
	let lastVisibleBelow40Id: string | undefined;
	for (const leaf of table.getVisibleLeafColumns()) {
		const priority = byId.get(leaf.id)?.priority;
		if (priority !== 3 && priority !== 4) {
			lastVisibleBelow56Id = leaf.id;
			if (priority !== 2) lastVisibleBelow40Id = leaf.id;
		}
	}

	return (
		<Card
			id={id}
			className="domain-card related-table"
			aria-busy={pending || fetching}
			data-pending={pending || undefined}
		>
			{heading}
			<div className="domain-list__tools related-table__tools">
				{searchHint === undefined ? null : (
					<RelatedSearch
						noun={noun}
						hint={searchHint}
						applied={state.q}
						onApply={(term) => onChange({ q: term })}
					/>
				)}
				{filters.map((filter) => (
					<FilterSelect
						key={filter.key}
						filter={filter}
						noun={noun}
						value={state.filters[filter.key]}
						onChange={(next) => {
							const { [filter.key]: _removed, ...rest } = state.filters;
							onChange({
								filters:
									next === undefined ? rest : { ...rest, [filter.key]: next },
							});
						}}
					/>
				))}
				<div className="related-table__tool-end">
					<ViewMenu
						columns={columns}
						value={state.columns}
						onChange={(next) => onChange({ columns: next })}
					/>
					{onRefresh === undefined ? null : (
						<Button
							variant="ghost"
							size="icon"
							aria-label={`Refresh ${noun}`}
							pending={refreshing}
							onClick={onRefresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
					)}
				</div>
			</div>
			{error === null ? null : (
				<p className="domain-related__empty" role="alert">
					{explainDomainError(error).title}.{" "}
					<Button variant="link" size="xs" onClick={onRetry}>
						Try again
					</Button>
				</p>
			)}
			<div className="related-table__rows" data-busy={fetching && !pending}>
				{pending ? (
					<div className="domain-skeleton-rows" aria-hidden="true">
						{Array.from(
							{ length: skeletonRowCount(state.limit) },
							(_, index) => (
								<Skeleton
									key={index}
									className="domain-line domain-line--row"
								/>
							),
						)}
					</div>
				) : (
					<Table
						className="domain-related-table"
						density="compact"
						stickyLastColumn={stickyLastColumn}
						aria-label={title}
					>
						<TableHeader>
							{table.getHeaderGroups().map((group) => (
								<TableRow key={group.id}>
									{group.headers.map((header) => {
										const column = byId.get(header.column.id);
										if (column === undefined) return null;
										const sorted = header.column.getIsSorted();
										const Icon =
											sorted === false ? ChevronsUpDown : SORT_ICONS[sorted];
										return (
											<TableHead
												key={header.id}
												className={headerClassName(column.kind)}
												data-priority={column.priority}
												data-last-below-56={
													header.column.id === lastVisibleBelow56Id
														? ""
														: undefined
												}
												data-last-below-40={
													header.column.id === lastVisibleBelow40Id
														? ""
														: undefined
												}
												aria-sort={
													!sortable || !header.column.getCanSort()
														? undefined
														: sorted === "asc"
															? "ascending"
															: sorted === "desc"
																? "descending"
																: "none"
												}
											>
												{column.hideHeader === true ? (
													<span className="studio-visually-hidden">
														{column.header}
													</span>
												) : header.column.getCanSort() ? (
													<Button
														variant="ghost"
														size="xs"
														className="related-table__sort"
														data-sorted={sorted === false ? undefined : sorted}
														aria-label={`Sort by ${column.header}`}
														onClick={header.column.getToggleSortingHandler()}
													>
														{column.header}
														<Icon aria-hidden="true" data-icon="inline-end" />
													</Button>
												) : (
													column.header
												)}
											</TableHead>
										);
									})}
								</TableRow>
							))}
						</TableHeader>
						<TableBody>
							{table.getRowModel().rows.map((row) => (
								<TableRow key={row.id}>
									{row.getVisibleCells().map((cell) => {
										const column = byId.get(cell.column.id);
										if (column === undefined) return null;
										return (
											<TableCell
												key={cell.id}
												className={cellClassName(column)}
												data-priority={column.priority}
												data-last-below-56={
													cell.column.id === lastVisibleBelow56Id
														? ""
														: undefined
												}
												data-last-below-40={
													cell.column.id === lastVisibleBelow40Id
														? ""
														: undefined
												}
												title={column.title?.(row.original)}
											>
												{flexRender(
													cell.column.columnDef.cell,
													cell.getContext(),
												)}
											</TableCell>
										);
									})}
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
				{pending || rows.length > 0 ? null : (
					<div className="related-table__empty">
						{stranded ? (
							<DomainEmpty
								title={`No ${noun} on this page`}
								body={`${COUNT.format(total ?? 0)} ${noun} in total.`}
								action={
									<Button
										variant="outline"
										size="sm"
										onClick={() => onChange({ offset: 0 })}
									>
										Go to first page
									</Button>
								}
							/>
						) : filterCopy === null ? (
							<p className="domain-related__empty">{empty}</p>
						) : (
							<DomainEmpty
								title={filterCopy.title}
								body={filterCopy.body}
								action={
									<Button
										variant="outline"
										size="sm"
										onClick={() => onChange({ q: "", filters: {} })}
									>
										{filterCopy.action}
									</Button>
								}
							/>
						)}
					</div>
				)}
			</div>
			{page === undefined ? null : (
				<RelatedPager
					noun={title}
					state={state}
					page={page}
					onChange={onChange}
				/>
			)}
		</Card>
	);
};

export type RelatedPagedTableProps<K extends RelatedKey> = {
	relation: K;
	parentId: string;
	columns: ReadonlyArray<RelatedColumn<RelatedRow<K>>>;
	title: string;
	noun: string;
	id?: string;
	prefix?: string;
	filterLabels?: RelatedFilterLabels;
	searchHint?: string;
	empty?: string;
	actions?: ReactNode;
	stickyLastColumn?: boolean;
};

type RelatedSearchParams = Parameters<typeof readRelatedState>[0];

export const RelatedPagedTable = <K extends RelatedKey>({
	relation,
	parentId,
	columns,
	title,
	noun,
	id,
	prefix = RELATED[relation].segment,
	filterLabels,
	searchHint = `Search ${noun}`,
	empty = `No ${noun} yet.`,
	actions,
	stickyLastColumn,
}: RelatedPagedTableProps<K>): ReactElement => {
	const client = useDomainClient();
	const search: RelatedSearchParams = useSearch({ strict: false });
	const navigate = useNavigate();

	const filters = useMemo(
		() => relationFilters(RELATED[relation].filters, filterLabels),
		[relation, filterLabels],
	);
	const config = useMemo<RelatedStateConfig>(
		() => ({ prefix, filters, sortKeys: RELATED[relation].sorts }),
		[prefix, filters, relation],
	);
	const state = useMemo(
		() => readRelatedState(search, config),
		[search, config],
	);
	const usableColumns = useMemo(
		() =>
			columns.map((column) => {
				if (
					column.sortKey === undefined ||
					config.sortKeys.includes(column.sortKey)
				) {
					return column;
				}
				const { sortKey: _unsupported, ...rest } = column;
				return rest;
			}),
		[columns, config],
	);
	const query = useMemo(() => relatedWireQuery(state), [state]);

	const list = useRelatedList(client, relation, parentId, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	return (
		<RelatedTableView
			id={id}
			title={title}
			noun={noun}
			columns={usableColumns}
			filters={filters}
			searchHint={searchHint}
			state={state}
			page={list.data}
			pending={list.isPending}
			fetching={list.isFetching}
			error={list.error}
			empty={empty}
			actions={actions}
			stickyLastColumn={stickyLastColumn}
			refreshing={refreshing}
			onChange={(patch) => {
				// STRUCTURAL: TanStack Router passes the current route's untyped search object to the search updater.
				const updateSearch = (previous: unknown) =>
					mergeSearch(
						previous instanceof Object && !Array.isArray(previous)
							? Object.fromEntries(Object.entries(previous))
							: {},
						relatedSearchPatch(config, patch),
					);
				// SAFETY: RelatedPagedTable updates only its prefixed search keys across arbitrary parent routes, while TanStack Router's untyped useNavigate expects a route-specific search updater.
				const searchUpdater = updateSearch as never;
				void navigate({
					search: searchUpdater,
					replace: true,
					resetScroll: false,
				});
			}}
			onRetry={() => void list.refetch()}
			onRefresh={refresh}
		/>
	);
};
