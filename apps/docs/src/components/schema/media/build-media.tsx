import {
	generateSQL,
	generateTriggers,
	requiredSessionSQL,
	type Dialect,
	type SchemaIR,
} from "@senly/schema/engine";
import { highlight } from "fumadocs-core/highlight";
import { Popup, PopupContent, PopupTrigger } from "fumadocs-twoslash/ui";
import type { ComponentProps, ReactNode } from "react";

import type { Transcript } from "@/components/landing/cli-transcripts";
import { CodeWindow } from "@/components/landing/kit/code-window";
import { FrameDots } from "@/components/landing/kit/frame";
import {
	highlightCommand,
	terminalColors,
} from "@/components/landing/kit/highlight";
import { getSharedTwoslashTransformer } from "@/lib/twoslash";

import generatedRunsRaw from "./generated-runs.json?raw";
import { schema as withPlugin } from "./plugin-sample";
import pluginSource from "./plugin-sample.ts?raw";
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

interface StoredRun {
	command: string;
	transcript: Transcript;
}

interface StoredRunsFile {
	migrations: StoredRun[];
	liveDiff: StoredRun;
}

const publicSchemaName = (source: string) =>
	source.replaceAll("@senly/schema", "@senlys/schema");

const shown = (source: string): string =>
	publicSchemaName(source)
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
		...generateTriggers({ dialect, schema: target })
			.sql.filter((sql) => !session.includes(sql))
			.map(publicSchemaName),
	];
}

function pluginSQL(dialect: Dialect): string {
	const base = new Set(databaseSQL(dialect, schema));
	return databaseSQL(dialect, withPlugin)
		.filter((sql) => !base.has(sql) || sql.startsWith("delimiter "))
		.join("\n\n");
}

function DarkPopupContent(props: ComponentProps<typeof PopupContent>) {
	return <PopupContent {...props} className="dark" />;
}

async function typedQueriesWindow(): Promise<ReactNode> {
	const virtualSource = [
		"// @filename: schema.ts",
		schemaSource,
		"// @filename: types.ts",
		"// ---cut---",
		shown(typedSource),
	].join("\n");
	const code = await highlight(virtualSource, {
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
			getSharedTwoslashTransformer(),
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

async function hydrateRun(run: StoredRun): Promise<SessionRun> {
	return {
		transcript: run.transcript,
		tokens: await highlightCommand(run.command),
	};
}

async function build(): Promise<SchemaMedia> {
	// SAFETY: generated-runs.json is produced by scripts/generate-schema-media.ts with StoredRunsFile shape.
	const stored = JSON.parse(generatedRunsRaw) as StoredRunsFile;
	const [colors, typedQueries, migrations, liveDiff] = await Promise.all([
		terminalColors(),
		typedQueriesWindow(),
		Promise.all(stored.migrations.map(hydrateRun)),
		hydrateRun(stored.liveDiff),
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
