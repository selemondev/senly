import { once } from "node:events";
import { setInterval } from "node:timers";
import { stripVTControlCharacters } from "node:util";

import { renderFileDiff } from "./diff";
import { type CliError, renderError, type Row } from "./errors";
import type { Mode } from "./mode";
import { plain } from "./redact";
import { wrapLine, wrapText } from "./wrap";

export interface Spinner {
	start(text: string): void;
	message(text: string): void;
	stop(text: string): void;
	error(text: string): void;
	clear(): void;
}

export type Tone = "ok" | "warn" | "error";

export interface Output {
	mode: Mode;
	json: boolean;
	progress(text: string): void;
	success(text: string): void;
	warn(text: string): void;
	error(text: string): void;
	info(text: string): void;
	blank(): void;
	rows(rows: Row[], tone?: Tone): void;
	receipt(verb: string, target: string): void;
	note(body: string, title?: string): void;
	command(text: string, label?: string): void;
	diff(path: string, before: string | null, after: string): void;
	spinner(): Spinner;
	print(text: string): void;
	table(header: string[], rows: string[][]): void;
	// STRUCTURAL: serializes any structured CLI JSON document to stdout.
	document(data: unknown): void;
	fail(error: CliError): void;
	debug(text: string): void;
}

const LABEL_WIDTH = 16;
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

const backedUp = new Set<NodeJS.WriteStream>();

const write = (stream: NodeJS.WriteStream, text: string): void => {
	if (stream.write(text) || backedUp.has(stream)) return;
	backedUp.add(stream);
	stream.once("drain", () => backedUp.delete(stream));
};

export const flushOutput = async (): Promise<void> => {
	await Promise.all([...backedUp].map((stream) => once(stream, "drain")));
};

const renderTable = (
	header: string[],
	rows: string[][],
	tty: boolean,
): string => {
	if (!tty) return [header, ...rows].map((row) => row.join("\t")).join("\n");
	const widths: number[] = [];
	for (const row of [header, ...rows]) {
		row.forEach((cell, index) => {
			widths[index] = Math.max(widths[index] ?? 0, cell.length);
		});
	}
	return [header, ...rows]
		.map((row) =>
			row
				.map((cell, index) =>
					index === row.length - 1 ? cell : cell.padEnd(widths[index] ?? 0),
				)
				.join("  "),
		)
		.join("\n");
};

export const createOutput = (mode: Mode): Output => {
	const { json, err, glyphs } = mode;
	const out = (text: string): void => write(process.stdout, text);
	const emit = (text: string): void =>
		write(
			process.stderr,
			mode.stderr.color ? text : stripVTControlCharacters(text),
		);
	const width = mode.stderr.tty
		? mode.stderr.columns
		: Number.POSITIVE_INFINITY;
	const line = (text: string): void => emit(`${text}\n`);
	const glyphLine = (glyph: string, text: string): void => {
		const [first = "", ...rest] = wrapText(text, width - 2);
		line(`${glyph} ${first}`);
		for (const more of rest) line(`  ${more}`);
	};
	const quiet = json;
	const tones = {
		ok: (): string => err.green(glyphs.ok),
		warn: (): string => err.yellow(glyphs.warn),
		error: (): string => err.red(glyphs.error),
	};
	const rowLine = (label: string, value: string, glyph: string): void => {
		const padded = label.padEnd(Math.max(LABEL_WIDTH, label.length + 2));
		const room = width - 2 - padded.length;
		const [first = "", ...rest] = room >= 20 ? wrapLine(value, room) : [value];
		line(`${glyph} ${padded}${first}`.trimEnd());
		for (const more of rest) line(`  ${" ".repeat(padded.length)}${more}`);
	};

	const spinner = (): Spinner => {
		const animate = mode.stderr.tty && mode.stderr.color && !mode.ci && !quiet;
		let timer: ReturnType<typeof setInterval> | undefined;
		let frame = 0;
		let text = "";
		const draw = (): void => {
			const room = Math.max(1, width - 2);
			const shown = text.length > room ? `${text.slice(0, room - 1)}…` : text;
			emit(
				`\r\u001B[2K${err.cyan(FRAMES[frame++ % FRAMES.length] ?? "")} ${shown}`,
			);
		};
		const halt = (): void => {
			if (timer === undefined) return;
			clearInterval(timer);
			timer = undefined;
			emit("\r\u001B[2K\u001B[?25h");
		};
		return {
			start: (label) => {
				text = label;
				if (quiet) return;
				if (!animate) {
					line(label);
					return;
				}
				emit("\u001B[?25l");
				draw();
				timer = setInterval(draw, 80);
				timer.unref();
			},
			message: (label) => {
				text = label;
				if (!quiet && !animate) line(label);
			},
			stop: (label) => {
				halt();
				if (!quiet) glyphLine(tones.ok(), label);
			},
			error: (label) => {
				halt();
				glyphLine(tones.error(), label);
			},
			clear: halt,
		};
	};

	return {
		mode,
		json,
		progress: (text) => {
			if (!quiet) for (const row of wrapText(text, width)) line(row);
		},
		success: (text) => {
			if (!quiet) glyphLine(tones.ok(), text);
		},
		warn: (text) => glyphLine(tones.warn(), text),
		error: (text) => glyphLine(tones.error(), text),
		info: (text) => {
			if (!quiet) for (const row of wrapText(text, width - 2)) line(`  ${row}`);
		},
		blank: () => {
			if (!quiet) line("");
		},
		rows: (rows, tone) => {
			if (quiet) return;
			const glyph = tone === undefined ? " " : tones[tone]();
			for (const [label, value] of rows) rowLine(label, value, glyph);
		},
		receipt: (verb, target) => {
			if (!quiet) rowLine(verb, target, tones.ok());
		},
		note: (body, title) => {
			if (quiet) return;
			if (title !== undefined) line(err.bold(title));
			for (const row of wrapText(body, width - 2)) line(`  ${row}`);
		},
		command: (text, label) => {
			if (quiet) return;
			if (label !== undefined) line(label);
			line(`    ${err.cyan(text)}`);
		},
		diff: (path, before, after) => {
			if (quiet) return;
			const text = renderFileDiff(before, after, path, {
				color: mode.stderr.color,
			});
			for (const row of text.split("\n")) line(`  ${row}`);
		},
		spinner,
		print: (text) => out(`${text}\n`),
		table: (header, rows) => {
			if (!quiet) out(`${renderTable(header, rows, mode.stdout.tty)}\n`);
		},
		debug: (text) => {
			if (mode.debug) line(err.dim(plain(text)));
		},
		document: (data) =>
			out(`${JSON.stringify(data, null, mode.stdout.tty ? 2 : undefined)}\n`),
		fail: (error) => emit(renderError(error, mode)),
	};
};
