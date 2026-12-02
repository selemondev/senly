import { Badge } from "@senly/ui/react/badge";
import {
	Sheet,
	SheetContent,
	SheetHeader,
	SheetTitle,
} from "@senly/ui/react/sheet";
import type { ReactElement } from "react";

import type { CellValue } from "../../../../src/lanes/database/contract";
import { CellValueView } from "../../components/cell-value";

export type RowField = {
	name: string;
	dataType: string | null;
	isPrimaryKey: boolean;
	value: CellValue;
};

export const RowSheet = ({
	open,
	onOpenChange,
	title,
	rowIndex,
	fields,
}: {
	open: boolean;
	onOpenChange: (next: boolean) => void;
	title: string;
	rowIndex: number;
	fields: RowField[];
}): ReactElement => (
	<Sheet open={open} onOpenChange={onOpenChange}>
		<SheetContent side="right" className="db-row-sheet">
			<SheetHeader>
				<SheetTitle>
					{title}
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
							{field.dataType === null ? null : (
								<span className="db-row-sheet__type">{field.dataType}</span>
							)}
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
