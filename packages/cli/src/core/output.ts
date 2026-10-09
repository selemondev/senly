import { once } from "node:events";
import type { Writable } from "node:stream";
import { stripVTControlCharacters } from "node:util";

import * as clack from "@clack/prompts";

import { type Palette, palette, supportsColor } from "./color";
import { renderFileDiff } from "./diff";
import { type CliError, renderError } from "./errors";

export interface Spinner {
	start(message: string): void;
	message(message: string): void;
	stop(message: string): void;
	error(message: string): void;
	/** Ends the spinner without a closing line, for when the error that follows says what failed. */
	clear(): void;
}

export interface Output {
	json: boolean;
	intro(title: string): void;
	outro(text: string): void;
	note(body: string, title?: string): void;
	/**
	 * Animated only when stdout and stdin are colour terminals that report a width; otherwise start, stop and error print
	 * one line each.
	 */
	spinner(): Spinner;
	step(title: string): void;
	info(text: string): void;
	warn(text: string): void;
	/** A failure line on stderr that doesn't exit; dropped in json mode. */
	error(text: string): void;
	success(text: string): void;
	table(rows: string[][]): void;
	diff(path: string, before: string | null, after: string): void;
	/** json: prints `{"ok":true,"data":...}`; human: prints `data` only when it is a string. */
	result(data: unknown): void;
	/**
	 * Renders the error, then exits with `error.exit`. It can't wait for a backed-up pipe, so it relies on runCli making
	 * Node's stdio blocking; error documents are far below a pipe buffer anyway.
	 */
	fail(error: CliError): never;
}

// Streams whose last write was buffered (write returned false) and that haven't emitted "drain" since.
const backedUp = new Set<NodeJS.WriteStream>();

const write = (stream: NodeJS.WriteStream, text: string): void => {
	if (stream.write(text) || backedUp.has(stream)) return;
	backedUp.add(stream);
	stream.once("drain", () => backedUp.delete(stream));
};

/**
 * Hands clack a stream that writes through `write`, so flushOutput sees its backpressure, and strips escapes when
 * colour is off (clack colours by its own detection).
 */
const sink = (stream: NodeJS.WriteStream, color: boolean): Writable =>
	// SAFETY: clack's log, intro, outro and note only call `write` and read `columns`.
	({
		write: (chunk: string | Uint8Array) => {
			const text = String(chunk);
			write(stream, color ? text : stripVTControlCharacters(text));
			return true;
		},
		// A pty that reports no size says 0; clack falls back to 80 columns only for a missing value.
		get columns() {
			return stream.columns || undefined;
		},
	}) as unknown as Writable;

/**
 * One clack log block. Symbols are painted here rather than by clack so colour follows this stream's detection, not
 * clack's check of stdout.
 */
const log = (
	target: Writable,
	p: Palette,
	symbol: string,
	text: string,
	spacing: number,
): void =>
	clack.log.message(text, {
		output: target,
		symbol,
		secondarySymbol: p.gray(clack.S_BAR),
		spacing,
	});

/**
 * Resolves once everything Output wrote has reached the OS. Bun's stdio never blocks and its write callbacks fire before
 * the data is flushed, so "drain" is the only signal that process.exit won't cut the output short.
 */
export const flushOutput = async (): Promise<void> => {
	await Promise.all([...backedUp].map((stream) => once(stream, "drain")));
};

const renderTable = (rows: string[][]): string => {
	const widths: number[] = [];
	for (const row of rows) {
		row.forEach((cell, index) => {
			widths[index] = Math.max(widths[index] ?? 0, cell.length);
		});
	}
	return rows
		.map((row) =>
			row
				.map((cell, index) =>
					index === row.length - 1 ? cell : cell.padEnd(widths[index] ?? 0),
				)
				.join("  "),
		)
		.join("\n");
};

/**
 * In json mode stdout carries exactly one JSON document (the result or the error), so progress lines are dropped and
 * warnings go to stderr. Human mode renders through clack.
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
	const out = sink(process.stdout, color);
	const err = sink(process.stderr, errorColor);
	const bar = c.gray(clack.S_BAR);
	const stepLine = (title: string): void =>
		log(out, c, c.green(clack.S_STEP_SUBMIT), title, 1);
	const successLine = (text: string): void =>
		log(out, c, c.green(clack.S_SUCCESS), text, 1);
	const errorLine = (text: string): void =>
		log(err, e, e.red(clack.S_ERROR), text, 1);
	const warn = (text: string): void =>
		log(err, e, e.yellow(clack.S_WARN), text, 1);

	if (json) {
		const drop = (): void => {};
		return {
			json,
			intro: drop,
			outro: drop,
			note: drop,
			spinner: () => ({
				start: drop,
				message: drop,
				stop: drop,
				error: drop,
				clear: drop,
			}),
			step: drop,
			info: drop,
			warn,
			error: drop,
			success: drop,
			table: drop,
			diff: drop,
			result: (data) =>
				write(process.stdout, `${JSON.stringify({ ok: true, data })}\n`),
			fail: (error) => {
				write(process.stdout, renderError(error, { json }));
				return process.exit(error.exit);
			},
		};
	}

	return {
		json,
		intro: (title) => clack.intro(title, { output: out }),
		outro: (text) => clack.outro(text, { output: out }),
		note: (body, title) => clack.note(body, title, { output: out }),
		spinner: () => {
			// clack's spinner redraws with cursor moves and puts stdin in raw mode, so it only runs on a terminal. It wraps
			// each frame at the stream's raw width, so a pty that reports 0 columns gets plain lines too.
			if (
				color &&
				process.stdout.isTTY &&
				process.stdin.isTTY &&
				process.stdout.columns
			)
				return clack.spinner({ output: process.stdout });
			return {
				start: stepLine,
				message: () => {},
				stop: successLine,
				error: errorLine,
				clear: () => {},
			};
		},
		step: stepLine,
		info: (text) => log(out, c, bar, text, 0),
		warn,
		error: errorLine,
		success: successLine,
		table: (rows) => log(out, c, bar, renderTable(rows), 0),
		diff: (path, before, after) =>
			log(out, c, bar, renderFileDiff(before, after, path, { color }), 1),
		result: (data) => {
			if (typeof data === "string") write(process.stdout, `${data}\n`);
		},
		fail: (error) => {
			errorLine(renderError(error, { json, color: errorColor }));
			return process.exit(error.exit);
		},
	};
};
