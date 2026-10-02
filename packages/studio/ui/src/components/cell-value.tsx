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

// Measured on hover because the clip depends on the column width, which the user can drag.
const titleWhenClipped = (event: MouseEvent<HTMLElement>): void => {
	const element = event.currentTarget;
	if (element.scrollWidth > element.clientWidth) {
		element.title = element.textContent ?? "";
	} else {
		element.removeAttribute("title");
	}
};

// One grid row never shows more json characters than this.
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
			// The grid trigger is not a tab stop, so Tab out of the popup would jump to the page top.
			// Base UI traps focus only while a Close part renders, hence the grid-only Close button.
			modal={grid ? "trap-focus" : false}
			onOpenChange={(open) => {
				if (!open) setCopied(false);
			}}
		>
			{/* The grid owns focus and opens this on Space; a detail view keeps the trigger tabbable. */}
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
				// Return focus to the grid, which handles arrow keys only while focused.
				// This replaces Base UI's own check, so focus the user moved elsewhere must stay put.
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
							{/* `popLayout` takes the outgoing icon out of layout so the button never jumps. */}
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

/** `reference` shows a foreign-key value as a pill; NULL, binary and structured cells never get one. */
export type CellValueVariant = "plain" | "reference";

/** `cell` clips to one line for the grid; `block` wraps for a detail view such as the row sheet. */
export type CellValueLayout = "cell" | "block";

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

	// Only the grid shortens uuids; a detail view reads the whole value.
	if (layout === "cell" && dataType !== null && bareType(dataType) === "uuid") {
		return (
			<span className={cellClass("", variant, block)} title={value}>
				{middleEllipsis(value)}
			</span>
		);
	}

	// Numeric types can arrive as text (`numeric`, `int8`), so they render verbatim to keep every digit.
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
