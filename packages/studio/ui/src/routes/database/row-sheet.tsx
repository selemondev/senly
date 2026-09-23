import { Badge } from "@senly/ui/badge";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@senly/ui/sheet";
import type { ReactElement } from "react";

import type { CellValue } from "../../../../src/lanes/database/contract";
import { CellValueView } from "../../components/cell-value";

export type RowField = {
	name: string;
	dataType: string;
	isPrimaryKey: boolean;
	value: CellValue;
};

/**
 * The grid truncates; this is where a row is actually readable. It renders
 * the same `CellValueView` the cells use, so a JSON column looks the same in
 * both places — only unclipped.
 */
export const RowSheet = ({
	open,
	onOpenChange,
	table,
	rowIndex,
	fields,
}: {
	open: boolean;
	onOpenChange: (next: boolean) => void;
	table: string;
	/** Absolute index in the table's current ordering, for orientation. */
	rowIndex: number;
	fields: RowField[];
}): ReactElement => (
	<Sheet open={open} onOpenChange={onOpenChange}>
		<SheetContent side="right" className="db-row-sheet">
			<SheetHeader>
				<SheetTitle>
					{table}
					<span className="db-row-sheet__index">row {rowIndex + 1}</span>
				</SheetTitle>
			</SheetHeader>
			<dl className="db-row-sheet__fields">
				{fields.map((field) => (
					<div key={field.name} className="db-row-sheet__field">
						<dt className="db-row-sheet__label">
							<span translate="no">{field.name}</span>
							{field.isPrimaryKey ? (
								<Badge variant="secondary">pk</Badge>
							) : null}
							<span className="db-row-sheet__type">{field.dataType}</span>
						</dt>
						<dd className="db-row-sheet__value">
							<CellValueView
								value={field.value}
								dataType={field.dataType}
								layout="block"
							/>
						</dd>
					</div>
				))}
			</dl>
		</SheetContent>
	</Sheet>
);
