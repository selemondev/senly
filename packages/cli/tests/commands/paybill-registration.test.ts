import { PGlite } from "@electric-sql/pglite";
import type { QueryFn } from "@senly/schema/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../../src/commands/database";
import {
	readPaybillRegistration,
	recordPaybillRegistration,
} from "../../src/commands/paybill-registration";

let pg: PGlite;
let database: Database;

beforeEach(async () => {
	pg = new PGlite();
	await pg.exec(
		"create table audit_logs (id uuid primary key, action text not null, actor_type text not null, actor_id varchar(255), object_type varchar(50) not null, object_id varchar(255) not null, changes jsonb, ip_address varchar(45), user_agent text, api_version varchar(20), metadata jsonb, created_at timestamptz not null default now())",
	);
	const query: QueryFn = async (sql, params) => pg.query(sql, params);
	database = {
		dialect: "postgres",
		query,
		withConnection: (fn) => fn(query),
		close: async () => {},
	};
});

afterEach(async () => {
	await pg.close();
});

const registration = (baseURL: string) => ({
	status: "registered" as const,
	short_code: "600000",
	response_type: "Completed" as const,
	base_url: baseURL,
	confirmation_url: `${baseURL}/providers/daraja/c2b/confirmation`,
	validation_url: `${baseURL}/providers/daraja/c2b/validation`,
	response_code: "0",
	response_description: "Success",
});

describe("paybill registration store", () => {
	it("reads nothing before register-urls ran", async () => {
		expect(await readPaybillRegistration(database)).toBeNull();
	});

	it("reads back the newest registration as a SYSTEM audit row", async () => {
		await recordPaybillRegistration(
			database,
			registration("https://old.example.co.ke/api/billing"),
			new Date("2026-11-01T08:00:00Z"),
		);
		await recordPaybillRegistration(
			database,
			registration("https://shop.example.co.ke/api/billing"),
			new Date("2026-11-20T08:00:00Z"),
		);

		expect(await readPaybillRegistration(database)).toEqual({
			shortCode: "600000",
			baseURL: "https://shop.example.co.ke/api/billing",
			recordedAt: new Date("2026-11-20T08:00:00Z"),
		});
		const { rows } = await pg.query(
			"select action, actor_type, object_type, metadata->>'validation_url' as validation_url from audit_logs order by created_at desc limit 1",
		);
		expect(rows[0]).toEqual({
			action: "CREATE",
			actor_type: "SYSTEM",
			object_type: "paybill_url_registration",
			validation_url:
				"https://shop.example.co.ke/api/billing/providers/daraja/c2b/validation",
		});
	});
});
