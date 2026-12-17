import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import {
	diffSchema,
	generateSQL,
	generateTriggers,
	introspect,
	requiredSessionSQL,
	type LiveSchema,
	type MigrationPlan,
	type SchemaIR,
} from "@senly/schema/engine";

import {
	failure,
	info,
	intro,
	outro,
	prompt,
	spinner,
	step,
	transcript,
	type TerminalEntry,
	type TerminalLine,
} from "../src/components/landing/cli-transcripts";
import {
	beforeDueDates,
	firstRelease,
	withoutPhone,
} from "../src/components/schema/media/sample-history";
import { schema } from "../src/components/schema/media/sample-schema";

const OUT_FILE = join(
	process.cwd(),
	"src/components/schema/media/generated-runs.json",
);

const CACHE_VERSION = "v2";

function computeFingerprint(): string {
	const hash = createHash("sha256").update(CACHE_VERSION);
	const files = [
		join(process.cwd(), "src/components/schema/media/sample-schema.ts"),
		join(process.cwd(), "src/components/schema/media/sample-history.ts"),
		join(process.cwd(), "../../packages/schema/dist/engine/index.js"),
	];
	for (const file of files) {
		try {
			const st = statSync(file);
			hash.update(`${file}:${st.size}:${Math.trunc(st.mtimeMs)}\n`);
		} catch {
			hash.update(`${file}:missing\n`);
		}
	}
	return hash.digest("hex").slice(0, 16);
}

const fingerprint = computeFingerprint();
if (existsSync(OUT_FILE)) {
	try {
		// SAFETY: generated-runs.json is written exclusively by this generator script.
		const existing = JSON.parse(readFileSync(OUT_FILE, "utf8")) as {
			fingerprint?: string;
		};
		if (existing.fingerprint === fingerprint) {
			process.exit(0);
		}
	} catch {}
}

function databaseSQL(target: SchemaIR): string[] {
	const session = requiredSessionSQL("postgres");
	return [
		...generateSQL({ dialect: "postgres", schema: target }).sql,
		...generateTriggers({ dialect: "postgres", schema: target }).sql.filter(
			(sql) => !session.includes(sql),
		),
	];
}

async function resetDatabase(db: PGlite, target: SchemaIR) {
	await db.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
	for (const sql of databaseSQL(target)) await db.exec(sql);
	return (): Promise<LiveSchema> =>
		introspect({
			dialect: "postgres",
			query: (sql, params) => db.query(sql, params),
		});
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

const countChanges = (plan: MigrationPlan): number => {
	const changes = plan.statements.filter(
		(statement) => statement.kind !== "registry",
	).length;
	return changes === plan.statements.length ? changes : changes + 1;
};

function planEntries(plan: MigrationPlan): TerminalLine[] {
	const onTables = plan.statements.filter(
		(statement) => statement.kind !== "registry",
	);
	const groups = new Map<string, string[]>();
	for (const statement of onTables) {
		groups.set(statement.table, [
			...(groups.get(statement.table) ?? []),
			...statement.sql.split("\n").map((line) => `  ${line}`),
		]);
	}
	return [
		step(
			`${count(countChanges(plan), "change")}${groups.size > 0 ? ` across ${count(groups.size, "table")}` : ""}`,
		),
		...[...groups].flatMap(([table, lines]) => [
			info(table || "shared types"),
			...lines.map(info),
		]),
		...(onTables.length < plan.statements.length
			? [info("Record Senly's tables in senly_tables")]
			: []),
	];
}

const MIGRATE_INTRO: readonly TerminalEntry[] = [
	intro("Migrate the database"),
	spinner("Reading the database", "Read the database"),
];

const db = await PGlite.create();
try {
	const readBefore = await resetDatabase(db, beforeDueDates);
	const live = await readBefore();
	const dryRun = diffSchema({ schema, live, dialect: "postgres" });
	const dropped = diffSchema({
		schema: withoutPhone,
		live,
		dialect: "postgres",
	});
	const accepted = diffSchema({
		schema: withoutPhone,
		live,
		dialect: "postgres",
		acceptDataLoss: true,
	});
	if (dryRun.refusals.length > 0 || dryRun.upToDate)
		throw new Error("The dry run should plan changes without refusals.");
	if (dropped.refusals.length === 0 || accepted.refusals.length > 0)
		throw new Error(
			"Dropping phone should be refused until data loss is accepted.",
		);
	const what = dropped.refusals
		.map(({ table, column }) => (column ? `${table}.${column}` : table))
		.join(", ");

	const migrations = [
		{
			command: "npx @senlys/cli@next migrate --dry-run",
			transcript: transcript("npx @senlys/cli@next migrate --dry-run", [
				...MIGRATE_INTRO,
				...planEntries(dryRun),
				outro("Dry run: nothing was changed."),
			]),
		},
		{
			command: "npx @senlys/cli@next migrate",
			transcript: transcript("npx @senlys/cli@next migrate", [
				...MIGRATE_INTRO,
				step("Held back"),
				...dropped.refusals.map(({ table, column, reason }) =>
					info(`${column ? `${table}.${column}` : table}: ${reason}`),
				),
				failure("The migration would delete or rewrite existing data"),
				info(
					`${dropped.refusals.length === 1 ? "This change" : "These changes"} can lose data: ${what}. Nothing was changed.`,
				),
				info("fix: npx @senlys/cli@next migrate --accept-data-loss"),
			]),
		},
	];

	const readFirst = await resetDatabase(db, firstRelease);
	const plan = diffSchema({
		schema,
		live: await readFirst(),
		dialect: "postgres",
	});
	if (plan.refusals.length > 0 || plan.upToDate)
		throw new Error("The first release should migrate without refusals.");
	for (const sql of [...plan.session, ...plan.statements.map((s) => s.sql)])
		await db.exec(sql);
	if (
		!diffSchema({ schema, live: await readFirst(), dialect: "postgres" })
			.upToDate
	)
		throw new Error("The applied plan should leave the database up to date.");
	const changes = count(countChanges(plan), "change");

	const liveDiff = {
		command: "npx @senlys/cli@next migrate",
		transcript: transcript("npx @senlys/cli@next migrate", [
			...MIGRATE_INTRO,
			...planEntries(plan),
			prompt("confirm", `Apply ${changes}?`, ["Yes", "No"], ["Yes"]),
			spinner(`Applying ${changes}`, `${changes} applied`),
			outro("Database updated"),
		]),
	};

	writeFileSync(
		OUT_FILE,
		JSON.stringify({ fingerprint, migrations, liveDiff }),
		"utf8",
	);
	console.log("Generated schema migration transcripts.");
} finally {
	await db.close();
}
