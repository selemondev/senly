import type { NextStep, Row } from "../errors";
import type { Mode } from "../mode";
import { visibleLength, wrapText } from "../wrap";

export const renderTable = (
	header: string[],
	rows: string[][],
	mode: Mode,
): string => {
	const lines = [header, ...rows];
	if (!mode.stdout.tty) return lines.map((row) => row.join("\t")).join("\n");
	const widths = header.map((_, i) =>
		Math.max(...lines.map((row) => visibleLength(row[i] ?? ""))),
	);
	if (
		rows.length &&
		widths.reduce((a, b) => a + b + 2, -2) > mode.stdout.columns
	) {
		return rows
			.map((row) =>
				header
					.flatMap((key, i) =>
						wrapText(`${key}  ${row[i] ?? ""}`, mode.stdout.columns, 2),
					)
					.join("\n"),
			)
			.join("\n\n");
	}
	return lines
		.map((row) =>
			row
				.map((cell, i) =>
					i === row.length - 1
						? cell
						: cell +
							" ".repeat(Math.max(0, (widths[i] ?? 0) - visibleLength(cell))),
				)
				.join("  "),
		)
		.join("\n");
};

export const renderRows = (
	rows: Row[],
	pad: number,
	width: number,
	prefix: string,
): string[] => {
	const room = width - visibleLength(prefix) - pad;
	return rows.flatMap(([label, value]) => {
		if (room < 18) {
			const lines = wrapText(value, width - 2).map((line) => "  " + line);
			return label ? [prefix + label, ...lines] : lines;
		}
		const [first = "", ...rest] = wrapText(value, room);
		return [
			`${prefix}${label.padEnd(pad)}${first}`.trimEnd(),
			...rest.map((line) => " ".repeat(pad + visibleLength(prefix)) + line),
		];
	});
};

export const renderSteps = (steps: readonly NextStep[], mode: Mode): string => {
	const labelWidth = Math.max(...steps.map((step) => step.when.length)) + 3;
	const inline = steps.every(
		(step) => labelWidth + step.command.length + 8 <= mode.stderr.columns,
	);
	return steps
		.map(({ when, command }) =>
			inline
				? `${when.padEnd(labelWidth)}${mode.err.cyan(command)}`
				: `${when}\n  ${mode.err.cyan(command)}`,
		)
		.join(inline ? "\n" : "\n\n");
};
