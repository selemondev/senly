/**
 * CSV quoting, the json row assembly and the timestamped filename follow
 * data-peek's exporter — `apps/desktop/src/renderer/src/lib/export.ts` and
 * `packages/shared/src/sql-escape.ts`, MIT,
 * Copyright (c) 2024 Rohith Gilla — adapted for Senly's `CellValue` wire
 * encoding, which data-peek does not have: it exports driver values, this
 * exports the contract's json envelope.
 */
import type { CellValue } from "../../../../../src/lanes/database/contract";
import { isCellBytes, isStructuredCell } from "../../../components/cell-text";
import { uniqueColumnNames } from "./columns";

export type ExportFormat = "csv" | "tsv" | "json";

export type ExportSource = {
	/** Column names as the statement returned them; duplicates get numbered. */
	columns: string[];
	/** Rows in the order the reader is looking at, a client sort included. */
	rows: CellValue[][];
};

const CSV_QUOTED = /[",\r\n]/;

/**
 * base64 to Postgres' hex literal, the form psql prints and that pastes back into a query.
 * Decoded with `atob` because `Buffer` is banned in shipped source; a payload it refuses comes back unchanged.
 */
export const bytesToHexLiteral = (base64: string): string => {
	let binary = "";
	try {
		binary = atob(base64);
	} catch {
		return base64;
	}
	let hex = "\\x";
	for (let index = 0; index < binary.length; index += 1) {
		hex += (binary.charCodeAt(index) & 0xff).toString(16).padStart(2, "0");
	}
	return hex;
};

/** Null for a NULL cell, because each format spells NULL its own way. */
const flatText = (value: CellValue): string | null => {
	if (value === null) return null;
	if (isCellBytes(value)) return bytesToHexLiteral(value.$bytes);
	if (isStructuredCell(value)) return JSON.stringify(value);
	return String(value);
};

export const csvField = (value: CellValue): string => {
	const text = flatText(value);
	if (text === null) return "";
	// Quoted so an empty string isn't read back as NULL.
	if (text === "" || CSV_QUOTED.test(text)) {
		return `"${text.replace(/"/g, '""')}"`;
	}
	return text;
};

export const tsvField = (value: CellValue): string => {
	const text = flatText(value);
	if (text === null) return "\\N";
	// Backslash first, or the escapes introduced below would be escaped again.
	return text
		.replace(/\\/g, "\\\\")
		.replace(/\t/g, "\\t")
		.replace(/\n/g, "\\n")
		.replace(/\r/g, "\\r");
};

export const toCsv = (source: ExportSource): string => {
	const header = uniqueColumnNames(source.columns);
	const lines = [header.map((name) => csvField(name)).join(",")];
	for (const row of source.rows) {
		lines.push(
			header.map((_name, index) => csvField(row[index] ?? null)).join(","),
		);
	}
	return `${lines.join("\r\n")}\r\n`;
};

export const toTsv = (source: ExportSource): string => {
	const header = uniqueColumnNames(source.columns);
	const lines = [header.map((name) => tsvField(name)).join("\t")];
	for (const row of source.rows) {
		lines.push(
			header.map((_name, index) => tsvField(row[index] ?? null)).join("\t"),
		);
	}
	return `${lines.join("\n")}\n`;
};

export const toJson = (source: ExportSource): string => {
	const header = uniqueColumnNames(source.columns);
	const records = source.rows.map((row) => {
		// Null-prototype so a column named `__proto__` isn't silently dropped.
		const record: Record<string, CellValue> = Object.create(null);
		header.forEach((name, index) => {
			record[name] = row[index] ?? null;
		});
		return record;
	});
	return `${JSON.stringify(records, null, 2)}\n`;
};

export const serializeExport = (
	source: ExportSource,
	format: ExportFormat,
): string => {
	if (format === "csv") return toCsv(source);
	if (format === "tsv") return toTsv(source);
	return toJson(source);
};

export const exportMimeType = (format: ExportFormat): string => {
	if (format === "csv") return "text/csv;charset=utf-8";
	if (format === "tsv") return "text/tab-separated-values;charset=utf-8";
	return "application/json;charset=utf-8";
};

/** `senly-query-2026-09-13T09-14-22.csv`: sortable, and unique per second. */
export const exportFilename = (format: ExportFormat, at: Date): string =>
	`senly-query-${at.toISOString().slice(0, 19).replace(/[:.]/g, "-")}.${format}`;
