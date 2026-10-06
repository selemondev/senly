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

export interface Transcript {
	command: string;
	lines: readonly TerminalLine[];
	/** True for a command that keeps running, so no fresh prompt follows its output. */
	running: boolean;
	/** When the command starts typing. */
	start: number;
	/** When each line appears; the command has finished typing before the first. */
	shows: readonly number[];
	/** When each spinner line resolves; equal to `shows` for plain lines. */
	settles: readonly number[];
	/** When the run is over and the prompt returns. */
	done: number;
	/** How long the view holds before autoplay moves on. */
	total: number;
}

const START_MS = 400;
export const CHAR_MS = 32;
const ENTER_MS = 350;
const LINE_MS = 110;
const SPIN_MS = 900;
const HOLD_MS = 3200;
export const SPIN_FRAME_MS = 80;

function transcript(
	command: string,
	lines: readonly TerminalLine[],
	running = false,
): Transcript {
	const shows: number[] = [];
	const settles: number[] = [];
	let at = START_MS + command.length * CHAR_MS + ENTER_MS;
	for (const entry of lines) {
		shows.push(at);
		at += entry.spin === undefined ? 0 : SPIN_MS;
		settles.push(at);
		at += LINE_MS;
	}
	return {
		command,
		lines,
		running,
		start: START_MS,
		shows,
		settles,
		done: at,
		total: at + HOLD_MS,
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
	init: transcript("npx @senly/cli init --yes --no-install", [
		intro("Set up Senly billing"),
		...note("Plan", [
			"├─ src/",
			"│  ├─ billing.ts  new",
			"│  └─ index.ts  edit",
			"└─ .env  new: 7 keys",
		]),
		success("src/billing.ts"),
		success("src/index.ts"),
		success(".env (DATABASE_URL, REDIS_URL, SENLY_WEBHOOK_SECRET, …)"),
		outro("Billing is mounted at /api/billing. Next: npx @senly/cli migrate"),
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
