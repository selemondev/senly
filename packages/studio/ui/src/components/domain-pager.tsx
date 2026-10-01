import { Button } from "@senly/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ReactElement } from "react";

import type { CursorPager, CursorSearch, PageSize } from "../lib/cursor-pager";
import { isPageSize, PAGE_SIZES, showingLabel } from "../lib/cursor-pager";

export type DomainPagerProps = {
	pager: CursorPager;
	limit: number;
	/** Plural noun for the size control's name: "Customers per page". */
	noun: string;
	total?: number | undefined;
	pending: boolean;
	onPage: (patch: CursorSearch) => void;
	onLimit: (limit: PageSize) => void;
};

/**
 * Whether the list shows its pager. It is absent while the first page loads
 * and on an empty first page, where a blank range beside live controls tells
 * the reader nothing. An empty page reached by a stale cursor keeps it, since
 * its Previous is the way back to the first page.
 */
export const pagerVisible = (pager: CursorPager, pending: boolean): boolean =>
	!pending && (pager.shown > 0 || pager.previous !== null);

export const DomainPager = ({
	pager,
	limit,
	noun,
	total,
	pending,
	onPage,
	onLimit,
}: DomainPagerProps): ReactElement | null => {
	if (!pagerVisible(pager, pending)) return null;
	const range = showingLabel(pager, total);
	return (
		<div className="domain-pager">
			{range === null ? null : (
				<span className="domain-pager__range">{range}</span>
			)}
			<div className="domain-pager__controls">
				<Select
					value={String(limit)}
					onValueChange={(next: unknown) => {
						const size = Number(next);
						if (isPageSize(size)) onLimit(size);
					}}
				>
					<SelectTrigger
						className="domain-pager__size"
						aria-label={`${noun} per page`}
					>
						<SelectValue>
							{(selected: unknown) => `${String(selected)} per page`}
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						{PAGE_SIZES.map((size) => (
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
					disabled={pager.previous === null}
					focusableWhenDisabled
					onClick={() => {
						if (pager.previous !== null) onPage(pager.previous);
					}}
				>
					<ChevronLeft size={14} aria-hidden="true" />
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
					<ChevronRight size={14} aria-hidden="true" />
				</Button>
			</div>
		</div>
	);
};
