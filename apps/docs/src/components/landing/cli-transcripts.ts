/** Clack's ANSI colour roles; the terminal paints them with the code theme's terminal colours. */
export type Tone = "dim" | "green" | "yellow";

export type Mark = readonly [Tone, string];

/** One clack row: a coloured gutter mark, the text, and a coloured tail such as a note box's right edge. */
export interface TerminalLine {
	mark: Mark;
	text: string;
	tail?: Mark;
	/** Clack's spinner label; the spinner turns while this shows, then the row resolves. */
	spin?: string;
}

/** Where an open prompt's cursor sits and which options are checked. */
export interface PromptFrame {
	cursor: number;
	checked: readonly number[];
}

/** One clack prompt the run answers: the list opens, the cursor walks to the pick, then it collapses to the answer. */
export interface Prompt {
	kind: "select" | "multiselect" | "confirm";
	message: string;
	options: readonly string[];
	/** The picked options' indices, in list order. */
	picks: readonly number[];
	/** The open prompt's states: the first as it opens, then one per cursor move or toggle. */
	frames: readonly PromptFrame[];
}

export type TerminalEntry = TerminalLine | Prompt;

export interface Transcript {
	command: string;
	entries: readonly TerminalEntry[];
	/** True for a command that keeps running, so no fresh prompt follows its output. */
	running: boolean;
	/** When the command starts typing. */
	start: number;
	/** When each entry appears; the command has finished typing before the first. */
	shows: readonly number[];
	/** When each spinner resolves or prompt is answered; equal to `shows` for plain lines. */
	settles: readonly number[];
	/** When the run is over and the prompt returns. */
	done: number;
	/** How long the view holds before autoplay moves on. */
	total: number;
	/** When an open prompt list makes the run taller than its finished output; unset otherwise. */
	peak?: number;
}

const START_MS = 400;
export const CHAR_MS = 32;
const ENTER_MS = 350;
const LINE_MS = 110;
const SPIN_MS = 900;
const HOLD_MS = 3200;
export const SPIN_FRAME_MS = 80;
/** How long a prompt's list shows before the cursor first moves. */
const PROMPT_OPEN_MS = 600;
/** One cursor move or toggle. */
const PROMPT_STEP_MS = 250;
/** How long the pick holds before the prompt collapses to its answer. */
const PROMPT_SUBMIT_MS = 450;

export const isPrompt = (entry: TerminalEntry): entry is Prompt =>
	"kind" in entry;

const promptMs = (prompt: Prompt): number =>
	PROMPT_OPEN_MS +
	(prompt.frames.length - 1) * PROMPT_STEP_MS +
	PROMPT_SUBMIT_MS;

/** The prompt's state `elapsed` ms after it opens; undefined once it is answered. */
export function promptFrame(
	prompt: Prompt,
	elapsed: number,
): PromptFrame | undefined {
	if (elapsed >= promptMs(prompt)) return undefined;
	const step = Math.floor((elapsed - PROMPT_OPEN_MS) / PROMPT_STEP_MS) + 1;
	return prompt.frames[Math.min(prompt.frames.length - 1, Math.max(0, step))];
}

function transcript(
	command: string,
	entries: readonly TerminalEntry[],
	running = false,
): Transcript {
	const shows: number[] = [];
	const settles: number[] = [];
	let at = START_MS + command.length * CHAR_MS + ENTER_MS;
	let rows = 0;
	let tallest = 0;
	let peak: number | undefined;
	for (const entry of entries) {
		shows.push(at);
		if (isPrompt(entry)) {
			// An open list shows the message, its options (one row for a confirm) and the closing bar.
			const open =
				rows + (entry.kind === "confirm" ? 1 : entry.options.length) + 2;
			if (open > tallest) {
				tallest = open;
				peak = at;
			}
			at += promptMs(entry);
		} else if (entry.spin !== undefined) {
			at += SPIN_MS;
		}
		settles.push(at);
		at += LINE_MS;
		rows += isPrompt(entry) ? 2 : 1;
	}
	// The finished run ends with a fresh `$` prompt unless the command keeps running.
	const finished = rows + (running ? 0 : 1);
	return {
		command,
		entries,
		running,
		start: START_MS,
		shows,
		settles,
		done: at,
		total: at + HOLD_MS,
		peak: tallest > finished ? peak : undefined,
	};
}

const intro = (text: string): TerminalLine => ({
	mark: ["dim", "┌"],
	text: `  ${text}`,
});
const outro = (text: string): TerminalLine => ({
	mark: ["dim", "└"],
	text: `  ${text}`,
});
const step = (text: string): TerminalLine => ({
	mark: ["green", "◇"],
	text: `  ${text}`,
});
const success = (text: string): TerminalLine => ({
	mark: ["green", "◆"],
	text: `  ${text}`,
});
const info = (text: string): TerminalLine => ({
	mark: ["dim", "│"],
	text: `  ${text}`,
});
// On a terminal clack's spinner resolves to a step line.
const spinner = (label: string, done: string): TerminalLine => ({
	...step(done),
	spin: label,
});

/** The open prompt's states as the cursor walks one row at a time to each pick, toggling it on a multiselect. */
function prompt(
	kind: Prompt["kind"],
	message: string,
	options: readonly string[],
	picked: readonly string[],
): Prompt {
	const picks = picked.map((label) => {
		const index = options.indexOf(label);
		if (index < 0)
			throw new Error(`"${label}" is not an option of "${message}"`);
		return index;
	});
	let cursor = 0;
	const checked: number[] = [];
	const frames: PromptFrame[] = [{ cursor, checked: [] }];
	for (const pick of picks) {
		while (cursor !== pick) {
			cursor += cursor < pick ? 1 : -1;
			frames.push({ cursor, checked: [...checked] });
		}
		if (kind === "multiselect") {
			checked.push(pick);
			frames.push({ cursor, checked: [...checked] });
		}
	}
	return { kind, message, options, picks, frames };
}
const select = (message: string, options: readonly string[], pick: string) =>
	prompt("select", message, options, [pick]);

/** Clack's note box: the title on the top border, the body padded inside. */
function note(title: string, body: readonly string[]): TerminalLine[] {
	const width = Math.max(title.length + 1, ...body.map((row) => row.length));
	const row = (text: string): TerminalLine => ({
		...info(`${text.padEnd(width)}  `),
		tail: ["dim", "│"],
	});
	return [
		{
			...step(`${title} `),
			tail: ["dim", `${"─".repeat(width + 1 - title.length)}╮`],
		},
		row(""),
		...body.map(row),
		row(""),
		{ mark: ["dim", `├${"─".repeat(width + 4)}╯`], text: "" },
	];
}

/** `listen`'s event row: time, event, amount, reference and latency in fixed columns. */
const event = (
	time: string,
	name: string,
	reference: string,
	latency: string,
): TerminalLine =>
	info(
		[time, name.padEnd(25), "".padEnd(14), reference.padEnd(12), latency]
			.join("  ")
			.trimEnd(),
	);

export const TRANSCRIPT_IDS = [
	"init",
	"migrate",
	"doctor",
	"listen",
	"ai",
] as const;

export type TranscriptId = (typeof TRANSCRIPT_IDS)[number];

export const TRANSCRIPTS: Record<TranscriptId, Transcript> = {
	init: transcript("npx @senly/cli init", [
		intro("Set up Senly billing"),
		...note("Detected", [
			"Package manager  not detected",
			"Database         not detected",
			"Redis client     not detected",
		]),
		select(
			"Which package manager do you use?",
			["npm", "pnpm", "yarn", "bun"],
			"bun",
		),
		select(
			"Which database does this app use?",
			["PostgreSQL", "MySQL"],
			"PostgreSQL",
		),
		select(
			"Which Redis client should billing use?",
			["ioredis", "Upstash"],
			"ioredis",
		),
		prompt(
			"multiselect",
			"Which coding agents do you use?",
			[
				"Claude Code",
				"Codex",
				"Cursor",
				"Gemini CLI",
				"GitHub Copilot",
				"Windsurf",
			],
			["Claude Code", "Codex"],
		),
		prompt("confirm", "Apply these changes?", ["Yes", "No"], ["Yes"]),
		spinner(
			"bun add @senly/core @senly/schema @senly/redis ioredis pg",
			"Installed 5 packages with bun",
		),
		spinner("Applying 429 changes", "429 changes applied"),
		outro("Billing is mounted at /api/billing."),
	]),
	migrate: transcript("npx @senly/cli migrate --yes", [
		intro("Migrate your database"),
		spinner("Reading your database", "Read your database"),
		step("429 changes across 49 tables"),
		info("agent_identities"),
		info(
			`  create type "agent_identity_status" as enum ('ACTIVE', 'REVOKED');`,
		),
		info(`  create table "agent_identities" (`),
		info(`    "id" uuid not null primary key,`),
		info("…"),
		spinner("Applying 429 changes", "429 changes applied"),
		outro("Database updated"),
	]),
	doctor: transcript("npx @senly/cli doctor", [
		intro("Senly doctor"),
		spinner("Checking your setup", "Ran 8 checks"),
		success("Runtime: Node 26.8.1"),
		success("Config: Loaded src/billing.ts"),
		success("Webhook secret: SENLY_WEBHOOK_SECRET is set"),
		success("Database: Connected (postgres)"),
		success("Schema: Schema is up to date"),
		success("Provider keys: Provider keys are set"),
		success("Tunnel: Tunnel keys are set"),
		{
			mark: ["yellow", "▲"],
			text: "  Routes: Couldn't tell where your app is running: Your billing config has no baseURL and SENLY_URL isn't set.",
		},
		info(
			"fix: set baseURL in your billing file, or add SENLY_URL=http://localhost:3000 to .env",
		),
		outro("1 warning"),
	]),
	listen: transcript(
		"npx @senly/cli listen",
		[
			intro("Payment events"),
			spinner("Checking the tunnel", "Tunnel connected"),
			...note("Callback URL", [
				"https://billing-dev.example.com/api/billing/payment_intents/callback",
			]),
			info("Listening for payments. Press Ctrl+C to stop."),
			event("09:41:07", "payment.callback_received", "", "85ms"),
			event("09:41:07", "payment.succeeded", "QJK3H2L9XY", "2.4s"),
			event("09:43:52", "payment.callback_received", "", "91ms"),
			event("09:43:52", "payment.cancelled", "", "18.6s"),
		],
		true,
	),
	ai: transcript(`npx @senly/cli ai "add a Pro plan"`, [
		intro("Hand a task to your coding agent"),
		step("Claude Code is working"),
		step("Checks"),
		success("Config: Loaded src/billing.ts"),
		success("Schema: Schema is up to date"),
		step("Type check"),
		success("Types check"),
		step("Summary"),
		success("Claude Code finished"),
		info("1 file changed, 14 insertions(+)"),
		success("Doctor checks pass"),
		outro("Claude Code finished and the checks pass"),
	]),
};
