import { Button } from "@senly/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { ChevronLeft, ChevronRight, ChevronsLeft } from "lucide-react";
import { useId } from "react";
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

export const pagerVisible = (pager: CursorPager, pending: boolean): boolean =>
	!pending && (pager.shown > 0 || pager.previous !== null);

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
	total,
	pending,
	onPage,
	onLimit,
}: DomainPagerProps): ReactElement | null => {
	const sizeLabel = useId();
	if (!pagerVisible(pager, pending)) return null;
	const range = showingLabel(pager, total);
	const page = pageLabel(pager.page, limit, total);
	return (
		<div className="domain-pager">
			{range === null ? null : (
				<span className="domain-pager__range">{range}</span>
			)}
			<div className="domain-pager__controls">
				<div className="domain-pager__size-field">
					<span id={sizeLabel} className="domain-pager__label">
						Rows per page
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
							aria-labelledby={sizeLabel}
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
			</div>
		</div>
	);
};
