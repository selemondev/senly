import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { SENLY_SCHEMA_VERSION } from "@senly/core";

import type { Queryable } from "../../../../apps/studio-fixture/src/database";
import { SEEDED_TABLES, seed } from "../../../../apps/studio-fixture/src/seed";

const SCHEMA_SQL_PATH = fileURLToPath(
	new URL("../../../senly/tests/support/schema.pg.sql", import.meta.url),
);

const OUTPUT_PATH = fileURLToPath(
	new URL("../dist/data/fixture.tar.gz", import.meta.url),
);

const BLOCK = 512;
const WAL_SEGMENT = /^\/pg_wal\/[0-9A-F]{24}$/;

const asQueryable = (db: PGlite): Queryable => ({
	async query<Row>(text: string, values?: unknown[]) {
		if (values !== undefined && values.length > 0) {
			return db.query<Row>(text, values);
		}
		const results = await db.exec(text);
		// SAFETY: PGlite.exec is untyped; callers supply the Row type matching their SQL query.
		return { rows: (results.at(-1)?.rows ?? []) as Row[] };
	},
});

const readString = (header: Uint8Array, offset: number, length: number) =>
	new TextDecoder()
		.decode(header.subarray(offset, offset + length))
		.replace(/\0.*$/s, "");

const filterTar = (
	tar: Uint8Array,
	drop: (path: string) => boolean,
): Uint8Array<ArrayBuffer> => {
	const kept: Uint8Array[] = [];
	let offset = 0;
	while (offset + BLOCK <= tar.length) {
		const header = tar.subarray(offset, offset + BLOCK);
		if (header.every((byte) => byte === 0)) {
			break;
		}
		const name = readString(header, 0, 100);
		const prefix = readString(header, 345, 155);
		const path = prefix === "" ? name : `${prefix}/${name}`;
		const size = Number.parseInt(readString(header, 124, 12).trim() || "0", 8);
		const end = offset + BLOCK + Math.ceil(size / BLOCK) * BLOCK;
		if (!drop(path.replace(/\/$/, ""))) {
			kept.push(tar.subarray(offset, end));
		}
		offset = end;
	}
	kept.push(new Uint8Array(BLOCK * 2));
	const out = new Uint8Array(
		kept.reduce((total, part) => total + part.length, 0),
	);
	let at = 0;
	for (const part of kept) {
		out.set(part, at);
		at += part.length;
	}
	return out;
};

const started = performance.now();
const db = await PGlite.create();
const client = asQueryable(db);

for (const setting of ["timezone", "log_timezone"]) {
	await db.exec(`alter system set ${setting} = 'UTC'`);
}
await db.exec("set timezone = 'UTC'");

await db.exec(readFileSync(SCHEMA_SQL_PATH, "utf8"));
if (SENLY_SCHEMA_VERSION !== null) {
	await db.exec(
		"create table if not exists senly_migrations (id varchar(64) primary key, applied_at timestamp(6) with time zone not null default now())",
	);
	await db.query("insert into senly_migrations (id) values ($1)", [
		SENLY_SCHEMA_VERSION,
	]);
}
await seed(client);

const counts: Record<string, number> = {};
for (const table of SEEDED_TABLES) {
	const counted = await db.query<{ total: number }>(
		`select count(*)::int as total from "${table}"`,
	);
	counts[table] = counted.rows[0]?.total ?? 0;
}

await db.exec("checkpoint");
await db.query("select pg_switch_wal()");
await db.exec("checkpoint");

const wal = await db.query<{ first: string; last: string }>(
	`select pg_walfile_name(redo_lsn) as first, pg_walfile_name(pg_current_wal_insert_lsn()) as last
	from pg_control_checkpoint()`,
);
const { first, last } = wal.rows[0];
const templates = await db.query<{ oid: number }>(
	"select oid::int as oid from pg_database where datistemplate",
);
const templateDirs = templates.rows.map((row) => `/base/${row.oid}`);

const dump = new Uint8Array(await (await db.dumpDataDir("none")).arrayBuffer());
await db.close();

const tar = filterTar(dump, (path) => {
	if (templateDirs.some((dir) => path === dir || path.startsWith(`${dir}/`))) {
		return true;
	}
	if (WAL_SEGMENT.test(path)) {
		const segment = path.slice("/pg_wal/".length);
		return segment < first || segment > last;
	}
	return false;
});
const gz = Bun.gzipSync(tar, { level: 9 });

mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
writeFileSync(OUTPUT_PATH, gz);

const mb = (bytes: number) => `${(bytes / 1_048_576).toFixed(2)} MB`;
console.log(`fixture snapshot: ${OUTPUT_PATH}`);
console.log(
	`  ${mb(tar.length)} tar (${mb(dump.length)} before slimming), ${mb(gz.length)} gzip, wal ${first}..${last}, ${Math.round(performance.now() - started)} ms`,
);
for (const [table, total] of Object.entries(counts)) {
	console.log(`  ${table.padEnd(28)}${total.toString().padStart(5)}`);
}
