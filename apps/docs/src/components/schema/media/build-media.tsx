import { PGlite } from "@electric-sql/pglite";
import {
	diffSchema,
	generateSQL,
	generateTriggers,
	introspect,
	requiredSessionSQL,
	type Dialect,
	type LiveSchema,
	type MigrationPlan,
	type SchemaIR,
} from "@senly/schema/engine";
import { highlight } from "fumadocs-core/highlight";
import { transformerTwoslash } from "fumadocs-twoslash";
import { Popup, PopupContent, PopupTrigger } from "fumadocs-twoslash/ui";
import type { ComponentProps, ReactNode } from "react";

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
} from "@/components/landing/cli-transcripts";
import { CodeWindow } from "@/components/landing/kit/code-window";
import { FrameDots } from "@/components/landing/kit/frame";
import {
	highlightCommand,
	terminalColors,
} from "@/components/landing/kit/highlight";

import { schema as withPlugin } from "./plugin-sample";
import pluginSource from "./plugin-sample.ts?raw";
import { beforeDueDates, firstRelease, withoutPhone } from "./sample-history";
import { schema } from "./sample-schema";
import schemaSource from "./sample-schema.ts?raw";
import { SessionTerminal, type SessionRun } from "./session-terminal";
import typedSource from "./typed-sample.ts?raw";

export interface SchemaMedia {
	databases: ReactNode;
	migrations: ReactNode;
	liveDiff: ReactNode;
	plugins: ReactNode;
	typedQueries: ReactNode;
}

const shown = (source: string): string =>
	source
		.split("\n")
		.filter((line) => !line.trimStart().startsWith("//"))
		.join("\n")
		.replaceAll("\t", "  ")
		.replaceAll('"./sample-schema"', '"./schema"')
		.trimEnd();

function databaseSQL(dialect: Dialect, target: SchemaIR): string[] {
	const session = requiredSessionSQL(dialect);
	return [
		...generateSQL({ dialect, schema: target }).sql,
		...generateTriggers({ dialect, schema: target }).sql.filter(
			(sql) => !session.includes(sql),
		),
	];
}

function pluginSQL(dialect: Dialect): string {
	const base = new Set(databaseSQL(dialect, schema));
	return databaseSQL(dialect, withPlugin)
		.filter((sql) => !base.has(sql) || sql.startsWith("delimiter "))
		.join("\n\n");
}

async function openDatabase(target: SchemaIR) {
	const db = await PGlite.create();
	for (const sql of databaseSQL("postgres", target)) await db.exec(sql);
	const read = (): Promise<LiveSchema> =>
		introspect({
			dialect: "postgres",
			query: (sql, params) => db.query(sql, params),
		});
	return { db, read };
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

const MIGRATE_INTRO = [
	intro("Migrate the database"),
	spinner("Reading the database", "Read the database"),
];

async function sessionRun(
	command: string,
	entries: readonly TerminalEntry[],
): Promise<SessionRun> {
	return {
		transcript: transcript(command, entries),
		tokens: await highlightCommand(command),
	};
}

async function safeMigrationRuns(): Promise<SessionRun[]> {
	const { db, read } = await openDatabase(beforeDueDates);
	try {
		const live = await read();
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
		return await Promise.all([
			sessionRun("npx @senly/cli migrate --dry-run", [
				...MIGRATE_INTRO,
				...planEntries(dryRun),
				outro("Dry run: nothing was changed."),
			]),
			sessionRun("npx @senly/cli migrate", [
				...MIGRATE_INTRO,
				step("Held back"),
				...dropped.refusals.map(({ table, column, reason }) =>
					info(`${column ? `${table}.${column}` : table}: ${reason}`),
				),
				failure("The migration would delete or rewrite existing data"),
				info(
					`${dropped.refusals.length === 1 ? "This change" : "These changes"} can lose data: ${what}. Nothing was changed.`,
				),
				info("fix: npx @senly/cli migrate --accept-data-loss"),
			]),
		]);
	} finally {
		await db.close();
	}
}

async function liveDiffRun(): Promise<SessionRun> {
	const { db, read } = await openDatabase(firstRelease);
	try {
		const plan = diffSchema({
			schema,
			live: await read(),
			dialect: "postgres",
		});
		if (plan.refusals.length > 0 || plan.upToDate)
			throw new Error("The first release should migrate without refusals.");
		for (const sql of [...plan.session, ...plan.statements.map((s) => s.sql)])
			await db.exec(sql);
		if (
			!diffSchema({ schema, live: await read(), dialect: "postgres" }).upToDate
		)
			throw new Error("The applied plan should leave the database up to date.");
		const changes = count(countChanges(plan), "change");
		return await sessionRun("npx @senly/cli migrate", [
			...MIGRATE_INTRO,
			...planEntries(plan),
			prompt("confirm", `Apply ${changes}?`, ["Yes", "No"], ["Yes"]),
			spinner(`Applying ${changes}`, `${changes} applied`),
			outro("Database updated"),
		]);
	} finally {
		await db.close();
	}
}

const processHoverInfo = (hover: string) =>
	hover.replace(/(: TableBuilder)<[\s\S]*>/, "$1<…>");

function DarkPopupContent(props: ComponentProps<typeof PopupContent>) {
	return <PopupContent {...props} className="dark" />;
}

async function typedQueriesWindow(): Promise<ReactNode> {
	const code = await highlight(shown(typedSource), {
		lang: "ts",
		theme: "github-dark",
		meta: { __raw: "twoslash" },
		// SAFETY: hast-to-jsx renders any tag name present in components; twoslash emits Popup, PopupContent and PopupTrigger tags that the intrinsic-only Components type omits.
		components: {
			Popup,
			PopupContent: DarkPopupContent,
			PopupTrigger,
		} as NonNullable<Parameters<typeof highlight>[1]["components"]>,
		transformers: [
			transformerTwoslash({
				twoslashOptions: { extraFiles: { "schema.ts": schemaSource } },
				rendererRich: { processHoverInfo },
			}),
			{
				pre(node) {
					delete node.properties.tabindex;
					delete node.properties.style;
				},
			},
		],
	});
	return (
		<div
			role="region"
			aria-label="Row types inferred from the invoices table"
			className="code-window overflow-hidden rounded-2xl border border-white/10 bg-[#16161a] text-[#e1e4e8] shadow-[0_24px_64px_-32px_rgb(0_0_0/0.25)]"
		>
			<div className="flex min-h-11 items-center gap-3 border-b border-white/10 pl-4 text-white/60">
				<FrameDots />
				<span className="truncate font-mono text-xs">types.ts</span>
			</div>
			<div
				tabIndex={0}
				aria-label="types.ts"
				className="code-window__panel scrollbar-subtle h-[min(70vh,30rem)] overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset [&_button:focus-visible]:rounded-sm [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-offset-1 [&_button:focus-visible]:outline-brand"
			>
				{code}
			</div>
		</div>
	);
}

async function build(): Promise<SchemaMedia> {
	const [colors, migrations, liveDiff, typedQueries] = await Promise.all([
		terminalColors(),
		safeMigrationRuns(),
		liveDiffRun(),
		typedQueriesWindow(),
	]);
	return {
		databases: (
			<div className="[&_.code-window]:shadow-[0_24px_64px_-32px_rgb(0_0_0/0.25)] [&_.code-window\_\_panel]:h-[min(70vh,30rem)] [&_.code-window\_\_panel]:max-h-none">
				<CodeWindow
					label="schema.ts and the SQL generated from it"
					files={[
						{ name: "schema.ts", code: shown(schemaSource) },
						{
							name: "postgres.sql",
							code: databaseSQL("postgres", schema).join("\n\n"),
						},
						{
							name: "mysql.sql",
							code: databaseSQL("mysql", schema).join("\n\n"),
						},
					]}
				/>
			</div>
		),
		migrations: (
			<SessionTerminal
				runs={migrations}
				colors={colors}
				label="Migration dry run, then a refused change"
				title="~/projects/acme-billing"
				skipFirst
			/>
		),
		liveDiff: (
			<SessionTerminal
				runs={[liveDiff]}
				colors={colors}
				label="Migration of an existing database"
				title="~/projects/acme-billing"
			/>
		),
		plugins: (
			<div className="[&_.code-window]:shadow-[0_24px_64px_-32px_rgb(0_0_0/0.25)] [&_.code-window\_\_panel]:h-[min(70vh,30rem)] [&_.code-window\_\_panel]:max-h-none">
				<CodeWindow
					label="A plugin and the SQL it adds"
					files={[
						{ name: "plugin.ts", code: shown(pluginSource) },
						{ name: "postgres.sql", code: pluginSQL("postgres") },
						{ name: "mysql.sql", code: pluginSQL("mysql") },
					]}
				/>
			</div>
		),
		typedQueries,
	};
}

let media: Promise<SchemaMedia> | undefined;

export function buildSchemaMedia(): Promise<SchemaMedia> {
	media ??= build();
	return media;
}
