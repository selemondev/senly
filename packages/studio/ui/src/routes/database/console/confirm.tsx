import { Button } from "@senly/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@senly/ui/dialog";
import type { ReactElement } from "react";

import type {
	WritePreview,
	WritePreviewStatement,
} from "../../../../../src/lanes/database/contract";
import { DatabaseLaneError } from "../../../lib/database-client";

import "./confirm.css";

/** The document the confirm token was issued for, and its preview. */
export type ConfirmingWrite = {
	sql: string;
	preview: WritePreview;
};

/** The preview to confirm, or null when there is none and the error panel shows the rejection. */
export const sheetPreview = (error: Error | null): WritePreview | null => {
	if (!(error instanceof DatabaseLaneError)) return null;
	if (error.code !== "confirmation_required") return null;
	return error.preview ?? null;
};

export const WritePreviewList = ({
	statements,
}: {
	statements: WritePreviewStatement[];
}): ReactElement => (
	<ul className="console-confirm__statements">
		{statements.map((statement) => (
			<li className="console-confirm__statement" key={statement.index}>
				<div className="console-confirm__statement-head">
					{/* Every kind shares one colour: the statement text, not the badge, shows the risk. */}
					<span className="console-confirm__kind" data-kind={statement.kind}>
						{statement.kind}
					</span>
					<span className="console-confirm__tables">
						{statement.tables.join(", ")}
					</span>
				</div>
				<pre className="console-confirm__sql" translate="no">
					<code>{statement.sql}</code>
				</pre>
			</li>
		))}
	</ul>
);

export const WriteConfirmSheet = ({
	confirming,
	onConfirm,
	onDismiss,
	returnFocus,
}: {
	confirming: ConfirmingWrite | null;
	onConfirm: () => void;
	onDismiss: () => void;
	/** Where focus returns on close, since the opener is gone by then. */
	returnFocus: () => HTMLElement | null;
}): ReactElement => {
	const count = confirming?.preview.statements.length ?? 0;
	const scope = count === 1 ? "this write" : `these ${count} writes`;
	return (
		<Dialog
			open={confirming !== null}
			// Every close is a refusal; only the confirm button sends.
			onOpenChange={(open) => {
				if (!open) onDismiss();
			}}
		>
			<DialogContent
				className="console-confirm"
				showClose={false}
				finalFocus={returnFocus}
			>
				<DialogTitle>Confirm {scope}</DialogTitle>
				<DialogDescription>
					Each statement below runs exactly as written, one at a time, with no
					transaction around it and no undo. This confirmation lasts five
					minutes.
				</DialogDescription>
				{confirming === null ? null : (
					<WritePreviewList statements={confirming.preview.statements} />
				)}
				<div className="console-confirm__actions">
					<Button variant="outline" size="sm" onClick={onDismiss}>
						Cancel
					</Button>
					{/* The one press in the console that can't be undone, so it gets the destructive fill. */}
					<Button variant="destructive" size="sm" onClick={onConfirm}>
						Run {scope}
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
};
