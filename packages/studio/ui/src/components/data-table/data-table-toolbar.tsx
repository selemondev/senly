import { Button } from "@senly/ui/react/button";
import { X } from "lucide-react";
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
	<div className="data-table-toolbar">
		<div className="data-table-toolbar__start">
			{search}
			{filters}
			{filtered ? (
				<Button variant="ghost" onClick={onReset}>
					Reset
					<X aria-hidden="true" data-icon="inline-end" />
				</Button>
			) : null}
		</div>
		<div className="data-table-toolbar__end">{end}</div>
	</div>
);
