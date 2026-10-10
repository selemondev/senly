import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
	cp,
	mkdir,
	mkdtemp,
	open,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { type AddressInfo, createServer as createTcpServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { PGlite } from "@electric-sql/pglite";
import type {
	CustomerListResponse,
	CustomerResponse,
	PaymentIntentResponse,
} from "@senly/core/schemas";

import type { TunnelStatus } from "../../../../../../packages/cli/src/core/dev-app";
import { EXIT } from "../../../../../../packages/cli/src/core/errors";
import type {
	TunnelEventData,
	TunnelEventType,
} from "../../../../../../packages/senly/dist/plugins/tunnel/events";
import {
	failure,
	info,
	intro,
	outro,
	spinner,
	step,
	transcript,
	type NoteRow,
	type TerminalEntry,
	type TerminalLine,
	type Transcript,
} from "../../landing/cli-transcripts";

export { EXIT };

/** One `--json` run: the command as typed, its stdout and its exit code. */
export type JsonRun = { command: string; stdout: string; exitCode: number };

export type CliCaptures = {
	init: Transcript;
	/** Preview (`--dry-run`), data-loss refusal, name-clash refusal, then the apply; preview and apply add one missing table. */
	migrate: Transcript[];
	generate: Transcript;
	doctor: Transcript;
	trigger: Transcript;
	listen: Transcript;
	agents: Transcript;
	ai: Transcript;
	/** agents (exit 0), CONFIRM_REQUIRED (exit 3), DATA_LOSS_REFUSED (exit 3), APP_UNREACHABLE (exit 1). */
	json: JsonRun[];
	/** The files `init` wrote in the scratch app (billing file, .env, agent rules), read before it is deleted. */
	initFiles: { name: string; code: string }[];
};

const NPX = "npx @senly/cli";
const APP = "ai-token-aggregator";
/** The phone trigger sends the prompt to; any 07XXXXXXXX number reads the same. */
const PHONE = "0712345678";
const TUNNEL_HOST = "billing-dev.example.com";
const RUN_TIMEOUT_MS = 60_000;
/** Where doctor and `listen --json` look for the app; nothing may listen there, so both fail to connect. */
const CLOSED_PORT = 3939;

/** The worktree root: the nearest folder above the working directory that holds the CLI's source. */
function repoRoot(): string {
	for (let dir = process.cwd(); ; dir = dirname(dir)) {
		if (existsSync(join(dir, "packages/cli/src/cli.ts"))) return dir;
		if (dirname(dir) === dir)
			throw new Error(
				`captureCli: no packages/cli/src/cli.ts above ${process.cwd()}`,
			);
	}
}

/** An app the way `npm create hono` leaves it, already using Postgres and ioredis, before init runs. */
const STARTER_APP = {
	"package.json": `${JSON.stringify(
		{
			name: APP,
			type: "module",
			scripts: { dev: "tsx watch src/index.ts" },
			dependencies: {
				"@hono/node-server": "^1.19.0",
				hono: "^4.9.0",
				ioredis: "^5.8.0",
				pg: "^8.16.0",
			},
			devDependencies: { tsx: "^4.20.0", typescript: "^5.9.0" },
		},
		null,
		2,
	)}\n`,
	"package-lock.json": "{}\n",
	"tsconfig.json": `{\n  "compilerOptions": {\n    "strict": true\n  }\n}\n`,
	"src/index.ts": `import { serve } from '@hono/node-server'
import { Hono } from 'hono'

const app = new Hono()

app.get('/', (c) => {
  return c.text('Hello Hono!')
})

serve({ fetch: app.fetch, port: 3000 })
`,
};

// The billing file's `new Pool()` opens PGlite in the folder CAPTURE_PGDATA names, or in memory when it is unset.
const PG_POOL = `import { PGlite } from "@electric-sql/pglite";

export class Pool {
	#db = new PGlite(process.env.CAPTURE_PGDATA);
	query(sql, params) {
		return this.#db.query(sql, params);
	}
	async connect() {
		return { query: (sql, params) => this.#db.query(sql, params), release() {} };
	}
	end() {
		return this.#db.close();
	}
}

export default { Pool };
`;

/** The packages the billing file imports, linked from the docs app's own installs. */
const LINKED = [
	"@senly/core",
	"@senly/redis",
	"ioredis",
	"hono",
	"@electric-sql/pglite",
];

interface Run {
	output: string;
	exitCode: number;
}

interface Scratch {
	root: string;
	cli: string;
	app: string;
	logs: string;
	env: NodeJS.ProcessEnv;
	next: number;
}

/** Runs a command to completion; `merge` sends stderr to the same file as stdout so the lines keep their order. */
async function exec(
	command: string,
	args: string[],
	opts: {
		cwd: string;
		env: NodeJS.ProcessEnv;
		log: string;
		merge: boolean;
	},
): Promise<Run> {
	const out = await open(opts.log, "w");
	const err = opts.merge ? out : await open(`${opts.log}.err`, "w");
	try {
		const child = spawn(command, args, {
			cwd: opts.cwd,
			env: opts.env,
			stdio: ["ignore", out.fd, err.fd],
		});
		const exitCode = await new Promise<number>((done, fail) => {
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
				fail(new Error(`captureCli: ${command} ${args.join(" ")} timed out`));
			}, RUN_TIMEOUT_MS);
			child.on("error", fail);
			child.on("close", (code) => {
				clearTimeout(timer);
				done(code ?? -1);
			});
		});
		return { output: await readFile(opts.log, "utf8"), exitCode };
	} finally {
		await out.close();
		if (err !== out) await err.close();
	}
}

/** Runs `npx @senly/cli <args>` as the built CLI under Node, in the scratch app unless `cwd` names another. */
function cli(
	scratch: Scratch,
	args: string[],
	opts: {
		pgdata?: string;
		env?: NodeJS.ProcessEnv;
		json?: boolean;
		cwd?: string;
	} = {},
): Promise<Run> {
	const env: NodeJS.ProcessEnv = { ...scratch.env, ...opts.env };
	if (opts.pgdata !== undefined) env.CAPTURE_PGDATA = opts.pgdata;
	return exec("node", [scratch.cli, ...args], {
		cwd: opts.cwd ?? scratch.app,
		env,
		log: join(scratch.logs, `${scratch.next++}.log`),
		merge: opts.json !== true,
	});
}

/**
 * Turns the CLI's plain (non-terminal) clack output into transcript entries, line for line. Spinners print their start
 * and stop as two lines without a terminal; on one they resolve to a single step, so each pair becomes a spinner.
 */
export function toEntries(raw: string, exitCode: number): TerminalEntry[] {
	const lines = stripVTControlCharacters(raw).replace(/\n+$/, "").split("\n");
	// A command that fails prints its error last, after any outro it never reached; that error's message is red.
	const lastError = lines.findLastIndex((line) => line.startsWith("■"));
	const fatal =
		exitCode !== 0 &&
		lastError >= 0 &&
		!lines.slice(lastError).some((line) => line.startsWith("└"));
	const entries: TerminalEntry[] = [];
	for (let at = 0; at < lines.length; at++) {
		const line = lines[at] ?? "";
		const mark = line.slice(0, 1);
		const text = line.slice(3);
		const noteTitle = /^◇ {2}(.*?) ─+╮$/.exec(line);
		if (noteTitle) {
			const end = lines.findIndex(
				(row, index) => index > at && /^├─+╯$/.test(row),
			);
			if (end < 0) throw new Error(`captureCli: unclosed note at "${line}"`);
			// The rows between the borders: a padding row, the body, a padding row.
			const body = lines
				.slice(at + 2, end - 1)
				.map((row) => row.slice(3, -1).trimEnd());
			const note = { title: noteTitle[1] ?? "", body };
			entries.push(
				{ note, part: "top" },
				{ note, part: "pad" },
				...body.map((_, index): NoteRow => ({ note, part: index })),
				{ note, part: "pad" },
				{ note, part: "bottom" },
			);
			at = end;
			continue;
		}
		switch (mark) {
			case "┌":
				entries.push(intro(text));
				break;
			case "└":
				entries.push(outro(text));
				break;
			case "│":
				entries.push(
					line === "│" ? { mark: ["dim", "│"], text: "" } : info(text),
				);
				break;
			case "◇": {
				const done = lines[at + 2];
				if (lines[at + 1] === "│" && done?.startsWith("◆")) {
					entries.push(spinner(text, done.slice(3)));
					at += 2;
				} else {
					entries.push(step(text));
				}
				break;
			}
			case "◆":
				entries.push({ mark: ["green", "◆"], text: `  ${text}` });
				break;
			case "▲":
				entries.push({ mark: ["yellow", "▲"], text: `  ${text}` });
				break;
			case "■":
				entries.push(
					fatal && at === lastError
						? failure(text)
						: { mark: ["red", "■"], text: `  ${text}` },
				);
				break;
			default:
				throw new Error(`captureCli: unexpected CLI output line "${line}"`);
		}
	}
	return entries;
}

/** Fails the build when a run ends unlike the story it tells, so a changed CLI can't ship a half-run terminal. */
function expectExit(run: Run, exitCode: number, command: string): Run {
	if (run.exitCode !== exitCode)
		throw new Error(
			`captureCli: ${command} exited ${run.exitCode}, expected ${exitCode}\n${run.output}`,
		);
	return run;
}

const captured = (command: string, run: Run, exitCode: number): Transcript =>
	transcript(
		`${NPX} ${command}`,
		toEntries(expectExit(run, exitCode, command).output, run.exitCode),
	);

/** Opens a PGlite folder, runs `sql`, and closes it so a CLI process can open it next. */
async function alter(dir: string, sql: string): Promise<void> {
	const db = new PGlite(dir);
	try {
		await db.exec(sql);
	} finally {
		await db.close();
	}
}

/** A UUIDv7 for `ms`, the form Senly's public ids carry after their prefix. */
function uuidv7(ms: number): string {
	const bytes = randomBytes(16);
	bytes.writeUIntBE(ms, 0, 6);
	bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
	bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
	const hex = bytes.toString("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** An M-Pesa receipt number: ten upper-case letters and digits. */
function receipt(): string {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789";
	return [...randomBytes(10)]
		.map((byte) => alphabet[byte % alphabet.length])
		.join("");
}

/**
 * Answers the routes `trigger` and `listen` call on a running app with the shapes Senly's API returns, so both commands
 * run for real without a payment sandbox or a tunnel. One test payment flows through: trigger creates and confirms it,
 * and listen streams its callback and success.
 */
async function startStandInApp(): Promise<{ url: string; server: Server }> {
	const now = Date.now();
	const seconds = (ms: number) => Math.floor(ms / 1000);
	const customer: CustomerResponse = {
		id: `cus_${uuidv7(now - 86_400_000)}`,
		object: "customer",
		phone_number: null,
		first_name: "Senly",
		last_name: "Test",
		email: "senly-cli-trigger@example.com",
		external_id: "senly-cli-trigger",
		default_payment_method: null,
		deleted: false,
		deleted_at: null,
		metadata: {},
		created_at: seconds(now - 86_400_000),
		updated_at: null,
	};
	const created = now - 14_200;
	// SAFETY: "KES" is the value of Senly's Currency.KES (packages/shared/src/constants.ts:7); the docs app doesn't
	// depend on @senly/shared to name the member.
	const kes = "KES" as PaymentIntentResponse["currency"];
	// SAFETY: the values of PaymentIntentStatus.REQUIRES_CONFIRMATION and .PROCESSING (constants.ts:277-278).
	const [requiresConfirmation, processing] = [
		"REQUIRES_CONFIRMATION",
		"PROCESSING",
	] as [PaymentIntentResponse["status"], PaymentIntentResponse["status"]];
	const intent: PaymentIntentResponse = {
		id: `pi_${uuidv7(created)}`,
		object: "payment_intent",
		amount: 100,
		currency: kes,
		customer_id: customer.id,
		phone_number: `+254${PHONE.slice(1)}`,
		provider: "DARAJA",
		status: requiresConfirmation,
		provider_transaction_id: null,
		provider_metadata: null,
		idempotency_key: null,
		description: "Test payment.succeeded from npx @senly/cli trigger",
		subscription_id: null,
		invoice_id: null,
		last_error: null,
		metadata: {},
		created_at: seconds(created),
		updated_at: null,
		completed_at: null,
		canceled_at: null,
	};
	const customers: CustomerListResponse = {
		object: "list",
		data: [customer],
		has_more: false,
		url: "/api/billing/customers",
	};
	const status: TunnelStatus = {
		state: "connected",
		url: `https://${TUNNEL_HOST}`,
		tunnelId: uuidv7(now - 60_000),
		hostname: TUNNEL_HOST,
	};
	const events: [TunnelEventType, TunnelEventData][] = [
		[
			"tunnel.connected",
			{ id: uuidv7(now), at: new Date(now).toISOString(), url: status.url },
		],
		[
			"payment.callback_received",
			{ id: uuidv7(now), at: new Date(now).toISOString(), latencyMs: 85 },
		],
		[
			"payment.succeeded",
			{
				id: uuidv7(now),
				at: new Date(now).toISOString(),
				amount: intent.amount,
				currency: intent.currency,
				reference: receipt(),
				latencyMs: now - created,
			},
		],
	];

	const server = createServer((request, response) => {
		const path = new URL(request.url ?? "/", "http://localhost").pathname;
		const send = (
			body: TunnelStatus | CustomerListResponse | PaymentIntentResponse,
		) => {
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify(body));
		};
		if (path === "/api/billing/tunnel/status") return send(status);
		if (path === "/api/billing/customers") return send(customers);
		if (path === "/api/billing/payment_intents") return send(intent);
		if (path === `/api/billing/payment_intents/${intent.id}/confirm`)
			return send({ ...intent, status: processing });
		if (path === "/api/billing/tunnel/events") {
			response.writeHead(200, { "content-type": "text/event-stream" });
			for (const [type, data] of events)
				response.write(
					`id: ${data.id}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`,
				);
			return;
		}
		response.writeHead(404, { "content-type": "application/json" });
		response.end(JSON.stringify({ error: { message: `No route ${path}` } }));
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	// SAFETY: a server listening on a TCP port reports an AddressInfo, never a pipe path or null.
	const { port } = server.address() as AddressInfo;
	return { url: `http://127.0.0.1:${port}`, server };
}

/** Binds `port` on every local address and closes it again; resolves the port it got, or undefined when it's taken. */
function claimAndRelease(port: number): Promise<number | undefined> {
	return new Promise((done) => {
		const probe = createTcpServer();
		probe.once("error", () => done(undefined));
		probe.listen(port, () => {
			// SAFETY: a server listening on a TCP port reports an AddressInfo, never a pipe path or null.
			const { port: bound } = probe.address() as AddressInfo;
			probe.close(() => done(bound));
		});
	});
}

/**
 * The app URL doctor and `listen --json` get instead of the .env's localhost:3000, so a server on this machine's port
 * 3000 can't answer them. CLOSED_PORT keeps the page the same from build to build; when something holds it, any
 * port the system hands out and takes back does the same job.
 */
async function closedAppUrl(): Promise<string> {
	const port =
		(await claimAndRelease(CLOSED_PORT)) ?? (await claimAndRelease(0));
	if (port === undefined)
		throw new Error(
			`captureCli: couldn't find a free local port for the unreachable app URL (tried ${CLOSED_PORT}, then any)`,
		);
	return `http://localhost:${port}`;
}

/** Runs `listen` until it has printed every event the stand-in app streams, then stops it with Ctrl+C. */
async function listen(scratch: Scratch, appUrl: string): Promise<Run> {
	const child = spawn("node", [scratch.cli, "listen"], {
		cwd: scratch.app,
		env: { ...scratch.env, SENLY_URL: appUrl },
		stdio: ["ignore", "pipe", "pipe"],
	});
	let output = "";
	const collect = (chunk: Buffer) => {
		output += chunk.toString();
		if (output.includes("payment.succeeded") && !child.killed)
			child.kill("SIGINT");
	};
	child.stdout.on("data", collect);
	child.stderr.on("data", collect);
	const exitCode = await new Promise<number>((done, fail) => {
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			fail(new Error("captureCli: listen timed out"));
		}, RUN_TIMEOUT_MS);
		child.on("error", fail);
		child.on("close", (code) => {
			clearTimeout(timer);
			done(code ?? -1);
		});
	});
	return { output, exitCode };
}

/**
 * `ai` needs a coding agent, git and a type checker, so its lines come from the CLI's source instead of a run:
 * packages/cli/src/commands/ai.ts (intro 420, steps 464/475/484/495, note 382, results 490/496/499/506, outro 538).
 * The checks are the captured doctor run's lines in its order; the two it failed or warned on show their pass messages
 * from packages/cli/src/commands/doctor.ts:184 and :343 instead, and their fix lines go.
 */
function composeAi(doctor: Transcript, appUrl: string): Transcript {
	const agent = "Claude Code"; // AGENT_LABELS.claude, packages/cli/src/commands/agents/targets.ts:22
	const changes = [
		" src/billing.ts | 14 ++++++++++++++",
		" 1 file changed, 14 insertions(+)",
	];
	const success = (text: string): TerminalLine => ({
		mark: ["green", "◆"],
		text: `  ${text}`,
	});
	const lines = doctor.entries.filter(
		(entry): entry is TerminalLine => "mark" in entry,
	);
	const checks = lines
		.slice(lines.findIndex((line) => line.spin !== undefined) + 1, -1)
		.flatMap((line): TerminalLine[] => {
			if (line.text.startsWith("  fix: ")) return [];
			if (line.mark[1] === "◆" || line.mark[1] === "│") return [line];
			const title = line.text.trim().split(": ")[0] ?? "";
			const message =
				title === "Provider keys"
					? "Provider keys are set"
					: title === "Routes"
						? `Mounted at ${appUrl}/api/billing`
						: undefined;
			if (message === undefined)
				throw new Error(`captureCli: no passing ${title} check to show`);
			return [success(`${title}: ${message}`)];
		});
	const changesNote = { title: "Changes", body: changes };
	const blank: TerminalLine = { mark: ["dim", "│"], text: "" };
	return transcript(`${NPX} ai "add a yearly plan"`, [
		intro("Hand a task to your coding agent"),
		blank,
		step(`${agent} is working`),
		blank,
		{ note: changesNote, part: "top" },
		{ note: changesNote, part: "pad" },
		...changes.map((_, index): NoteRow => ({ note: changesNote, part: index })),
		{ note: changesNote, part: "pad" },
		{ note: changesNote, part: "bottom" },
		blank,
		step("Checks"),
		...checks,
		step("Type check"),
		blank,
		success("Types check"),
		blank,
		step("Summary"),
		blank,
		success(`${agent} finished`),
		info(changes[1]?.trim() ?? ""),
		blank,
		success("Doctor checks pass"),
		blank,
		outro(`${agent} finished and the checks pass`),
	]);
}

async function capture(): Promise<CliCaptures> {
	const repo = repoRoot();
	const docsModules = join(repo, "apps/docs/node_modules");
	const cacheDir = join(homedir(), ".cache");
	await mkdir(cacheDir, { recursive: true });
	const root = await mkdtemp(join(cacheDir, "senly-cli-capture-"));
	const scratch: Scratch = {
		root,
		cli: join(root, "cli/dist/cli.js"),
		app: join(root, APP),
		logs: join(root, "logs"),
		// Only what Node needs: no secrets, database URLs or colour settings from this machine reach the CLI. The user
		// agent makes fixes read `npx @senly/cli ...`, as they do for someone who ran the CLI with npx.
		env: {
			PATH: process.env.PATH,
			HOME: process.env.HOME,
			npm_config_user_agent: "npm/11.6.2 node/v24.11.0 linux x64",
		},
		next: 0,
	};
	const server = await startStandInApp();
	try {
		await mkdir(scratch.logs);
		// The CLI as published: bundled for Node into dist/, with its skills and dependencies beside it.
		const build = await exec(
			"bun",
			[
				"build",
				join(repo, "packages/cli/src/cli.ts"),
				"--target",
				"node",
				"--format",
				"esm",
				"--packages",
				"external",
				"--outdir",
				join(root, "cli/dist"),
			],
			{
				cwd: repo,
				// The docs build runs with NODE_ENV=production, which bun would inline and which makes trigger refuse to run.
				env: { ...process.env, NODE_ENV: undefined },
				log: join(scratch.logs, "build.log"),
				merge: true,
			},
		);
		expectExit(build, 0, "bun build");
		for (const entry of ["node_modules", "skills"])
			await symlink(
				join(repo, "packages/cli", entry),
				join(root, "cli", entry),
			);

		for (const [path, content] of Object.entries(STARTER_APP)) {
			await mkdir(dirname(join(scratch.app, path)), { recursive: true });
			await writeFile(join(scratch.app, path), content);
		}
		// A copy without init's agent files, so `agents --json` writes, and lists, a rule file for every agent it names.
		const fresh = join(root, "fresh", APP);
		await cp(scratch.app, fresh, { recursive: true });
		const init = expectExit(
			await cli(scratch, [
				"init",
				"--agents",
				"claude",
				"--no-install",
				"--yes",
			]),
			0,
			"init",
		);
		const initFiles = await Promise.all(
			["src/billing.ts", ".env", "CLAUDE.md"].map(async (name) => ({
				name,
				code: await readFile(join(scratch.app, name), "utf8"),
			})),
		);

		const modules = join(scratch.app, "node_modules");
		for (const name of LINKED) {
			await mkdir(dirname(join(modules, name)), { recursive: true });
			await symlink(
				await realpath(join(docsModules, name)),
				join(modules, name),
			);
		}
		await mkdir(join(modules, "pg"));
		await writeFile(
			join(modules, "pg/package.json"),
			JSON.stringify({ name: "pg", type: "module", main: "index.js" }),
		);
		await writeFile(join(modules, "pg/index.js"), PG_POOL);

		const db = (name: string) => join(root, "db", name);
		await mkdir(join(root, "db"));
		const unreachableUrl = await closedAppUrl();
		// The first migration creates every table (429 changes, far too long to replay), so it only builds the database the
		// shown runs start from.
		const [setup, agents, trigger, listened, unreachable, agentsJson] =
			await Promise.all([
				cli(scratch, ["migrate", "--yes"], { pgdata: db("main") }),
				cli(scratch, ["agents", "--agent", "claude,codex", "--yes"]),
				cli(scratch, ["trigger", "payment.succeeded", "--phone", PHONE], {
					env: { SENLY_URL: server.url },
				}),
				listen(scratch, server.url),
				cli(scratch, ["listen", "--json"], {
					json: true,
					env: { SENLY_URL: unreachableUrl },
				}),
				cli(
					scratch,
					["agents", "--agent", "claude,codex,cursor", "--yes", "--json"],
					{ json: true, cwd: fresh },
				),
			]);
		expectExit(setup, EXIT.ok, "migrate --yes (setup)");

		// One database per run that changes or opens it, copied from the migrated one.
		await Promise.all([
			cp(db("main"), db("behind"), { recursive: true }),
			cp(db("main"), db("loss"), { recursive: true }),
			cp(db("main"), db("clash"), { recursive: true }),
		]);
		await Promise.all([
			// benefit_files has no dependants, so dropping it leaves a one-table gap to generate.
			alter(db("behind"), `drop table "benefit_files"`),
			alter(db("loss"), `alter table "products" alter column "name" type text`),
			// An index already holds the name the table needs.
			alter(
				db("clash"),
				`drop table "benefit_files"; create table "benefit_files_archive" ("id" uuid primary key); create index "benefit_files" on "benefit_files_archive" ("id");`,
			),
		]);
		await Promise.all(
			["preview", "apply", "confirm"].map((name) =>
				cp(db("behind"), db(`behind-${name}`), { recursive: true }),
			),
		);
		await cp(db("loss"), db("loss-json"), { recursive: true });
		const [
			doctor,
			preview,
			apply,
			generate,
			loss,
			clash,
			confirmJson,
			lossJson,
		] = await Promise.all([
			cli(scratch, ["doctor"], {
				pgdata: db("main"),
				env: { SENLY_URL: unreachableUrl },
			}),
			cli(scratch, ["migrate", "--dry-run"], { pgdata: db("behind-preview") }),
			cli(scratch, ["migrate", "--yes"], { pgdata: db("behind-apply") }),
			cli(scratch, ["generate", "--yes"], { pgdata: db("behind") }),
			cli(scratch, ["migrate", "--yes"], { pgdata: db("loss") }),
			cli(scratch, ["migrate", "--yes"], { pgdata: db("clash") }),
			cli(scratch, ["migrate", "--json"], {
				pgdata: db("behind-confirm"),
				json: true,
			}),
			cli(scratch, ["migrate", "--yes", "--json"], {
				pgdata: db("loss-json"),
				json: true,
			}),
		]);

		const doctorTranscript = captured("doctor", doctor, EXIT.failure);
		const jsonRun = (command: string, run: Run, exitCode: number): JsonRun => ({
			command: `${NPX} ${command}`,
			stdout: expectExit(run, exitCode, command).output,
			exitCode: run.exitCode,
		});
		return {
			init: captured("init --agents claude --no-install --yes", init, EXIT.ok),
			migrate: [
				captured("migrate --dry-run", preview, EXIT.ok),
				captured("migrate --yes", loss, EXIT.refused),
				captured("migrate --yes", clash, EXIT.refused),
				captured("migrate --yes", apply, EXIT.ok),
			],
			generate: captured("generate --yes", generate, EXIT.ok),
			doctor: doctorTranscript,
			trigger: captured(
				`trigger payment.succeeded --phone ${PHONE}`,
				trigger,
				EXIT.ok,
			),
			listen: captured("listen", listened, EXIT.ok),
			agents: captured("agents --agent claude,codex --yes", agents, EXIT.ok),
			ai: composeAi(doctorTranscript, unreachableUrl),
			json: [
				jsonRun(
					"agents --agent claude,codex,cursor --yes --json",
					agentsJson,
					EXIT.ok,
				),
				jsonRun("migrate --json", confirmJson, EXIT.refused),
				jsonRun("migrate --yes --json", lossJson, EXIT.refused),
				jsonRun("listen --json", unreachable, EXIT.failure),
			],
			initFiles,
		};
	} finally {
		server.server.close();
		await rm(root, { recursive: true, force: true });
	}
}

let cached: Promise<CliCaptures> | undefined;

/** Runs the real CLI once per process in a scratch app under ~/.cache and returns what it printed. */
export function captureCli(): Promise<CliCaptures> {
	cached ??= capture();
	return cached;
}
