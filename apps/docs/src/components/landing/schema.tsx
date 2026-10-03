import { buildSchema, generateSQL } from "@senly/schema/engine";
import { projects } from "@snippets/schema";

import { CommandChip, Section, highlightCode } from "@/components/landing/kit";
import { snippets } from "@/lib/snippets";

import {
	SchemaShowcase,
	type ShowcaseLine,
	type SqlDialect,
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
	const sql = async (dialect: SqlDialect) =>
		(await toLines(generatedSql(dialect), "sql")).map(({ text, line }) => ({
			...line,
			pair: pairFor(text),
		}));

	return (
		<Section
			id="schema"
			label="Schema"
			title="One schema."
			continuation="Any database."
			lede="Define tables once in TypeScript and get matching SQL for Postgres or MySQL."
			actionSlot={
				<CommandChip
					command="bun add @senly/schema"
					label="Copy install command"
				/>
			}
		>
			<SchemaShowcase
				fileName="schema.ts"
				typescript={typescript.map(({ line }) => line)}
				sql={{ postgres: await sql("postgres"), mysql: await sql("mysql") }}
			/>
		</Section>
	);
}
