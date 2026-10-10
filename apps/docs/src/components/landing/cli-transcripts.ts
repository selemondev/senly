/** Clack's ANSI colour roles; the terminal paints them with the code theme's terminal colours. */
export type Tone = "dim" | "green" | "yellow" | "red";

export type Mark = readonly [Tone, string];

/** One clack row: a coloured gutter mark and the text, in the terminal's foreground unless `tone` is set. */
export interface TerminalLine {
	mark: Mark;
	text: string;
	tone?: Tone;
	/** Clack's spinner label; the spinner turns while this shows, then the row resolves. */
	spin?: string;
}

/** Where an open list prompt's cursor sits and which options are checked. */
export interface PromptFrame {
	cursor: number;
	checked: readonly number[];
}

/** One clack list prompt the run answers: the list opens, the cursor walks to the pick, then it collapses to the answer. */
export interface ListPrompt {
	kind: "select" | "multiselect" | "confirm";
	message: string;
	options: readonly string[];
	/** The picked options' indices, in list order. */
	picks: readonly number[];
	/** The open prompt's states: the first as it opens, then one per cursor move or toggle. */
	frames: readonly PromptFrame[];
	/** Clack's `maxItems`: a longer list shows this many rows and scrolls with the cursor. */
	maxItems?: number;
}

/** One clack text prompt: the placeholder shows, the value types in, then it collapses to the answer. */
export interface TextPrompt {
	kind: "text";
	message: string;
	placeholder: string;
	value: string;
}

export type Prompt = ListPrompt | TextPrompt;

/** Clack's note box: the title on the top border, the body inside. */
export interface Note {
	title: string;
	body: readonly string[];
}

/** One row of a note box: the top border, a blank padding row, a body line (by index), or the bottom border. */
export interface NoteRow {
	note: Note;
	part: "top" | "pad" | "bottom" | number;
}

export type TerminalEntry = TerminalLine | Prompt | NoteRow;

/** A `cd` typed at the fresh prompt once the run is over. */
export interface ChangeDir {
	dir: string;
	/** When `cd` starts typing. */
	start: number;
	/** When it is entered: a fresh prompt follows and the window's title shows the folder. */
	enter: number;
}

export interface Transcript {
	command: string;
	entries: readonly TerminalEntry[];
	/** True for a command that keeps running, so no fresh prompt follows its output. */
	running: boolean;
	/** The folder the window's title shows. */
	cwd: string;
	/** When the command starts typing. */
	start: number;
	/** When each entry appears; the command has finished typing before the first. */
	shows: readonly number[];
	/** When each spinner resolves or prompt is answered; equal to `shows` for plain lines. */
	settles: readonly number[];
	/** When the run is over and the prompt returns. */
	done: number;
	cd?: ChangeDir;
	/** When the replay stops changing. */
	end: number;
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
/** How long a prompt's list shows before the cursor first moves. */
const PROMPT_OPEN_MS = 600;
/** One cursor move or toggle. */
const PROMPT_STEP_MS = 250;
/** How long the pick holds before the prompt collapses to its answer. */
const PROMPT_SUBMIT_MS = 450;
/** One character typed into a text prompt; slower than the command so the answer reads as typed. */
const TYPE_MS = 90;
/** How long the fresh prompt waits before a `cd` types in. */
const CD_PAUSE_MS = 900;

/** The folder the init run starts in and the app it creates; the other runs happen inside that app. */
const PROJECTS = "~/projects";
const APP = "ai-token-aggregator";

export const isPrompt = (entry: TerminalEntry): entry is Prompt =>
	"kind" in entry;

export const isNote = (entry: TerminalEntry): entry is NoteRow =>
	"note" in entry;

/**
 * Splits `text` into lines of at most `width` characters like clack's `wrapAnsi(text, width, { hard: true })`:
 * at spaces where it can, mid-word where a word alone is too long.
 */
function wrap(text: string, width: number): string[] {
	const lines: string[] = [];
	let line = "";
	for (const word of text.split(" ")) {
		if (line !== "" && line.length + 1 + word.length > width) {
			lines.push(line);
			line = "";
		}
		let rest = line === "" ? word : `${line} ${word}`;
		while (rest.length > width) {
			lines.push(rest.slice(0, width));
			rest = rest.slice(width);
		}
		line = rest;
	}
	lines.push(line);
	return lines;
}

/** A note box laid out to `columns` like clack's `note`: the body wraps so the box is never wider than the terminal. */
export function noteLayout(
	{ title, body }: Note,
	columns: number,
): { inner: number; body: string[][] } {
	const lines = body.map((line) => wrap(line, Math.max(1, columns - 6)));
	// Clack's inner width: the widest line or the title, plus two spaces before the right edge.
	const inner =
		Math.max(title.length, ...lines.flat().map((line) => line.length)) + 2;
	return { inner, body: lines };
}

const promptMs = (prompt: Prompt): number =>
	PROMPT_OPEN_MS +
	(prompt.kind === "text"
		? prompt.value.length * TYPE_MS
		: (prompt.frames.length - 1) * PROMPT_STEP_MS) +
	PROMPT_SUBMIT_MS;

/** The list prompt's state `elapsed` ms after it opens; undefined once it is answered. */
export function promptFrame(
	prompt: ListPrompt,
	elapsed: number,
): PromptFrame | undefined {
	if (elapsed >= promptMs(prompt)) return undefined;
	const step = Math.floor((elapsed - PROMPT_OPEN_MS) / PROMPT_STEP_MS) + 1;
	return prompt.frames[Math.min(prompt.frames.length - 1, Math.max(0, step))];
}

/** How many characters of the text prompt's value are typed `elapsed` ms after it opens; undefined once it is answered. */
export function promptTyped(
	prompt: TextPrompt,
	elapsed: number,
): number | undefined {
	if (elapsed >= promptMs(prompt)) return undefined;
	return Math.min(
		prompt.value.length,
		Math.max(0, Math.floor((elapsed - PROMPT_OPEN_MS) / TYPE_MS) + 1),
	);
}

/** The options an open list shows, windowed like clack's `limitOptions`: a `...` row stands in for each hidden side. */
export interface OptionWindow {
	/** First and one past the last option shown. */
	from: number;
	to: number;
	above: boolean;
	below: boolean;
}

export function optionWindow(
	count: number,
	cursor: number,
	maxItems = Number.POSITIVE_INFINITY,
): OptionWindow {
	// Clack never windows below five rows; the `...` rows count toward the window.
	const size = Math.max(maxItems, 5);
	const first =
		cursor >= size - 3
			? Math.max(Math.min(cursor - size + 3, count - size), 0)
			: 0;
	const above = size < count && first > 0;
	const below = size < count && first + size < count;
	return {
		from: first + (above ? 1 : 0),
		to: Math.min(first + size, count) - (below ? 1 : 0),
		above,
		below,
	};
}

export function transcript(
	command: string,
	entries: readonly TerminalEntry[],
	{
		running = false,
		cwd = `${PROJECTS}/${APP}`,
		cd,
	}: { running?: boolean; cwd?: string; cd?: string } = {},
): Transcript {
	const shows: number[] = [];
	const settles: number[] = [];
	let at = START_MS + command.length * CHAR_MS + ENTER_MS;
	for (const entry of entries) {
		shows.push(at);
		if (isPrompt(entry)) {
			at += promptMs(entry);
		} else if (!isNote(entry) && entry.spin !== undefined) {
			at += SPIN_MS;
		}
		settles.push(at);
		at += LINE_MS;
	}
	const done = at;
	const changeDir: ChangeDir | undefined =
		cd === undefined || running
			? undefined
			: {
					dir: cd,
					start: done + CD_PAUSE_MS,
					enter: done + CD_PAUSE_MS + `cd ${cd}`.length * CHAR_MS + ENTER_MS,
				};
	const end = changeDir?.enter ?? done;
	return {
		command,
		entries,
		running,
		cwd,
		start: START_MS,
		shows,
		settles,
		done,
		cd: changeDir,
		end,
		total: end + HOLD_MS,
	};
}

export const intro = (text: string): TerminalLine => ({
	mark: ["dim", "┌"],
	text: `  ${text}`,
});
export const outro = (text: string): TerminalLine => ({
	mark: ["dim", "└"],
	text: `  ${text}`,
});
export const step = (text: string): TerminalLine => ({
	mark: ["green", "◇"],
	text: `  ${text}`,
});
const success = (text: string): TerminalLine => ({
	mark: ["green", "◆"],
	text: `  ${text}`,
});
export const info = (text: string): TerminalLine => ({
	mark: ["dim", "│"],
	text: `  ${text}`,
});
/** The first line of a CLI error: a red ■ and the message in red; the rest of the error follows as `info` rows. */
export const failure = (text: string): TerminalLine => ({
	mark: ["red", "■"],
	text: `  ${text}`,
	tone: "red",
});
// On a terminal clack's spinner resolves to a step line.
export const spinner = (label: string, done: string): TerminalLine => ({
	...step(done),
	spin: label,
});

/** The open prompt's states as the cursor walks one row at a time to each pick, toggling it on a multiselect. */
export function prompt(
	kind: ListPrompt["kind"],
	message: string,
	options: readonly string[],
	picked: readonly string[],
	maxItems?: number,
): ListPrompt {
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
	return { kind, message, options, picks, frames, maxItems };
}
const select = (
	message: string,
	options: readonly string[],
	pick: string,
	maxItems?: number,
) => prompt("select", message, options, [pick], maxItems);

/** A line create-hono prints itself while init runs it, outside clack's gutter. U+2713, not the emoji-prone U+2714. */
const created = (text: string): TerminalLine => ({
	mark: ["green", "✓"],
	text: ` ${text}`,
});

/** The frameworks init offers for a new app, in the CLI's FRAMEWORK_LABELS order; it doesn't create Remix apps. */
const NEW_APP_FRAMEWORKS = [
	"Next.js",
	"Nuxt",
	"SvelteKit",
	"Astro",
	"React Router",
	"SolidStart",
	"TanStack Start",
	"Waku",
	"Express",
	"Hono",
	"Elysia",
	"Nitro",
	"Node.js",
	"Bun",
];

/** Clack's note box, one entry per row so the rows print one after another like the other lines. */
function note(title: string, body: readonly string[]): NoteRow[] {
	const box: Note = { title, body };
	return [
		{ note: box, part: "top" },
		{ note: box, part: "pad" },
		...body.map((_, at): NoteRow => ({ note: box, part: at })),
		{ note: box, part: "pad" },
		{ note: box, part: "bottom" },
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
	init: transcript(
		"npx @senly/cli init",
		[
			intro("Set up Senly billing"),
			select(
				"Which framework do you want to start with?",
				NEW_APP_FRAMEWORKS,
				"Hono",
				7,
			),
			{
				kind: "text",
				message: "Project name",
				placeholder: "my-app",
				value: APP,
			},
			select(
				"Which package manager do you use?",
				["npm", "pnpm", "yarn", "bun"],
				"bun",
			),
			info(`Running bun create hono@latest ${APP}`),
			created(`Using target directory … ${APP}`),
			created("Which template do you want to use? bun"),
			created("Cloning the template"),
			...note("Detected", [
				"Framework        Hono",
				"Language         TypeScript",
				"Database         not detected",
				"Redis client     not detected",
				"Agent files      not detected",
			]),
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
			...note("Next", [`cd ${APP}   Go to your new app`]),
			outro(`Billing is mounted at /api/billing. Next: cd ${APP}`),
		],
		{ cwd: PROJECTS, cd: APP },
	),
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
		spinner("Checking your setup", "Ran 9 checks"),
		success("Runtime: Node 26.8.1"),
		success("Config: Loaded src/billing.ts"),
		success("Webhook secret: SENLY_WEBHOOK_SECRET is set"),
		success("Database: Connected (postgres)"),
		success("Redis: ioredis keys are set"),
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
		{ running: true },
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
