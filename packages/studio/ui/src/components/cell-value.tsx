/**
 * Dense, truthful rendering of one database cell. Every branch keeps the
 * distinction the raw value carries: `NULL` never looks like the string
 * "NULL", a numeric string keeps its digits, and a truncated value always
 * exposes the untruncated original through `title` or the popover.
 */
import { Button } from "@senly/ui/button";
import {
	Popover,
	PopoverClose,
	PopoverContent,
	PopoverTrigger,
} from "@senly/ui/popover";
import { Check, Copy, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useRef, useState } from "react";
import type { MouseEvent, ReactElement } from "react";

import type { CellValue } from "../../../src/lanes/database/contract";
import {
	bareType,
	formatTimestamp,
	isCellBytes,
	isNumericType,
	isStructuredCell,
	isTimestampType,
	middleEllipsis,
} from "./cell-text";
import { JsonCode } from "./json-code";

import "./cell-value.css";

/**
 * A clipped value keeps its full text in `title`; one that fits gets none, so
 * a short cell never pops a tooltip. Measured on hover rather than at render
 * because the clip depends on the column's width, which the user can drag.
 */
const titleWhenClipped = (event: MouseEvent<HTMLElement>): void => {
	const element = event.currentTarget;
	if (element.scrollWidth > element.clientWidth) {
		element.title = element.textContent ?? "";
	} else {
		element.removeAttribute("title");
	}
};

/** A json preview never needs more than one row's worth of characters. */
const PREVIEW_LIMIT = 200;

const StructuredCell = ({
	value,
	blockClass,
}: {
	value: CellValue[] | { [key: string]: CellValue };
	/** `" senly-cell--block"` in a detail view, empty in the grid. */
	blockClass: string;
}): ReactElement => {
	const [copied, setCopied] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const popupRef = useRef<HTMLDivElement>(null);
	const compact = JSON.stringify(value);
	const pretty = JSON.stringify(value, null, 2);
	const grid = blockClass === "";
	const preview =
		compact.length > PREVIEW_LIMIT
			? `${compact.slice(0, PREVIEW_LIMIT)}…`
			: compact;

	return (
		<Popover
			// The grid trigger is not a tab stop, so a Tab out of a non-modal
			// popup would land at the top of the page. Trapping keeps Tab inside
			// until Escape hands focus back to the grid; Base UI traps only while
			// a Close part is rendered, hence the grid-only Close button.
			modal={grid ? "trap-focus" : false}
			onOpenChange={(open) => {
				if (!open) setCopied(false);
			}}
		>
			{/* In the grid the cell is not a tab stop: the grid owns focus and
			    Space opens this from the active cell. A detail view has no grid,
			    so there the trigger stays reachable by Tab. */}
			<PopoverTrigger
				ref={triggerRef}
				className={`senly-cell senly-cell--json${blockClass}`}
				title={compact}
				tabIndex={grid ? -1 : undefined}
				data-cell-popover=""
			>
				{preview}
			</PopoverTrigger>
			<PopoverContent
				ref={popupRef}
				className="senly-cell-popover"
				align="start"
				// Back to the grid, not the trigger: the grid answers the arrow
				// keys only when it holds focus itself. A function here replaces
				// Base UI's own check, so it repeats it: focus the reader already
				// moved elsewhere (a click on the search box, a Tab out) stays put.
				finalFocus={() => {
					const focused = document.activeElement;
					const unmoved =
						focused === null ||
						focused === document.body ||
						focused === triggerRef.current ||
						popupRef.current?.contains(focused) === true;
					if (!unmoved) return false;
					return (
						triggerRef.current?.closest<HTMLElement>('[role="grid"]') ?? true
					);
				}}
			>
				<div className="senly-cell-popover__bar">
					<span className="senly-cell-popover__kind">
						{Array.isArray(value) ? `array · ${value.length}` : "object"}
					</span>
					<div className="senly-cell-popover__actions">
						<Button
							variant="ghost"
							size="xs"
							onClick={() => {
								void navigator.clipboard?.writeText(pretty).then(
									() => setCopied(true),
									() => setCopied(false),
								);
							}}
						>
							{/* Contextual swap: the outgoing icon pops out of layout
							    while the incoming one blurs and scales in, so the
							    button never jumps and the change reads as feedback. */}
							<AnimatePresence mode="popLayout" initial={false}>
								<motion.span
									key={copied ? "copied" : "copy"}
									className="senly-cell-popover__icon-slot"
									data-icon="inline-start"
									initial={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
									animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
									exit={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
									transition={{ type: "spring", duration: 0.3, bounce: 0 }}
								>
									{copied ? (
										<Check
											className="senly-cell-popover__icon"
											aria-hidden="true"
										/>
									) : (
										<Copy
											className="senly-cell-popover__icon"
											aria-hidden="true"
										/>
									)}
								</motion.span>
							</AnimatePresence>
							{copied ? "Copied" : "Copy"}
						</Button>
						{grid ? (
							<PopoverClose
								render={<Button variant="ghost" size="icon-xs" />}
								aria-label="Close"
								title="Close"
							>
								<X aria-hidden="true" />
							</PopoverClose>
						) : null}
					</div>
				</div>
				<pre className="senly-cell-popover__body">
					<JsonCode value={pretty} />
				</pre>
			</PopoverContent>
		</Popover>
	);
};

/**
 * How a scalar value is framed. `reference` marks a foreign-key value, which
 * reads as a small pill: it points at a row somewhere else, so it is a handle
 * rather than prose. Structured, binary and NULL cells keep their own
 * presentation — a pill around `NULL` would claim a target that is not there.
 */
export type CellValueVariant = "plain" | "reference";

/**
 * Where the value lives. `cell` clips to one line for the grid's 32px rhythm;
 * `block` is for a detail view (the row sheet), where the whole value is read,
 * so it wraps and every form reads from the leading edge.
 */
export type CellValueLayout = "cell" | "block";

/** Class list for one scalar cell, in the order the stylesheet expects. */
const cellClass = (
	modifiers: string,
	variant: CellValueVariant,
	layout: string,
): string =>
	variant === "reference"
		? `senly-cell${modifiers} senly-cell--reference${layout}`
		: `senly-cell${modifiers}${layout}`;

export const CellValueView = ({
	value,
	dataType,
	variant = "plain",
	layout = "cell",
}: {
	value: CellValue;
	/** `null` where the surface has no type for the column; see `DataGridColumn`. */
	dataType: string | null;
	variant?: CellValueVariant;
	layout?: CellValueLayout;
}): ReactElement => {
	const block = layout === "block" ? " senly-cell--block" : "";

	if (value === null) {
		return (
			<span
				className={`senly-cell senly-cell--null${block}`}
				title="NULL (no value)"
			>
				NULL
			</span>
		);
	}

	if (typeof value === "boolean") {
		return (
			<span
				className={cellClass(" senly-cell--mono", variant, block)}
				onMouseEnter={titleWhenClipped}
			>
				{value ? "true" : "false"}
			</span>
		);
	}

	if (typeof value === "number") {
		return (
			<span
				className={cellClass(
					" senly-cell--mono senly-cell--numeric",
					variant,
					block,
				)}
				onMouseEnter={titleWhenClipped}
			>
				{String(value)}
			</span>
		);
	}

	if (isCellBytes(value)) {
		return (
			<span
				className={`senly-cell senly-cell--mono senly-cell--bytes${block}`}
				title={`${value.length} bytes, base64: ${value.$bytes}`}
			>
				{`<${value.length} bytes>`}
			</span>
		);
	}

	if (isStructuredCell(value)) {
		return <StructuredCell value={value} blockClass={block} />;
	}

	if (dataType !== null && isTimestampType(dataType)) {
		const formatted = formatTimestamp(value);
		if (formatted !== null) {
			return (
				<span
					className={cellClass(" senly-cell--mono", variant, block)}
					title={value}
				>
					{formatted}
				</span>
			);
		}
	}

	// The grid shows a uuid's head and tail, where seeded ids differ; a detail
	// view reads the whole value, so it keeps the full text.
	if (layout === "cell" && dataType !== null && bareType(dataType) === "uuid") {
		return (
			<span className={cellClass("", variant, block)} title={value}>
				{middleEllipsis(value)}
			</span>
		);
	}

	// A numeric column arriving as text (`numeric`, `int8`) keeps every digit,
	// so it is rendered verbatim and aligned with the other numbers.
	const numeric = dataType !== null && isNumericType(dataType);
	return (
		<span
			className={cellClass(
				numeric ? " senly-cell--mono senly-cell--numeric" : "",
				variant,
				block,
			)}
			onMouseEnter={titleWhenClipped}
		>
			{value}
		</span>
	);
};
