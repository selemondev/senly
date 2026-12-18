import type { AgentGuidance } from "@senly/core/errors";

import { CLI_ERROR_AGENT, type Reason } from "./error-agents";
import type { Mode } from "./mode";
import { plain } from "./redact";
import { cli } from "./runner";
import { wrapText } from "./wrap";

export const EXIT = {
	ok: 0,
	failure: 1,
	usage: 2,
	hangup: 129,
	canceled: 130,
	terminated: 143,
} as const;

export type ErrorClass =
	| "usage"
	| "missing"
	| "notFound"
	| "conflict"
	| "policy"
	| "network"
	| "platform"
	| "unknown"
	| "config"
	| "checks"
	| "bug"
	| "canceled"
	| "terminated"
	| "hangup";

export const CLASS_EXIT = {
	usage: EXIT.usage,
	missing: EXIT.usage,
	notFound: EXIT.failure,
	conflict: EXIT.failure,
	policy: EXIT.failure,
	network: EXIT.failure,
	platform: EXIT.failure,
	unknown: EXIT.failure,
	config: EXIT.failure,
	checks: EXIT.failure,
	bug: EXIT.failure,
	canceled: EXIT.canceled,
	terminated: EXIT.terminated,
	hangup: EXIT.hangup,
} as const satisfies Record<ErrorClass, number>;

export const REASON_CLASS = {
	unknown_option: "usage",
	unknown_command: "usage",
	invalid_arguments: "usage",
	invalid_version: "usage",
	invalid_url: "usage",
	invalid_time: "usage",
	invalid_phone: "usage",
	invalid_currency: "usage",
	no_network_option: "usage",
	invalid_amount: "usage",
	invalid_limit: "usage",
	invalid_duration: "usage",
	invalid_kind: "usage",
	invalid_secret: "usage",
	invalid_app_name: "usage",
	unknown_event: "usage",
	unknown_agent: "usage",
	unknown_framework: "usage",
	unknown_dialect: "usage",
	unknown_runtime: "usage",
	unknown_shell: "usage",
	unknown_redis: "usage",
	unknown_package_manager: "usage",
	framework_not_scaffolded: "usage",
	invalid_test_clock_outcome: "usage",
	confirmation_required: "missing",
	timeout_required: "missing",
	missing_framework: "missing",
	missing_phone: "missing",
	missing_task: "missing",
	missing_timeout: "missing",
	missing_agent: "missing",
	missing_url: "missing",
	missing_secret: "missing",
	missing_input: "missing",
	app_secret_missing: "missing",
	config_not_found: "notFound",
	test_clock_not_found: "notFound",
	runtime_not_found: "notFound",
	core_not_found: "notFound",
	command_not_found: "notFound",
	agent_not_installed: "notFound",
	skill_missing: "notFound",
	migration_blocked: "conflict",
	migration_running: "conflict",
	migration_step_out_of_order: "conflict",
	invalid_rename: "usage",
	rename_not_matched: "usage",
	file_exists: "conflict",
	project_changed: "conflict",
	invalid_manifest: "config",
	test_clock_advancing: "conflict",
	test_clock_time_backwards: "conflict",
	test_clock_advance_too_far: "conflict",
	test_clock_no_next_event: "conflict",
	test_clock_customer_immutable: "conflict",
	test_clock_account_not_on_clock: "conflict",
	effects_changed: "conflict",
	tunnel_connecting: "conflict",
	broken_markers: "conflict",
	app_not_local: "policy",
	production_app: "policy",
	test_clocks_disabled: "policy",
	test_clock_customer_limit: "policy",
	tunnel_disabled: "policy",
	secret_rejected: "policy",
	events_unavailable: "policy",
	agent_no_cli: "policy",
	agent_shim_unsupported: "policy",
	app_unreachable: "network",
	database_unreachable: "network",
	network_error: "network",
	stream_closed: "network",
	api_error: "platform",
	install_failed: "platform",
	migration_failed: "platform",
	spawn_failed: "platform",
	version_mismatch: "platform",
	events_failed: "platform",
	tunnel_error: "platform",
	tunnel_status_unknown: "platform",
	agent_failed: "platform",
	settings_not_saved: "platform",
	paybill_registration_failed: "platform",
	test_clock_advance_failed: "platform",
	timeout: "unknown",
	unknown_outcome: "unknown",
	invalid_config: "config",
	env_not_decrypted: "config",
	paybill_url_invalid: "config",
	database_unsupported: "config",
	database_missing: "config",
	checks_failed: "checks",
	internal_error: "bug",
	canceled: "canceled",
	terminated: "terminated",
	hangup: "hangup",
} as const satisfies Record<Reason, ErrorClass>;

export interface Fix {
	steps?: NextStep[];
	text?: string;
	command?: string;
}

export type Row = [label: string, value: string];

export interface CliErrorData {
	readonly option?: string;
	readonly installUrl?: string;
}

interface MutableCliErrorData {
	option?: string;
	installUrl?: string;
}

const normalizeErrorData = (input: CliErrorInput): CliErrorData => {
	const { data } = input;
	if (data === undefined) return {};
	const entries = Object.entries(data);
	const optionValue = entries.find(([key]) => key === "option")?.[1];
	const installUrlValue = entries.find(([key]) => key === "installUrl")?.[1];
	const optionOk =
		optionValue === undefined ||
		Object.prototype.toString.call(optionValue) === "[object String]";
	const installUrlOk =
		installUrlValue === undefined ||
		Object.prototype.toString.call(installUrlValue) === "[object String]";
	if (optionOk && installUrlOk) {
		// SAFETY: verified option and installUrl are string | undefined above; preserves all other own fields for JSON serialization.
		return data as CliErrorData;
	}
	const copy: MutableCliErrorData = { ...data };
	if (!optionOk) copy.option = undefined;
	if (!installUrlOk) copy.installUrl = undefined;
	return copy;
};

export interface CliErrorInput {
	reason: Reason;
	message: string;
	why?: string;
	rows?: Row[];
	fix?: Fix;
	data?: object;
	agent?: AgentGuidance | undefined;
}

export class CliError extends Error {
	readonly reason: Reason;
	readonly why: string | undefined;
	readonly rows: Row[];
	readonly fix: Fix | undefined;
	readonly data: CliErrorData;
	readonly agent: AgentGuidance;
	readonly class: ErrorClass;
	readonly exit: number;

	constructor(input: CliErrorInput) {
		super(plain(input.message));
		this.name = "CliError";
		this.reason = input.reason;
		this.why = input.why === undefined ? undefined : plain(input.why);
		this.rows = (input.rows ?? []).map(([label, value]) => [
			label,
			plain(value),
		]);
		this.fix = input.fix;
		this.data = normalizeErrorData(input);
		this.agent = input.agent ?? CLI_ERROR_AGENT[input.reason];
		this.class = REASON_CLASS[input.reason];
		this.exit = CLASS_EXIT[this.class];
	}
}

// STRUCTURAL: converts any thrown value from a catch block into a CliError.
export const toCliError = (error: unknown): CliError => {
	if (error instanceof CliError) return error;
	return new CliError({
		reason: "internal_error",
		message: `Unexpected error in ${cli()}.`,
		why: error instanceof Error ? error.message : String(error),
		fix: { text: "Check the setup with:", command: cli("doctor") },
	});
};

export const canceled = (nothing = "Nothing was changed."): CliError =>
	new CliError({ reason: "canceled", message: `Canceled. ${nothing}` });

export interface NextStep {
	command: string;
	argv: string[];
	when: string;
}

export const nextStep = (when: string, command: string): NextStep => ({
	command,
	argv: splitCommand(command),
	when,
});

export interface ErrorDocument {
	status: "action_required" | "error";
	reason: Reason;
	message: string;
	next: NextStep[];
	data: CliErrorData;
	userActionRequired?: true;
	retryable: boolean;
	retryAfter?: number;
	agent: AgentGuidance;
}

export const errorDocument = (error: CliError): ErrorDocument => {
	const { agent, fix } = error;
	const doc: ErrorDocument = {
		status:
			error.class === "usage" || error.class === "missing"
				? "action_required"
				: "error",
		reason: error.reason,
		message: error.message,
		next:
			fix?.steps ??
			(fix?.command === undefined
				? []
				: [nextStep(fix.text ?? "to continue", fix.command)]),
		data: error.data,
		retryable: agent.retry !== "none",
		agent,
	};
	if (agent.needs_customer) doc.userActionRequired = true;
	if (agent.wait_seconds !== undefined) doc.retryAfter = agent.wait_seconds;
	return doc;
};

export const splitCommand = (command: string): string[] => {
	const words: string[] = [];
	let current = "";
	let quote: string | null = null;
	let started = false;
	for (let i = 0; i < command.length; i++) {
		const char = command.charAt(i);
		if (quote !== null) {
			if (char === '"' && quote === '"' && command[i + 1] === '"') {
				current += char;
				i++;
			} else if (char === quote) quote = null;
			else current += char;
		} else if (char === "\\" && command[i + 1] === "'") {
			current += "'";
			i++;
		} else if (char === "'" || char === '"') {
			quote = char;
			started = true;
		} else if (char === " ") {
			if (started || current !== "") words.push(current);
			current = "";
			started = false;
		} else current += char;
	}
	if (started || current !== "") words.push(current);
	return words;
};

export const renderError = (
	error: CliError,
	mode: Mode,
	includeMessage = true,
): string => {
	if (mode.json) return `${JSON.stringify(errorDocument(error))}\n`;
	const { err } = mode;
	const width = mode.stderr.tty
		? mode.stderr.columns
		: Number.POSITIVE_INFINITY;
	const indent = "  ";
	const [head = "", ...more] = wrapText(error.message, width - 2);
	const lines = includeMessage
		? [
				`${err.red(mode.glyphs.error)} ${head}`,
				...more.map((line) => `${indent}${line}`),
			]
		: [];
	if (error.why !== undefined)
		for (const line of wrapText(error.why, width - indent.length))
			lines.push(`${indent}${line}`);
	for (const [label, value] of error.rows) {
		const padded = label.padEnd(Math.max(16, label.length + 2));
		const room = width - indent.length - padded.length;
		const [first = "", ...rest] = wrapText(
			value,
			room >= 20 ? room : Number.POSITIVE_INFINITY,
		);
		lines.push(`${indent}${padded}${first}`.trimEnd());
		for (const line of rest)
			lines.push(`${indent}${" ".repeat(padded.length)}${line}`);
	}
	const { fix } = error;
	if (fix !== undefined) {
		lines.push("");
		if (fix.text !== undefined) lines.push(...wrapText(fix.text, width));
		if (fix.command !== undefined) lines.push(`    ${err.cyan(fix.command)}`);
	}
	return `${lines.join("\n")}\n`;
};
