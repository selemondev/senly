import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { QueryFn } from "@senly/schema/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { sealSecret } from "../../../senly/src/security/secret-box";
import type { Database } from "../../src/commands/database";
import { type Check, runChecks } from "../../src/commands/doctor";
import { useNpxRunner } from "../npx-runner";

useNpxRunner();

const INSTANCE_SECRET = "s".repeat(64);
const OLD_INSTANCE_SECRET = "o".repeat(64);
const OWN_SECRET = "whsec_c2VjcmV0c2VjcmV0c2VjcmV0c2VjcmV0";
const HOUR_MS = 60 * 60_000;

type EndpointRow = {
	id: string;
	secret_sealed: string | null;
	previous_secret_sealed: string | null;
	previous_secret_expires_at: Date | null;
};

let dir: string;
let savedSecret: string | undefined;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-doctor-secrets-"));
	savedSecret = process.env.SENLY_WEBHOOK_SECRET;
	process.env.SENLY_WEBHOOK_SECRET = INSTANCE_SECRET;
	const path = join(dir, "src/billing.ts");
	await mkdir(dirname(path), { recursive: true });
	await writeFile(
		path,
		'export const billing = { $schema: {}, options: { baseURL: "http://127.0.0.1:9", database: {} } };\n',
	);
});

afterEach(async () => {
	if (savedSecret === undefined) delete process.env.SENLY_WEBHOOK_SECRET;
	else process.env.SENLY_WEBHOOK_SECRET = savedSecret;
	await rm(dir, { recursive: true, force: true });
});

const databaseWith = (rows: EndpointRow[]): Database => {
	const query: QueryFn = async (sql) => ({
		rows: sql.includes("current_schema() as name")
			? [{ name: "public" }]
			: sql.includes("secret_sealed IS NULL")
				? rows.filter((row) => row.secret_sealed === null)
				: sql.includes("FROM webhook_endpoints")
					? rows
					: [],
	});
	return {
		dialect: "postgres",
		query,
		withConnection: (fn) => fn(query),
		close: async () => {},
	};
};

const checkFor = async (
	id: "endpointSecrets" | "sharedEndpoints",
	rows: EndpointRow[],
): Promise<Check> => {
	const checks = await runChecks({
		cwd: dir,
		deps: { openDatabase: async () => databaseWith(rows) },
	});
	const check = checks.find((item) => item.id === id);
	if (check === undefined) throw new Error(`no ${id} check`);
	return check;
};

const endpointSecretsCheck = (rows: EndpointRow[]): Promise<Check> =>
	checkFor("endpointSecrets", rows);

const sharedEndpointsCheck = (rows: EndpointRow[]): Promise<Check> =>
	checkFor("sharedEndpoints", rows);

const endpoint = (overrides: Partial<EndpointRow>): EndpointRow => ({
	id: "01a17e77-ad88-7df2-8959-8b82e2ba9e5c",
	secret_sealed: null,
	previous_secret_sealed: null,
	previous_secret_expires_at: null,
	...overrides,
});

describe("doctor endpoint secret check", () => {
	it("passes when every sealed secret opens with the instance secret", async () => {
		const check = await endpointSecretsCheck([
			endpoint({ secret_sealed: sealSecret(OWN_SECRET, INSTANCE_SECRET) }),
		]);

		expect(check).toMatchObject({
			status: "pass",
			message: "Secrets of 1 endpoint open with the instance secret",
		});
	});

	it("passes with no endpoint that has its own secret", async () => {
		const check = await endpointSecretsCheck([]);

		expect(check).toMatchObject({
			status: "pass",
			message: "No endpoint has its own secret",
		});
	});

	it("fails and names an endpoint whose sealed secret no longer opens", async () => {
		const check = await endpointSecretsCheck([
			endpoint({ secret_sealed: sealSecret(OWN_SECRET, OLD_INSTANCE_SECRET) }),
		]);

		expect(check.status).toBe("fail");
		expect(check.message).toBe(
			"1 endpoint with a secret that doesn't open with the instance secret: we_01a17e77-ad88-7df2-8959-8b82e2ba9e5c",
		);
		expect(check.fix).toContain("rotate_secret");
		expect(check.fix).toContain("expires_in_hours 0");
	});

	it("counts every endpoint whose secret does not open", async () => {
		const check = await endpointSecretsCheck([
			endpoint({
				id: "11111111-1111-7111-8111-111111111111",
				secret_sealed: sealSecret(OWN_SECRET, OLD_INSTANCE_SECRET),
			}),
			endpoint({
				id: "22222222-2222-7222-8222-222222222222",
				secret_sealed: sealSecret(OWN_SECRET, OLD_INSTANCE_SECRET),
			}),
			endpoint({
				id: "33333333-3333-7333-8333-333333333333",
				secret_sealed: sealSecret(OWN_SECRET, INSTANCE_SECRET),
			}),
		]);

		expect(check.status).toBe("fail");
		expect(check.message).toContain("2 endpoints with a secret");
		expect(check.message).toContain("we_11111111-1111-7111-8111-111111111111");
		expect(check.message).toContain("we_22222222-2222-7222-8222-222222222222");
		expect(check.message).not.toContain("we_33333333");
	});

	it("warns when only the previous secret inside its window no longer opens", async () => {
		const check = await endpointSecretsCheck([
			endpoint({
				secret_sealed: sealSecret(OWN_SECRET, INSTANCE_SECRET),
				previous_secret_sealed: sealSecret(OWN_SECRET, OLD_INSTANCE_SECRET),
				previous_secret_expires_at: new Date(Date.now() + HOUR_MS),
			}),
		]);

		expect(check.status).toBe("warn");
		expect(check.message).toContain("The previous secret doesn't open");
	});

	it("ignores a previous secret whose window already ended", async () => {
		const check = await endpointSecretsCheck([
			endpoint({
				secret_sealed: sealSecret(OWN_SECRET, INSTANCE_SECRET),
				previous_secret_sealed: sealSecret(OWN_SECRET, OLD_INSTANCE_SECRET),
				previous_secret_expires_at: new Date(Date.now() - HOUR_MS),
			}),
		]);

		expect(check.status).toBe("pass");
	});
});

describe("doctor shared endpoint check", () => {
	it("lists only the endpoint that signs with the instance secret", async () => {
		const check = await sharedEndpointsCheck([
			endpoint({
				id: "11111111-1111-7111-8111-111111111111",
				secret_sealed: null,
			}),
			endpoint({
				id: "22222222-2222-7222-8222-222222222222",
				secret_sealed: sealSecret(OWN_SECRET, INSTANCE_SECRET),
			}),
		]);

		expect(check.status).toBe("warn");
		expect(check.message).toContain(
			"1 endpoint signs with SENLY_WEBHOOK_SECRET",
		);
		expect(check.message).toContain("we_11111111-1111-7111-8111-111111111111");
		expect(check.message).not.toContain("we_22222222");
		expect(check.fix).toContain("POST /webhook-endpoints/:id/rotate_secret");
	});

	it("names every shared endpoint", async () => {
		const check = await sharedEndpointsCheck([
			endpoint({ id: "11111111-1111-7111-8111-111111111111" }),
			endpoint({ id: "22222222-2222-7222-8222-222222222222" }),
		]);

		expect(check.status).toBe("warn");
		expect(check.message).toContain(
			"2 endpoints sign with SENLY_WEBHOOK_SECRET",
		);
		expect(check.message).toContain("we_11111111-1111-7111-8111-111111111111");
		expect(check.message).toContain("we_22222222-2222-7222-8222-222222222222");
	});

	it("passes when every endpoint has its own secret", async () => {
		const check = await sharedEndpointsCheck([
			endpoint({ secret_sealed: sealSecret(OWN_SECRET, INSTANCE_SECRET) }),
		]);

		expect(check).toMatchObject({
			status: "pass",
			message: "No endpoint signs with the instance secret",
		});
	});

	it("passes with no endpoints", async () => {
		expect((await sharedEndpointsCheck([])).status).toBe("pass");
	});
});
