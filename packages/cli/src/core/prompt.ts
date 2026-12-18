import * as clack from "@clack/prompts";

import { cancelError } from "./abort";
import type { Reason } from "./error-agents";
import { canceled, CliError } from "./errors";
import type { Mode } from "./mode";
import { cli } from "./runner";
import { createClackStream } from "./ui/stream";

interface Ask {
	option: string;
	hint?: string;
	reason?: Reason;
	rerun?: string;
}

export interface Choice<T> {
	value: T;
	label?: string;
	hint?: string;
}

export interface Prompts {
	confirm(
		input: Ask & {
			message: string;
			initialValue?: boolean;
			active?: string;
			inactive?: string;
		},
	): Promise<boolean>;
	select<T extends string>(
		input: Ask & {
			message: string;
			options: Choice<T>[];
			initialValue?: T;
			maxItems?: number;
		},
	): Promise<T>;
	autocomplete<T extends string>(
		input: Ask & {
			message: string;
			options: Choice<T>[];
			initialValue?: T;
			placeholder?: string;
			maxItems?: number;
		},
	): Promise<T>;
	multiselect<T extends string>(
		input: Ask & {
			message: string;
			options: Choice<T>[];
			initialValues?: T[];
			required?: boolean;
		},
	): Promise<T[]>;
	text(
		input: Ask & {
			message: string;
			placeholder?: string;
			defaultValue?: string;
			initialValue?: string;
			validate?: (value: string | undefined) => string | undefined;
		},
	): Promise<string>;
	password(
		input: Ask & {
			message: string;
			validate?: (value: string | undefined) => string | undefined;
		},
	): Promise<string>;
}

const missing = (ask: Ask, message: string): CliError =>
	new CliError({
		reason:
			ask.reason ??
			(ask.option === "--yes" ? "confirmation_required" : "missing_input"),
		message: `Can't continue without ${ask.option} in non-interactive mode.`,
		why: message,
		fix: {
			text: `Pass ${ask.option}, then run:`,
			command: `${ask.rerun ?? cli()} ${ask.option}${ask.hint === undefined ? "" : ` ${ask.hint}`}`,
		},
		data: { option: ask.option },
	});

export const createPrompts = (mode: Mode, signal?: AbortSignal): Prompts => {
	const output = mode.stderr.color
		? process.stderr
		: createClackStream(
				// oxlint-disable-next-line no-control-regex
				(text) => process.stderr.write(text.replaceAll(/\x1b\[[0-9;:]*m/g, "")),
				mode,
			);
	const streams = { input: process.stdin, output, signal };
	const guard = (ask: Ask, message: string): void => {
		if (!mode.interactive) throw missing(ask, message);
	};
	const settle = <T>(value: T): Exclude<T, symbol> => {
		if (clack.isCancel(value)) {
			throw signal?.aborted === true ? cancelError(signal) : canceled();
		}
		// SAFETY: the cancel symbol is the only symbol a clack prompt resolves to, and isCancel ruled it out.
		return value as Exclude<T, symbol>;
	};
	return {
		confirm: async (input) => {
			guard(input, input.message);
			return settle(
				await clack.confirm({
					...streams,
					message: input.message,
					initialValue: input.initialValue,
					active: input.active,
					inactive: input.inactive,
				}),
			);
		},
		select: async (input) => {
			guard(input, input.message);
			// SAFETY: clack.select<string> only resolves to a value from input.options (or cancel, ruled out by settle); generic T extends string cannot satisfy clack's conditional Option<T> type directly.
			return settle(
				await clack.select<string>({
					...streams,
					message: input.message,
					options: input.options.map((choice) => ({
						value: choice.value,
						label: choice.label ?? choice.value,
						hint: choice.hint,
					})),
					initialValue: input.initialValue,
					maxItems: input.maxItems,
				}),
			) as (typeof input.options)[number]["value"];
		},
		autocomplete: async (input) => {
			guard(input, input.message);
			// SAFETY: clack.autocomplete<string> only resolves to a value from input.options (or cancel, ruled out by settle); generic T extends string cannot satisfy clack's conditional Option<T> type directly.
			return settle(
				await clack.autocomplete<string>({
					...streams,
					message: input.message,
					options: input.options.map((choice) => ({
						value: choice.value,
						label: choice.label ?? choice.value,
						hint: choice.hint,
					})),
					initialValue: input.initialValue,
					placeholder: input.placeholder,
					maxItems: input.maxItems,
					filter: (search, option) => {
						const needle = search.trim().toLowerCase();
						if (needle === "") return true;
						return (
							(option.label ?? option.value).toLowerCase().includes(needle) ||
							option.value.toLowerCase().includes(needle) ||
							(option.hint?.toLowerCase().includes(needle) ?? false)
						);
					},
				}),
			) as (typeof input.options)[number]["value"];
		},
		multiselect: async (input) => {
			guard(input, input.message);
			// SAFETY: clack.multiselect<string> only resolves to values from input.options (or cancel, ruled out by settle); generic T extends string cannot satisfy clack's conditional Option<T> type directly.
			return settle(
				await clack.multiselect<string>({
					...streams,
					message: input.message,
					options: input.options.map((choice) => ({
						value: choice.value,
						label: choice.label ?? choice.value,
						hint: choice.hint,
					})),
					initialValues: input.initialValues,
					required: input.required ?? false,
				}),
			) as (typeof input.options)[number]["value"][];
		},
		text: async (input) => {
			guard(input, input.message);
			return settle(
				await clack.text({
					...streams,
					message: input.message,
					placeholder: input.placeholder,
					defaultValue: input.defaultValue,
					initialValue: input.initialValue,
					validate: input.validate,
				}),
			);
		},
		password: async (input) => {
			guard(input, input.message);
			return settle(
				await clack.password({
					...streams,
					message: input.message,
					validate: input.validate,
				}),
			);
		},
	};
};
