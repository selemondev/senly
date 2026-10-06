import { palette, supportsColor } from "./color";
import { renderFileDiff } from "./diff";
import { type CliError, renderError } from "./errors";

export interface Output {
	json: boolean;
	step(title: string): void;
	info(text: string): void;
	warn(text: string): void;
	success(text: string): void;
	table(rows: string[][]): void;
	diff(path: string, before: string | null, after: string): void;
	/** json: prints `{"ok":true,"data":...}`; human: prints `data` only when it is a string. */
	result(data: unknown): void;
	/** Renders the error, then exits with `error.exit`. */
	fail(error: CliError): never;
}

const renderTable = (rows: string[][]): string => {
	const widths: number[] = [];
	for (const row of rows) {
		row.forEach((cell, index) => {
			widths[index] = Math.max(widths[index] ?? 0, cell.length);
		});
	}
	return rows
		.map(
			(row) =>
				`  ${row.map((cell, index) => (index === row.length - 1 ? cell : cell.padEnd(widths[index] ?? 0))).join("  ")}\n`,
		)
		.join("");
};

/**
 * In json mode stdout carries exactly one JSON document (the result or the error), so progress lines are dropped and
 * warnings go to stderr.
 */
export const createOutput = (opts: {
	json: boolean;
	color?: boolean;
}): Output => {
	const { json } = opts;
	const color = !json && (opts.color ?? supportsColor(process.stdout));
	const errorColor = !json && (opts.color ?? supportsColor(process.stderr));
	const c = palette(color);
	const e = palette(errorColor);
	const human = (text: string): void => {
		if (!json) process.stdout.write(text);
	};

	return {
		json,
		step: (title) => human(`\n${c.bold(`◆ ${title}`)}\n`),
		info: (text) => human(`  ${text}\n`),
		warn: (text) => process.stderr.write(`${e.yellow(`▲ ${text}`)}\n`),
		success: (text) => human(`${c.green(`✓ ${text}`)}\n`),
		table: (rows) => human(renderTable(rows)),
		diff: (path, before, after) =>
			human(`${renderFileDiff(before, after, path, { color })}\n`),
		result: (data) => {
			if (json) process.stdout.write(`${JSON.stringify({ ok: true, data })}\n`);
			else if (typeof data === "string") process.stdout.write(`${data}\n`);
		},
		fail: (error) => {
			(json ? process.stdout : process.stderr).write(
				renderError(error, { json, color: errorColor }),
			);
			return process.exit(error.exit);
		},
	};
};
