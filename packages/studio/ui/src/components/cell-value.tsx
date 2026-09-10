/**
 * Dense, truthful rendering of one database cell. Every branch keeps the
 * distinction the raw value carries: `NULL` never looks like the string
 * "NULL", a numeric string keeps its digits, and a truncated value always
 * exposes the untruncated original through `title` or the popover.
 */
import { Button } from "@senly/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@senly/ui/popover";
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import type { ReactElement } from "react";

import type { CellValue } from "../../../src/lanes/database/contract";
import {
	formatTimestamp,
	isCellBytes,
	isNumericType,
	isStructuredCell,
	isTimestampType,
} from "./cell-text";

import "./cell-value.css";

/** Longer text keeps its full value in `title`, since the cell clips it. */
const TITLE_THRESHOLD = 40;
/** A json preview never needs more than one row's worth of characters. */
const PREVIEW_LIMIT = 200;

const StructuredCell = ({
	value,
}: {
	value: CellValue[] | { [key: string]: CellValue };
}): ReactElement => {
	const [copied, setCopied] = useState(false);
	const compact = JSON.stringify(value);
	const pretty = JSON.stringify(value, null, 2);
	const preview =
		compact.length > PREVIEW_LIMIT
			? `${compact.slice(0, PREVIEW_LIMIT)}…`
			: compact;

	return (
		<Popover
			onOpenChange={(open) => {
				if (!open) setCopied(false);
			}}
		>
			<PopoverTrigger className="senly-cell senly-cell--json" title={compact}>
				{preview}
			</PopoverTrigger>
			<PopoverContent className="senly-cell-popover" align="start">
				<div className="senly-cell-popover__bar">
					<span className="senly-cell-popover__kind">
						{Array.isArray(value) ? `array · ${value.length}` : "object"}
					</span>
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
						{copied ? (
							<Check className="senly-cell-popover__icon" aria-hidden="true" />
						) : (
							<Copy className="senly-cell-popover__icon" aria-hidden="true" />
						)}
						{copied ? "Copied" : "Copy"}
					</Button>
				</div>
				<pre className="senly-cell-popover__body">{pretty}</pre>
			</PopoverContent>
		</Popover>
	);
};

export const CellValueView = ({
	value,
	dataType,
}: {
	value: CellValue;
	dataType: string;
}): ReactElement => {
	if (value === null) {
		return (
			<span className="senly-cell senly-cell--null" title="NULL (no value)">
				NULL
			</span>
		);
	}

	if (typeof value === "boolean") {
		return (
			<span className="senly-cell senly-cell--mono">
				{value ? "true" : "false"}
			</span>
		);
	}

	if (typeof value === "number") {
		return (
			<span className="senly-cell senly-cell--mono senly-cell--numeric">
				{String(value)}
			</span>
		);
	}

	if (isCellBytes(value)) {
		return (
			<span
				className="senly-cell senly-cell--mono senly-cell--bytes"
				title={`${value.length} bytes, base64: ${value.$bytes}`}
			>
				{`<${value.length} bytes>`}
			</span>
		);
	}

	if (isStructuredCell(value)) return <StructuredCell value={value} />;

	if (isTimestampType(dataType)) {
		const formatted = formatTimestamp(value);
		if (formatted !== null) {
			return (
				<span className="senly-cell senly-cell--mono" title={value}>
					{formatted}
				</span>
			);
		}
	}

	// A numeric column arriving as text (`numeric`, `int8`) keeps every digit,
	// so it is rendered verbatim and aligned with the other numbers.
	const numeric = isNumericType(dataType);
	return (
		<span
			className={
				numeric
					? "senly-cell senly-cell--mono senly-cell--numeric"
					: "senly-cell"
			}
			title={value.length > TITLE_THRESHOLD ? value : undefined}
		>
			{value}
		</span>
	);
};
