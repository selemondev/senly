import { Button } from "@senly/ui/react/button";
import { FunnelX } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import "./data-table.css";

export type DataTableToolbarProps = {
	search?: ReactNode;
	filters: ReactNode;
	filtered: boolean;
	onReset: () => void;
	end: ReactNode;
};

export const DataTableToolbar = ({
	search,
	filters,
	filtered,
	onReset,
	end,
}: DataTableToolbarProps): ReactElement => (
	<div className="data-table-toolbar" role="group" aria-label="Table controls">
		<div className="data-table-toolbar__start">
			{search}
			{filters}
		</div>
		<div className="data-table-toolbar__end">
			{filtered ? (
				<Button
					variant="outline"
					aria-label="Reset filters"
					title="Reset filters"
					onClick={(event) => {
						// Clearing filters removes this button. Keep keyboard focus in the toolbar.
						if (event.detail === 0) {
							event.currentTarget
								.closest(".data-table-toolbar")
								?.querySelector<HTMLElement>(
									".data-table-toolbar__start :is(input, button):enabled",
								)
								?.focus();
						}
						onReset();
					}}
				>
					<FunnelX aria-hidden="true" data-icon="inline-start" />
					<span className="data-table-toolbar__reset-label">Reset filters</span>
				</Button>
			) : null}
			{end}
		</div>
	</div>
);
