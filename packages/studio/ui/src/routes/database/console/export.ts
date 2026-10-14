import type { CellValue } from "../../../../../src/lanes/database/contract";
import { isCellBytes, isStructuredCell } from "../../../components/cell-text";
import { uniqueColumnNames } from "./columns";

export type ExportFormat = "csv" | "tsv" | "json";

export type ExportSource = {
	columns: string[];
	rows: CellValue[][];
};

const CSV_QUOTED = /[",\r\n]/;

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

const flatText = (value: CellValue): string | null => {
	if (value === null) return null;
	if (isCellBytes(value)) return bytesToHexLiteral(value.$bytes);
	if (isStructuredCell(value)) return JSON.stringify(value);
	return String(value);
};

export const csvField = (value: CellValue): string => {
	const text = flatText(value);
	if (text === null) return "";
	if (text === "" || CSV_QUOTED.test(text)) {
		return `"${text.replace(/"/g, '""')}"`;
	}
	return text;
};

export const tsvField = (value: CellValue): string => {
	const text = flatText(value);
	if (text === null) return "\\N";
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

export const exportFilename = (format: ExportFormat, at: Date): string =>
	`senly-query-${at.toISOString().slice(0, 19).replace(/[:.]/g, "-")}.${format}`;
