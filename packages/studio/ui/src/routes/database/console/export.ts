/**
 * Query results as a file. Three formats, no wizard: the reader picks one and
 * gets bytes.
 *
 * CSV quoting, the json row assembly and the timestamped filename follow
 * data-peek's exporter — `apps/desktop/src/renderer/src/lib/export.ts` and
 * `packages/shared/src/sql-escape.ts`, MIT,
 * Copyright (c) 2024 Rohith Gilla — adapted for Senly's `CellValue` wire
 * encoding, which data-peek does not have: it exports driver values, this
 * exports the contract's json envelope.
 *
 * The conventions, because two of the three formats cannot state them and a
 * reader has to know:
 *
 *  - CSV is RFC 4180 and postgres `COPY … WITH (FORMAT csv)`: NULL is an
 *    empty unquoted field, the empty string is `""`. So `a,,b` carries a NULL
 *    and `a,"",b` carries an empty string, and a `COPY` round-trip restores
 *    both. Rows end CRLF; a newline inside a value stays literal inside its
 *    quotes.
 *  - TSV is postgres `COPY … WITH (FORMAT text)`: NULL is `\N`, and `\\`,
 *    `\t`, `\n`, `\r` are escaped rather than quoted, so a field never holds
 *    a raw delimiter and there is no quoting rule to get wrong.
 *  - JSON is the lossless one — null stays null, `""` stays `""`, and a
 *    bytea cell keeps its `{ $bytes, length }` envelope. When the difference
 *    between NULL and empty matters, export JSON.
 *
 * Two more, both deliberate: `bytea` in the flat formats is written as
 * postgres' hex literal (`\x48656c6c6f`) rather than base64, because that is
 * the form psql prints and the form that pastes back into a query; and a
 * timestamp is written exactly as the database sent it, never reformatted the
 * way `CellValueView` reformats it for display, because the console does not
 * know the column's type.
 *
 * INSERT statements are not offered. See `export-menu.tsx` for the reason the
 * reader is shown.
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

/** Quoting triggers, RFC 4180: the delimiter, the quote and both newlines. */
const CSV_QUOTED = /[",\r\n]/;

/**
 * base64 to postgres' hex literal. `Buffer` is banned in shipped package
 * source (oxlint.config.ts:91-109), and `atob` is in every browser and in
 * node since 16, so the decode is by hand. A payload `atob` refuses comes
 * back as the base64 it arrived as: one unreadable cell must not cost the
 * reader every other row.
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

/**
 * One cell as flat text, before a format's own escaping. `null` is absence
 * rather than emptiness, so it is the one value this cannot answer with a
 * string — each format spells it its own way.
 */
const flatText = (value: CellValue): string | null => {
	if (value === null) return null;
	if (isCellBytes(value)) return bytesToHexLiteral(value.$bytes);
	if (isStructuredCell(value)) return JSON.stringify(value);
	return String(value);
};

export const csvField = (value: CellValue): string => {
	const text = flatText(value);
	if (text === null) return "";
	// The empty string is quoted precisely so it cannot be read as a NULL.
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
		// Null-prototype, because a column may be named `__proto__`: on a
		// plain object that key hits the inherited setter and the value is
		// dropped without an error, from the format billed as lossless.
		// `JSON.stringify` reads own properties, so the output is unchanged.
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
