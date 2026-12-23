import { once } from "node:events";
import { setInterval } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";

import * as clack from "@clack/prompts";

import { renderFileDiff } from "./diff";
import { formatDuration } from "./duration";
import { type CliError, type NextStep, renderError, type Row } from "./errors";
import type { Mode } from "./mode";
import { plain } from "./redact";
import { renderRows, renderSteps, renderTable } from "./ui/layout";
import { createClackStream } from "./ui/stream";
import { wrapLine, wrapText } from "./wrap";

export interface SpinnerOptions {
	indicator?: "dots" | "timer";
}

export interface Spinner {
	start(text: string): void;
	message(text: string): void;
	stop(text: string): void;
	finishCycle(text?: string): Promise<void>;
	error(text: string): void;
	clear(): void;
}

export interface TaskLogOptions {
	title: string;
	limit?: number;
	retainLog?: boolean;
}

export interface TaskLog {
	message(text: string): void;
	success(text: string): void;
	error(text: string, options?: { showLog?: boolean }): void;
}

export interface TaskItem {
	title: string;
	task: (
		message: (text: string) => void,
	) => string | Promise<string> | void | Promise<void>;
	enabled?: boolean;
}

export type Tone = "ok" | "warn" | "error";

export interface Output {
	mode: Mode;
	json: boolean;
	intro(title: string): void;
	outro(text: string): void;
	step(text: string): void;
	cancel(text: string): void;
	progress(text: string): void;
	success(text: string): void;
	warn(text: string): void;
	error(text: string): void;
	info(text: string): void;
	blank(): void;
	rows(rows: Row[], tone?: Tone): void;
	receipt(verb: string, target: string): void;
	note(body: string, title?: string): void;
	box(body: string, title?: string): void;
	nextSteps(steps: readonly NextStep[]): void;
	command(text: string, label?: string): void;
	diff(path: string, before: string | null, after: string): void;
	spinner(options?: SpinnerOptions): Spinner;
	taskLog(options: TaskLogOptions): TaskLog;
	tasks(items: TaskItem[]): Promise<void>;
	print(text: string): void;
	table(header: string[], rows: string[][]): void;
	// STRUCTURAL: serializes any structured CLI JSON document to stdout.
	document(data: unknown): void;
	fail(error: CliError): void;
	debug(text: string): void;
}

const LABEL_WIDTH = 16;
const FRAME_MS = 50;
const FRAMES = ["◒", "◐", "◓", "◑"];

const backedUp = new Set<NodeJS.WriteStream>();

const write = (stream: NodeJS.WriteStream, text: string): void => {
	if (stream.write(text) || backedUp.has(stream)) return;
	backedUp.add(stream);
	stream.once("drain", () => backedUp.delete(stream));
};

export const flushOutput = async (): Promise<void> => {
	await Promise.all([...backedUp].map((stream) => once(stream, "drain")));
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
	const framed = mode.interactive && mode.stderr.tty && !mode.ci && !quiet;
	const clackStream = createClackStream(emit, mode);
	const clackOpts = { output: clackStream };
	let session = false;

	const tones = {
		ok: (): string => err.green(glyphs.ok),
		warn: (): string => err.yellow(glyphs.warn),
		error: (): string => err.red(glyphs.error),
	};
	const rowLine = (
		label: string,
		value: string,
		glyph: string,
		pad = Math.max(LABEL_WIDTH, label.length + 2),
	): void => {
		const padded = label.padEnd(pad);
		const room = width - 2 - padded.length;
		const [first = "", ...rest] = room >= 20 ? wrapLine(value, room) : [value];
		line(`${glyph} ${padded}${first}`.trimEnd());
		for (const more of rest) line(`  ${" ".repeat(padded.length)}${more}`);
	};

	const spinner = (options?: SpinnerOptions): Spinner => {
		const timed = options?.indicator === "timer";
		const animate = mode.stderr.animate && !quiet;
		let lastWidth = 0;
		let timer: ReturnType<typeof setInterval> | undefined;
		let frame = 0;
		let text = "";
		let startedAt = 0;
		const elapsed = () => formatDuration(performance.now() - startedAt);
		const draw = (): void => {
			const suffix =
				timed && performance.now() - startedAt >= 1000 ? ` [${elapsed()}]` : "";
			const glyph = FRAMES[frame++ % FRAMES.length] ?? "";
			const gap = session ? "  " : " ";
			const room = Math.max(1, width - 2 - gap.length - suffix.length);
			const shown = text.length > room ? `${text.slice(0, room - 1)}…` : text;
			const currentWidth = 1 + gap.length + shown.length + suffix.length;
			const padding = " ".repeat(Math.max(0, lastWidth - currentWidth));
			emit(`\r${err.purple(glyph)}${gap}${shown}${err.dim(suffix)}${padding}`);
			lastWidth = currentWidth;
		};
		const halt = (): void => {
			if (timer === undefined) return;
			clearInterval(timer);
			timer = undefined;
			emit(
				mode.stderr.color
					? "\r\u001B[2K\u001B[?25h"
					: `\r${" ".repeat(lastWidth)}\r`,
			);
			lastWidth = 0;
		};
		const stop = (label: string, duration = elapsed()) => {
			halt();
			if (quiet) return;
			const result = timed ? `${label} in ${duration}` : label;
			if (session) clack.log.step(result, clackOpts);
			else glyphLine(tones.ok(), result);
		};
		return {
			start: (label) => {
				text = label;
				startedAt = performance.now();
				if (quiet) return;
				if (!animate) {
					if (session) clack.log.step(label, clackOpts);
					else line(label);
					return;
				}
				if (mode.stderr.color) emit("\u001B[?25l");
				draw();
				timer = setInterval(draw, FRAME_MS);
				timer.unref();
			},
			message: (label) => {
				text = label;
				if (!quiet && !animate) {
					if (session) clack.log.step(label, clackOpts);
					else line(label);
				}
			},
			stop,
			finishCycle: async (label) => {
				const duration = elapsed();
				// A cached install can finish before the second frame. Keep its actual duration.
				const remaining =
					FRAMES.length * FRAME_MS - (performance.now() - startedAt);
				if (timer && session && remaining > 0) await delay(remaining);
				if (label === undefined) halt();
				else stop(label, duration);
			},
			error: (label) => {
				halt();
				if (quiet) return;
				if (session) clack.log.error(label, clackOpts);
				else glyphLine(tones.error(), label);
			},
			clear: halt,
		};
	};

	const taskLog = (options: TaskLogOptions): TaskLog => {
		if (quiet) {
			return {
				message: () => {},
				success: () => {},
				error: () => {},
			};
		}
		const animate = mode.stderr.tty && mode.stderr.color && !mode.ci;
		if (session && animate) {
			const log = clack.taskLog({
				...clackOpts,
				title: options.title,
				limit: options.limit ?? 8,
				retainLog: options.retainLog ?? true,
			});
			return {
				message: (text) => log.message(text),
				success: (text) => log.success(text),
				error: (text, opts) => log.error(text, opts),
			};
		}
		const buffer: string[] = [];
		if (session) clack.log.step(options.title, clackOpts);
		else line(options.title);
		return {
			message: (text) => {
				buffer.push(text);
			},
			success: (text) => {
				if (session)
					clack.log.success(wrapText(text, width - 3).join("\n"), clackOpts);
				else glyphLine(tones.ok(), text);
			},
			error: (text, opts) => {
				if (session)
					clack.log.error(wrapText(text, width - 3).join("\n"), clackOpts);
				else glyphLine(tones.error(), text);
				if (opts?.showLog !== false && buffer.length > 0) {
					const tail = buffer.slice(-(options.limit ?? 8));
					if (session) {
						clack.log.message(tail, {
							...clackOpts,
							symbol: err.dim(clack.S_BAR),
						});
					} else {
						for (const entry of tail) line(`  ${entry}`);
					}
				}
			},
		};
	};

	const tasks = async (items: TaskItem[]): Promise<void> => {
		const enabled = items.filter((item) => item.enabled !== false);
		if (enabled.length === 0) return;
		if (quiet) {
			for (const item of enabled) await item.task(() => {});
			return;
		}
		const animate = mode.stderr.tty && mode.stderr.color && !mode.ci;
		if (session && animate) {
			await clack.tasks(enabled, clackOpts);
			return;
		}
		for (const item of enabled) {
			const spin = spinner();
			spin.start(item.title);
			try {
				const done = await item.task((msg) => spin.message(msg));
				spin.stop(done || item.title);
			} catch (error) {
				spin.clear();
				throw error;
			}
		}
	};

	return {
		mode,
		json,
		intro: (title) => {
			if (!framed) return;
			session = true;
			clack.intro(err.bold(title), clackOpts);
		},
		outro: (text) => {
			if (quiet) return;
			if (session) {
				session = false;
				clack.outro(text, clackOpts);
				return;
			}
			glyphLine(tones.ok(), text);
		},
		step: (text) => {
			if (quiet) return;
			if (session) {
				clack.log.step(wrapText(text, width - 3).join("\n"), clackOpts);
				return;
			}
			for (const row of wrapText(text, width)) line(row);
		},
		cancel: (text) => {
			if (quiet) return;
			if (session) {
				session = false;
				clack.cancel(text, clackOpts);
				return;
			}
			for (const row of wrapText(text, width - 2)) line(`  ${row}`);
		},
		progress: (text) => {
			if (quiet) return;
			if (session) {
				clack.log.step(wrapText(text, width - 3).join("\n"), clackOpts);
				return;
			}
			for (const row of wrapText(text, width)) line(row);
		},
		success: (text) => {
			if (quiet) return;
			if (session) {
				clack.log.success(wrapText(text, width - 3).join("\n"), clackOpts);
				return;
			}
			glyphLine(tones.ok(), text);
		},
		warn: (text) => {
			if (session) {
				clack.log.warn(wrapText(text, width - 3).join("\n"), clackOpts);
				return;
			}
			glyphLine(tones.warn(), text);
		},
		error: (text) => {
			if (session) {
				clack.log.error(wrapText(text, width - 3).join("\n"), clackOpts);
				return;
			}
			glyphLine(tones.error(), text);
		},
		info: (text) => {
			if (quiet) return;
			if (session) {
				clack.log.info(wrapText(text, width - 3).join("\n"), clackOpts);
				return;
			}
			for (const row of wrapText(text, width - 2)) line(`  ${row}`);
		},
		blank: () => {
			if (!quiet && !session) line("");
		},
		rows: (rows, tone) => {
			if (quiet || rows.length === 0) return;
			const pad = Math.max(
				LABEL_WIDTH,
				...rows.map(([label]) => label.length + 2),
			);
			if (session) {
				const prefix = tone === undefined ? "" : `${tones[tone]()} `;
				clack.log.message(renderRows(rows, pad, width - 3, prefix), {
					...clackOpts,
					symbol: err.dim(clack.S_BAR),
				});
				return;
			}
			const glyph = tone === undefined ? " " : tones[tone]();
			for (const [label, value] of rows) rowLine(label, value, glyph, pad);
		},
		receipt: (verb, target) => {
			if (quiet) return;
			if (session) {
				clack.log.step(`${verb} ${err.cyan(target)}`, clackOpts);
				return;
			}
			rowLine(verb, target, tones.ok());
		},
		note: (body, title) => {
			if (quiet) return;
			if (session) {
				clack.note(body, title, clackOpts);
				return;
			}
			if (title !== undefined) line(err.bold(title));
			for (const row of wrapText(body, width - 2)) line(`  ${row}`);
		},
		box: (body, title) => {
			if (quiet) return;
			if (session) {
				clack.box(body, title, {
					...clackOpts,
					rounded: true,
					contentPadding: 1,
				});
				return;
			}
			if (title !== undefined) line(err.bold(title));
			for (const row of wrapText(body, width - 2)) line(`  ${row}`);
		},
		nextSteps: (steps) => {
			if (quiet || steps.length === 0) return;
			if (session && steps.every((step) => step.command.length + 9 <= width)) {
				clack.note(renderSteps(steps, mode), "Next steps", clackOpts);
				return;
			}
			if (session) clack.log.step("Next steps", clackOpts);
			for (const step of steps) {
				line(`${step.when}:`);
				line(`    ${err.cyan(step.command)}`);
			}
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
			if (session) {
				clack.log.message(text.split("\n"), {
					...clackOpts,
					symbol: err.dim(clack.S_BAR),
				});
				return;
			}
			for (const row of text.split("\n")) line(`  ${row}`);
		},
		spinner,
		taskLog,
		tasks,
		print: (text) => out(`${text}\n`),
		table: (header, rows) => {
			if (!quiet) out(`${renderTable(header, rows, mode)}\n`);
		},
		debug: (text) => {
			if (mode.debug) line(err.dim(plain(text)));
		},
		document: (data) =>
			out(`${JSON.stringify(data, null, mode.stdout.tty ? 2 : undefined)}\n`),
		fail: (error) => {
			if (session) {
				session = false;
				clack.cancel(wrapText(error.message, width - 3).join("\n"), clackOpts);
				if (error.why !== undefined || error.rows.length || error.fix)
					emit(renderError(error, mode, false));
				return;
			}
			emit(renderError(error, mode));
		},
	};
};
