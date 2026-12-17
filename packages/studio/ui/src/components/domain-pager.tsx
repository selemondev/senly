import { Button } from "@senly/ui/react/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import { ChevronLeft, ChevronRight, ChevronsLeft } from "lucide-react";
import type { ReactElement } from "react";

import type { CursorPager, CursorSearch, PageSize } from "../lib/cursor-pager";
import {
	firstPage,
	isPageSize,
	PAGE_SIZES,
	showingLabel,
} from "../lib/cursor-pager";

import "./data-table/data-table.css";

export type DomainPagerProps = {
	pager: CursorPager;
	limit: number;
	total?: number | undefined;
	pending: boolean;
	onPage: (patch: CursorSearch) => void;
	onLimit: (limit: PageSize) => void;
};

const COUNT = new Intl.NumberFormat();

export type FacetSelection = {
	counts: Readonly<Record<string, number>> | undefined;
	selected: readonly string[] | undefined;
};

export const listTotal = (
	total: number | undefined,
	filterCount: number,
	facets: readonly FacetSelection[] = [],
): number | undefined => {
	if (filterCount === 0) return total;
	const active = facets.filter((facet) => facet.selected !== undefined);
	const [only] = active;
	if (filterCount !== 1 || active.length !== 1 || only?.counts === undefined) {
		return undefined;
	}
	const counts = only.counts;
	return (only.selected ?? []).reduce(
		(sum, value) => sum + (counts[value] ?? 0),
		0,
	);
};

export const pagerVisible = (pager: CursorPager, pending: boolean): boolean =>
	!pending && (pager.shown > 0 || pager.previous !== null);

const pagerTotal = (
	pager: CursorPager,
	total: number | undefined,
): number | undefined =>
	total ??
	(pager.next === null && pager.range !== null ? pager.range.to : undefined);

export const pageLabel = (
	page: number | undefined,
	limit: number,
	total: number | undefined,
): string | null => {
	if (page === undefined) return null;
	if (total === undefined) return `Page ${COUNT.format(page)}`;
	const pages = Math.max(page, Math.ceil(total / limit));
	return `Page ${COUNT.format(page)} of ${COUNT.format(pages)}`;
};

export const DomainPager = ({
	pager,
	limit,
	total: knownTotal,
	pending,
	onPage,
	onLimit,
}: DomainPagerProps): ReactElement | null => {
	if (!pagerVisible(pager, pending)) return null;
	const total = pagerTotal(pager, knownTotal);
	const range = showingLabel(pager, total);
	const canNavigate = pager.previous !== null || pager.next !== null;
	const page = canNavigate ? pageLabel(pager.page, limit, total) : null;
	return (
		<div
			className="domain-pager domain-pager--list"
			role="group"
			aria-label="Pagination"
		>
			{range === null ? null : (
				<span className="domain-pager__range" role="status">
					{range}
				</span>
			)}
			<div className="domain-pager__controls">
				<div className="domain-pager__size-field">
					<span aria-hidden="true" className="domain-pager__label">
						Rows<span className="domain-pager__unit"> per page</span>
					</span>
					<Select
						value={String(limit)}
						onValueChange={(next: string | null) => {
							const size = Number(next);
							if (isPageSize(size)) onLimit(size);
						}}
					>
						<SelectTrigger
							className="domain-pager__size"
							aria-label="Rows per page"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{PAGE_SIZES.map((size) => (
								<SelectItem key={size} value={String(size)}>
									{size}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				{page === null ? null : (
					<span className="domain-pager__page">{page}</span>
				)}
				{canNavigate ? (
					<div className="domain-pager__buttons">
						<Button
							variant="outline"
							size="icon"
							aria-label="First page"
							disabled={pager.previous === null}
							focusableWhenDisabled
							onClick={() => {
								if (pager.previous !== null) onPage(firstPage);
							}}
						>
							<ChevronsLeft aria-hidden="true" />
						</Button>
						<Button
							variant="outline"
							size="icon"
							aria-label="Previous page"
							disabled={pager.previous === null}
							focusableWhenDisabled
							onClick={() => {
								if (pager.previous !== null) onPage(pager.previous);
							}}
						>
							<ChevronLeft aria-hidden="true" />
						</Button>
						<Button
							variant="outline"
							size="icon"
							aria-label="Next page"
							disabled={pager.next === null}
							focusableWhenDisabled
							onClick={() => {
								if (pager.next !== null) onPage(pager.next);
							}}
						>
							<ChevronRight aria-hidden="true" />
						</Button>
					</div>
				) : null}
			</div>
		</div>
	);
};
