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
	secret_sealed: string;
	previous_secret_sealed: string | null;
	previous_secret_expires_at: Date | null;
};

let dir: string;
let savedSecret: string | undefined;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-doctor-secrets-"));
	savedSecret = process.env.SENLY_SECRET;
	process.env.SENLY_SECRET = INSTANCE_SECRET;
	const path = join(dir, "src/billing.ts");
	await mkdir(dirname(path), { recursive: true });
	await writeFile(
		path,
		'export const billing = { $schema: {}, options: { baseURL: "http://127.0.0.1:9", database: {} } };\n',
	);
});

afterEach(async () => {
	if (savedSecret === undefined) delete process.env.SENLY_SECRET;
	else process.env.SENLY_SECRET = savedSecret;
	await rm(dir, { recursive: true, force: true });
});

const databaseWith = (rows: EndpointRow[]): Database => {
	const query: QueryFn = async (sql) => ({
		rows: sql.includes("current_schema() as name")
			? [{ name: "public" }]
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

const checksWith = (rows: EndpointRow[]): Promise<Check[]> =>
	runChecks({
		cwd: dir,
		deps: { openDatabase: async () => databaseWith(rows) },
	});

const endpointSecretsCheck = async (rows: EndpointRow[]): Promise<Check> => {
	const check = (await checksWith(rows)).find(
		(item) => item.id === "endpointSecrets",
	);
	if (check === undefined) throw new Error("no endpointSecrets check");
	return check;
};

const endpoint = (overrides: Partial<EndpointRow>): EndpointRow => ({
	id: "01a17e77-ad88-7df2-8959-8b82e2ba9e5c",
	secret_sealed: sealSecret(OWN_SECRET, INSTANCE_SECRET),
	previous_secret_sealed: null,
	previous_secret_expires_at: null,
	...overrides,
});

describe("doctor endpoint secret check", () => {
	it("passes when every sealed secret opens with the instance secret", async () => {
		const check = await endpointSecretsCheck([endpoint({})]);

		expect(check).toMatchObject({
			status: "pass",
			message: "Secrets of 1 endpoint open with the instance secret",
		});
	});

	it("passes with no endpoint", async () => {
		const check = await endpointSecretsCheck([]);

		expect(check).toMatchObject({
			status: "pass",
			message: "No webhook endpoint to check",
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
			endpoint({ id: "33333333-3333-7333-8333-333333333333" }),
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
				previous_secret_sealed: sealSecret(OWN_SECRET, OLD_INSTANCE_SECRET),
				previous_secret_expires_at: new Date(Date.now() + HOUR_MS),
			}),
		]);

		expect(check.status).toBe("warn");
		expect(check.message).toContain("The previous secret doesn't open");
		expect(check.fix).not.toContain("shared");
	});

	it("ignores a previous secret whose window already ended", async () => {
		const check = await endpointSecretsCheck([
			endpoint({
				previous_secret_sealed: sealSecret(OWN_SECRET, OLD_INSTANCE_SECRET),
				previous_secret_expires_at: new Date(Date.now() - HOUR_MS),
			}),
		]);

		expect(check.status).toBe("pass");
	});

	it("runs no shared endpoint check, since no endpoint signs with the instance secret", async () => {
		const ids = (await checksWith([endpoint({})])).map((item) => item.id);

		expect(ids).toContain("endpointSecrets");
		expect(ids).not.toContain("sharedEndpoints");
	});
});
