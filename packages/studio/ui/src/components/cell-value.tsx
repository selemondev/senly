import { Button } from "@senly/ui/react/button";
import { CopyButton } from "@senly/ui/react/copy-button";
import {
	Popover,
	PopoverClose,
	PopoverContent,
	PopoverTrigger,
} from "@senly/ui/react/popover";
import { X } from "lucide-react";
import { useRef } from "react";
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

const titleWhenClipped = (event: MouseEvent<HTMLElement>): void => {
	const element = event.currentTarget;
	if (element.scrollWidth > element.clientWidth) {
		element.title = element.textContent ?? "";
	} else {
		element.removeAttribute("title");
	}
};

const PREVIEW_LIMIT = 200;

const StructuredCell = ({
	value,
	blockClass,
}: {
	value: CellValue[] | { [key: string]: CellValue };
	blockClass: string;
}): ReactElement => {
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
		<Popover modal={grid ? "trap-focus" : false}>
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
						<CopyButton
							value={pretty}
							subject="JSON value"
							aria-label="Copy JSON value"
						>
							Copy
						</CopyButton>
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

export type CellValueVariant = "plain" | "reference";

export type CellValueLayout = "cell" | "block";

const cellClass = (
	modifiers: string,
	variant: CellValueVariant,
	layout: string,
): string =>
	variant === "reference"
		? `senly-cell${modifiers} senly-cell--reference${layout}`
		: `senly-cell${modifiers}${layout}`;

const isNumberCell = (value: CellValue): value is number =>
	Object.prototype.toString.call(value) === "[object Number]";

export const CellValueView = ({
	value,
	dataType,
	variant = "plain",
	layout = "cell",
}: {
	value: CellValue;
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

	if (value === true || value === false) {
		return (
			<span
				className={cellClass(" senly-cell--mono", variant, block)}
				onMouseEnter={titleWhenClipped}
			>
				{value ? "true" : "false"}
			</span>
		);
	}

	if (isNumberCell(value)) {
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

	if (layout === "cell" && dataType !== null && bareType(dataType) === "uuid") {
		return (
			<span className={cellClass("", variant, block)} title={value}>
				{middleEllipsis(value)}
			</span>
		);
	}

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
