/**
 * The write confirm sheet: what a `confirmation_required` rejection opens.
 *
 * Nothing about a write runs on the first ask — the lane answers with a
 * preview of exactly what it would run and a token bound to that document,
 * and this sheet is where the reader says yes. The statement list is the
 * lane's own parse: the kind and target tables it found and the statement
 * text verbatim, never an estimate, so the reader confirms what they wrote.
 *
 * Every close is a refusal. `Esc`, the backdrop and Cancel send nothing;
 * the destructive confirm button is the only sender, and the page re-runs
 * the document the token was issued for with the token riding it.
 */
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

/** The write the sheet is holding: the document the token was issued for, and the preview itself. */
export type ConfirmingWrite = {
	sql: string;
	preview: WritePreview;
};

/**
 * The preview a `confirmation_required` rejection carries, or `null` when
 * the error panel owns the rejection instead.
 *
 * This predicate is the seam between the two surfaces: the sheet is the
 * normal surface for the code, and the panel's copy is the fallback for a
 * reply with no preview to show — a connector from another build. A reader
 * who dismisses the sheet has answered the question, so the panel goes back
 * to what it showed before rather than filing a write they declined as an
 * error.
 */
export const sheetPreview = (error: Error | null): WritePreview | null => {
	if (!(error instanceof DatabaseLaneError)) return null;
	if (error.code !== "confirmation_required") return null;
	return error.preview ?? null;
};

/**
 * The preview's statement list, on its own so the sheet is a thin dialog
 * around it. The kind and targets are the classifier's parse; the sql is
 * the document's own text, verbatim, because that is what a confirmation
 * is a confirmation of.
 */
export const WritePreviewList = ({
	statements,
}: {
	statements: WritePreviewStatement[];
}): ReactElement => (
	<ul className="console-confirm__statements">
		{statements.map((statement) => (
			<li className="console-confirm__statement" key={statement.index}>
				<div className="console-confirm__statement-head">
					{/* No kind wears a warning colour the others do not: a
					    `delete` with a narrow `where` is safer than an
					    `update` without one, and the statement text below —
					    not the badge — is where the reader judges that. */}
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
	/** The element focus returns to on close; the opener is gone by then. */
	returnFocus: () => HTMLElement | null;
}): ReactElement => {
	const count = confirming?.preview.statements.length ?? 0;
	const scope = count === 1 ? "this write" : `these ${count} writes`;
	return (
		<Dialog
			open={confirming !== null}
			// Esc, the backdrop and the Cancel button all arrive here, and
			// none of them sends anything: a close is a refusal, and the
			// only sender is the confirm button's own handler.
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
					{/* Filled destructive at rest: this is the one button in
					    the console whose press cannot be undone, so it wears
					    the fill the shared variant saves for exactly that. */}
					<Button variant="destructive" size="sm" onClick={onConfirm}>
						Run {scope}
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
};
