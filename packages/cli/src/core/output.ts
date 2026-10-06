import { once } from "node:events";
import type { Writable } from "node:stream";
import { stripVTControlCharacters } from "node:util";

import * as clack from "@clack/prompts";

import { palette, supportsColor } from "./color";
import { renderFileDiff } from "./diff";
import { type CliError, renderError } from "./errors";

export interface Spinner {
	start(message: string): void;
	message(message: string): void;
	stop(message: string): void;
	error(message: string): void;
}

export interface Output {
	json: boolean;
	intro(title: string): void;
	outro(text: string): void;
	note(body: string, title?: string): void;
	/** Animated only when stdout and stdin are colour terminals; otherwise start, stop and error print one line each. */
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
	// SAFETY: clack's log, intro, outro and note only call `write` and read `columns`, `rows` and `isTTY`.
	({
		write: (chunk: string | Uint8Array) => {
			const text = String(chunk);
			write(stream, color ? text : stripVTControlCharacters(text));
			return true;
		},
		get columns() {
			return stream.columns;
		},
		get rows() {
			return stream.rows;
		},
		get isTTY() {
			return stream.isTTY;
		},
	}) as unknown as Writable;

const silentSpinner: Spinner = {
	start: () => {},
	message: () => {},
	stop: () => {},
	error: () => {},
};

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
		if (!json) write(process.stdout, text);
	};
	const out = sink(process.stdout, color);
	const err = sink(process.stderr, errorColor);

	return {
		json,
		intro: (title) => {
			if (!json) clack.intro(title, { output: out });
		},
		outro: (text) => {
			if (!json) clack.outro(text, { output: out });
		},
		note: (body, title) => {
			if (!json) clack.note(body, title, { output: out });
		},
		spinner: () => {
			if (json) return silentSpinner;
			// clack's spinner redraws with cursor moves and puts stdin in raw mode, so it only runs on a terminal.
			if (color && process.stdout.isTTY && process.stdin.isTTY)
				return clack.spinner({ output: process.stdout });
			return {
				start: (message) => clack.log.step(message, { output: out }),
				message: () => {},
				stop: (message) => clack.log.success(message, { output: out }),
				error: (message) => clack.log.error(message, { output: err }),
			};
		},
		error: (text) => {
			if (!json) clack.log.error(text, { output: err });
		},
		step: (title) => human(`\n${c.bold(`◆ ${title}`)}\n`),
		info: (text) => human(`  ${text}\n`),
		warn: (text) => write(process.stderr, `${e.yellow(`▲ ${text}`)}\n`),
		success: (text) => human(`${c.green(`✓ ${text}`)}\n`),
		table: (rows) => human(renderTable(rows)),
		diff: (path, before, after) =>
			human(`${renderFileDiff(before, after, path, { color })}\n`),
		result: (data) => {
			if (json)
				write(process.stdout, `${JSON.stringify({ ok: true, data })}\n`);
			else if (typeof data === "string") write(process.stdout, `${data}\n`);
		},
		fail: (error) => {
			write(
				json ? process.stdout : process.stderr,
				renderError(error, { json, color: errorColor }),
			);
			return process.exit(error.exit);
		},
	};
};
