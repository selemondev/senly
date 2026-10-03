import { buildSchema, generateSQL } from "@senly/schema/engine";
import { projects } from "@snippets/schema";

import { CommandChip, Section, highlightCode } from "@/components/landing/kit";
import { snippets } from "@/lib/snippets";

import {
	SchemaShowcase,
	type DialectOutput,
	type ShowcaseLine,
	type SqlDialect,
	type TableColumn,
} from "./schema-showcase";

const TAB_WIDTH = 2;

function highlightedLines(html: string): string[] {
	const code = html.slice(
		html.indexOf("<code>") + "<code>".length,
		html.lastIndexOf("</code>"),
	);
	return code
		.split("\n")
		.map((line) =>
			line.replace(/^<span class="line[^"]*">/, "").replace(/<\/span>$/, ""),
		);
}

function width(text: string): number {
	let columns = 0;
	for (const char of text) columns += char === "\t" ? TAB_WIDTH : 1;
	return columns;
}

async function toLines(
	code: string,
	lang: "ts" | "sql",
): Promise<{ text: string; line: ShowcaseLine }[]> {
	const html = highlightedLines(await highlightCode(code, lang));
	return code.split("\n").map((text, index) => ({
		text,
		line: {
			html: html[index] ?? "",
			width: width(text),
			indent: width(/^\s*/.exec(text)?.[0] ?? ""),
			pair: null,
		},
	}));
}

function generatedSql(dialect: SqlDialect): string {
	const schema = buildSchema({ tables: { projects } });
	return generateSQL({ dialect, schema })
		.sql.filter((statement) => !/^set\s/i.test(statement))
		.join("\n\n");
}

const firstIdentifier = /["`]([A-Za-z_][\w]*)["`]/;
const columnLine = /^\s+["`](\w+)["`]\s+(.+?),?$/;
const typeEnd =
	/\s(?:not|null|default|collate|character|primary|references|check|generated)\b/;
const uniqueIndex = /^create unique index .* \((.+)\);$/;

function columnsOf(sqlText: string[]): TableColumn[] {
	const unique = new Set(
		sqlText.flatMap((text) => {
			const list = uniqueIndex.exec(text)?.[1];
			return list ? [...list.matchAll(/["`](\w+)["`]/g)].map((m) => m[1]) : [];
		}),
	);
	return sqlText.flatMap((text, sqlLine) => {
		const match = columnLine.exec(text);
		if (!match?.[1] || !match[2]) return [];
		const [, name, rest] = match;
		const end = typeEnd.exec(rest)?.index ?? rest.length;
		const flag: TableColumn["flag"] = rest.includes("primary key")
			? "primary key"
			: unique.has(name)
				? "unique"
				: / default /.test(` ${rest} `)
					? "default"
					: null;
		return [{ name, type: rest.slice(0, end), flag, sqlLine }];
	});
}

export async function Schema() {
	const typescript = await toLines(snippets.schema, "ts");
	const pairFor = (sqlLine: string): number | null => {
		const identifier = firstIdentifier.exec(sqlLine)?.[1];
		if (!identifier) return null;
		const index = typescript.findIndex(({ text }) =>
			text.includes(`"${identifier}"`),
		);
		return index === -1 ? null : index;
	};
	const output = async (dialect: SqlDialect): Promise<DialectOutput> => {
		const lines = await toLines(generatedSql(dialect), "sql");
		return {
			lines: lines.map(({ text, line }) => ({ ...line, pair: pairFor(text) })),
			columns: columnsOf(lines.map(({ text }) => text)),
		};
	};

	return (
		<Section
			id="schema"
			label="Schema"
			title="One schema."
			continuation="Any database."
			lede="Define tables once in TypeScript and get matching SQL for Postgres or MySQL."
			actionSlot={<CommandChip install="@senly/schema" />}
		>
			<SchemaShowcase
				fileName="schema.ts"
				tableName={projects.name}
				typescript={typescript.map(({ line }) => line)}
				sql={{
					postgres: await output("postgres"),
					mysql: await output("mysql"),
				}}
			/>
		</Section>
	);
}
