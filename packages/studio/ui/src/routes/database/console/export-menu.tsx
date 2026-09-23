/**
 * ⌘E, and the only part of exporting that needs a document.
 *
 * The anchor-click download is lifted from data-peek's `downloadFile` —
 * `apps/desktop/src/renderer/src/lib/export.ts`, MIT,
 * Copyright (c) 2024 Rohith Gilla.
 */
import { Button } from "@senly/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@senly/ui/dropdown-menu";
import { useHotkey } from "@tanstack/react-hotkeys";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { Copy, Download, FileCode2 } from "lucide-react";
import { useState } from "react";
import type { ReactElement } from "react";

import type { StatementResult } from "../../../../../src/lanes/database/contract";
import { exportFilename, exportMimeType, serializeExport } from "./export";
import type { ExportFormat, ExportSource } from "./export";
import { exportScopeLabel, resultUnit } from "./results-view";

import "./export-menu.css";

const EXPORT_HOTKEY: RawHotkey = { key: "E", mod: true };

const FORMATS: { format: ExportFormat; label: string; note: string }[] = [
	{
		format: "csv",
		label: "CSV",
		note: "RFC 4180. NULL is an empty field; an empty string is quoted.",
	},
	{
		format: "tsv",
		label: "TSV",
		note: "Postgres text format. NULL is \\N; tabs and newlines are escaped.",
	},
	{
		format: "json",
		label: "JSON",
		note: "The lossless one: null stays null, an empty string stays empty, and bytea keeps its envelope.",
	},
];

const download = (text: string, filename: string, mimeType: string): void => {
	const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	document.body.append(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
};

export const ConsoleExportMenu = ({
	source,
	statement,
	disabled,
}: {
	source: ExportSource;
	/**
	 * The statement `source` was taken from. The menu's copy has to agree
	 * with the bar's about what came back and what stopped it, so it reads
	 * the answer rather than a boolean about it.
	 */
	statement: StatementResult;
	disabled: boolean;
}): ReactElement => {
	const [open, setOpen] = useState(false);

	useHotkey(EXPORT_HOTKEY, () => setOpen(true), { enabled: !disabled });

	const save = (format: ExportFormat): void => {
		download(
			serializeExport(source, format),
			exportFilename(format, new Date()),
			exportMimeType(format),
		);
	};

	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			<DropdownMenuTrigger
				render={
					<Button variant="ghost" size="xs" className="db-export__trigger" />
				}
				disabled={disabled}
				title={`Export these ${resultUnit(statement)} (⌘E)`}
			>
				<Download size={12} aria-hidden="true" data-icon="inline-start" />
				Export
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="db-export__menu">
				{/* The file is capped exactly as the grid is, and the label says
				    so in the units and the cause the bar above it used: a
				    500-row export of a larger result is not the result, and
				    neither is what a spent byte budget let through. */}
				<DropdownMenuLabel>
					{exportScopeLabel(statement, source.rows.length)}
				</DropdownMenuLabel>
				{FORMATS.map((item) => (
					<DropdownMenuItem
						key={`download-${item.format}`}
						title={item.note}
						onClick={() => save(item.format)}
					>
						<Download size={14} aria-hidden="true" />
						Download {item.label}
					</DropdownMenuItem>
				))}
				<DropdownMenuSeparator />
				{FORMATS.map((item) => (
					<DropdownMenuItem
						key={`copy-${item.format}`}
						title={item.note}
						onClick={() => {
							void navigator.clipboard?.writeText(
								serializeExport(source, item.format),
							);
						}}
					>
						<Copy size={14} aria-hidden="true" />
						Copy {item.label}
					</DropdownMenuItem>
				))}
				<DropdownMenuSeparator />
				{/* Shown disabled rather than hidden: a missing format reads as
				    an oversight, and this one is a decision. */}
				<DropdownMenuItem
					disabled
					className="db-export__reason"
					title="A console result has no single source table — a join has two, an expression none — and the wire contract carries no per-column table identity, so an INSERT would have to invent a table name. Export from a table page, which has one."
				>
					<FileCode2 size={14} aria-hidden="true" />
					INSERT statements — needs a target table
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
};
