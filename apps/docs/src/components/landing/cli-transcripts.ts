export type Tone = "dim" | "green" | "yellow" | "red";

export type Mark = readonly [Tone, string];

export interface TerminalLine {
	mark: Mark;
	text: string;
	tone?: Tone;
	spin?: string;
}

export interface PromptFrame {
	cursor: number;
	checked: readonly number[];
}

export interface ListPrompt {
	kind: "select" | "multiselect" | "confirm";
	message: string;
	options: readonly string[];
	picks: readonly number[];
	frames: readonly PromptFrame[];
	maxItems?: number;
}

export interface TextPrompt {
	kind: "text";
	message: string;
	placeholder: string;
	value: string;
}

export type Prompt = ListPrompt | TextPrompt;

export interface Note {
	title: string;
	body: readonly string[];
}

export interface NoteRow {
	note: Note;
	part: "top" | "pad" | "bottom" | number;
}

export type TerminalEntry = TerminalLine | Prompt | NoteRow;

export interface ChangeDir {
	dir: string;
	start: number;
	enter: number;
}

export interface Transcript {
	command: string;
	entries: readonly TerminalEntry[];
	running: boolean;
	cwd: string;
	start: number;
	shows: readonly number[];
	settles: readonly number[];
	done: number;
	cd?: ChangeDir;
	end: number;
	total: number;
}

const START_MS = 400;
export const CHAR_MS = 32;
const ENTER_MS = 350;
const LINE_MS = 110;
const SPIN_MS = 900;
const HOLD_MS = 3200;
export const SPIN_FRAME_MS = 80;
const PROMPT_OPEN_MS = 600;
const PROMPT_STEP_MS = 250;
const PROMPT_SUBMIT_MS = 450;
const TYPE_MS = 90;
const CD_PAUSE_MS = 900;

const PROJECTS = "~/projects";
const APP = "acme-billing";

export const isPrompt = (entry: TerminalEntry): entry is Prompt =>
	"kind" in entry;

export const isNote = (entry: TerminalEntry): entry is NoteRow =>
	"note" in entry;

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

export interface NoteLayout {
	inner: number;
	body: string[][];
}

export function noteLayout({ title, body }: Note, columns: number): NoteLayout {
	const lines = body.map((line) => wrap(line, Math.max(1, columns - 6)));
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

export function promptFrame(
	prompt: ListPrompt,
	elapsed: number,
): PromptFrame | undefined {
	if (elapsed >= promptMs(prompt)) return undefined;
	const step = Math.floor((elapsed - PROMPT_OPEN_MS) / PROMPT_STEP_MS) + 1;
	return prompt.frames[Math.min(prompt.frames.length - 1, Math.max(0, step))];
}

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

export interface OptionWindow {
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
export const failure = (text: string): TerminalLine => ({
	mark: ["red", "■"],
	text: `  ${text}`,
	tone: "red",
});
export const spinner = (label: string, done: string): TerminalLine => ({
	...step(done),
	spin: label,
});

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

const created = (text: string): TerminalLine => ({
	mark: ["green", "✓"],
	text: ` ${text}`,
});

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
		"npx @senlys/cli@next init",
		[
			intro("Set up Senly billing"),
			select("Framework for the new app", NEW_APP_FRAMEWORKS, "Hono", 7),
			{
				kind: "text",
				message: "Project name",
				placeholder: "my-app",
				value: APP,
			},
			select("Package manager", ["npm", "pnpm", "yarn", "bun"], "bun"),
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
				"Coding agents",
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
				"bun add @senlys/core@next @senlys/schema@next @senlys/redis@next ioredis pg",
				"Installed 5 packages with bun",
			),
			spinner("Applying 429 changes", "429 changes applied"),
			...note("Next", [`cd ${APP}   Go to the new app`]),
			outro(`Billing is mounted at /api/billing. Next: cd ${APP}`),
		],
		{ cwd: PROJECTS, cd: APP },
	),
	migrate: transcript("npx @senlys/cli@next migrate --yes", [
		intro("Migrate the database"),
		spinner("Reading the database", "Read the database"),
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
	doctor: transcript("npx @senlys/cli@next doctor", [
		intro("Senly doctor"),
		spinner("Checking the setup", "Ran 10 checks"),
		success("Runtime: Node 26.8.1"),
		success("Config: Loaded src/billing.ts"),
		success("Instance secret: SENLY_SECRET is set"),
		success("Database: Connected (postgres)"),
		success("Redis: ioredis keys are set"),
		success("Schema: Schema is up to date"),
		success(
			"Endpoint secrets: Secrets of 2 endpoints open with the instance secret",
		),
		success("Provider keys: Provider keys are set"),
		success("Tunnel: Tunnel keys are set"),
		{
			mark: ["yellow", "▲"],
			text: "  Routes: Couldn't tell where the app is running: The billing config has no baseURL and SENLY_URL isn't set.",
		},
		info(
			"fix: set baseURL in the billing file, or add SENLY_URL=http://localhost:3000 to .env",
		),
		outro("1 warning"),
	]),
	listen: transcript(
		"npx @senlys/cli@next listen",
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
	ai: transcript(`npx @senlys/cli@next ai "add a Pro plan"`, [
		intro("Hand a task to a coding agent"),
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
