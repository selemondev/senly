import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "vitest";

import { activate } from "@/core/providers/activation";
import { PROVIDER_CATALOG } from "@/core/providers/catalog";
import { readStoredPins } from "@/core/providers/load";
import { schemaWithout } from "@/test-support/migrated-database";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { useNpxRunner } from "../npx-runner";
import { type CliRun, fakePrompts, runMain } from "../support/cli";

useNpxRunner();

const DATABASE_KEY = "__senlyAcceptAccountDatabase";
const BILLING = `const database = globalThis.${DATABASE_KEY};
export const billing = { $schema: database.schema, options: { database: database.pool } };
`;
const PINNED = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const CHANGED = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const ADDRESS = "SENLY_BASE_SEPOLIA_ADDRESS";
const RPC_URLS = "SENLY_BASE_SEPOLIA_RPC_URLS";

describe.skipIf(integrationUnavailableReason() !== null)(
	"senly providers accept-account on PostgreSQL",
	() => {
		let kit: TestDatabase;
		let cwd: string;
		let last: CliRun;
		const saved = new Map<string, string | undefined>();

		const run = async (
			args: string[],
			options: Parameters<typeof runMain>[1] = {},
		): Promise<number> => {
			last = await runMain(
				[
					"providers",
					"accept-account",
					"base_sepolia",
					...args,
					"--cwd",
					cwd,
					"--config",
					"billing.ts",
				],
				options,
			);
			return last.code;
		};

		const storedPin = async () =>
			(
				await kit.pool.query<{ account: string; accepted_by: string | null }>(
					"select account, accepted_by from provider_network_accounts where provider = 'EVM' and network = 'base-sepolia'",
				)
			).rows[0] ?? null;

		const baseSepoliaState = async () =>
			activate({
				catalog: PROVIDER_CATALOG,
				env: Object.freeze({
					NODE_ENV: "test",
					[ADDRESS]: CHANGED,
					[RPC_URLS]: "https://rpc.example.com",
				}),
				baseURL: null,
				storedMode: null,
				peers: {},
				pins: await readStoredPins(kit.internalAdapter),
			})
				.providers.flatMap((provider) => provider.networks)
				.find((network) => network.id === "base-sepolia")?.state;

		beforeAll(async () => {
			kit = await createTestDatabase();
			const shared = {
				query: (sql: string, params?: unknown[]) => kit.pool.query(sql, params),
				connect: () => kit.pool.connect(),
				end: async () => {},
			};
			Object.assign(globalThis, {
				[DATABASE_KEY]: { schema: schemaWithout([]), pool: shared },
			});
			cwd = await mkdtemp(join(tmpdir(), "senly-accept-account-"));
			await writeFile(join(cwd, "billing.ts"), BILLING);
		}, 300_000);

		afterAll(async () => {
			Reflect.deleteProperty(globalThis, DATABASE_KEY);
			await kit?.teardown();
			if (cwd) await rm(cwd, { recursive: true, force: true });
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
			for (const name of [ADDRESS, RPC_URLS])
				saved.set(name, process.env[name]);
			process.env[ADDRESS] = CHANGED;
			process.env[RPC_URLS] = "https://rpc.example.com";
			await kit.internalAdapter.pinProviderNetworkAccount({
				provider: "EVM",
				network: "base-sepolia",
				account: PINNED,
			});
		});

		afterEach(() => {
			for (const [name, value] of saved) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
		});

		it("keeps the network inactive and the pin unchanged until accept-account runs", async () => {
			expect(await baseSepoliaState()).toBe("account_pending");

			expect(await run(["--actor", "ops-wanjiku", "--yes", "--json"])).not.toBe(
				0,
			);
			expect(last.stderr).toContain("--account");
			expect(await storedPin()).toMatchObject({ account: PINNED });
			expect(await baseSepoliaState()).toBe("account_pending");
		});

		it("refuses an --account that is not the environment address", async () => {
			expect(
				await run([
					"--actor",
					"ops-wanjiku",
					"--yes",
					"--account",
					PINNED,
					"--json",
				]),
			).not.toBe(0);
			expect(await storedPin()).toMatchObject({ account: PINNED });
		});

		it("refuses an actor that starts with studio:", async () => {
			expect(
				await run([
					"--actor",
					"studio:dashboard",
					"--yes",
					"--account",
					CHANGED,
					"--json",
				]),
			).not.toBe(0);
			expect(await storedPin()).toMatchObject({ account: PINNED });
		});

		it("pins the new address with --yes and --account, writes provider.account_changed, an audit entry and an error log, and activates the network on the next start", async () => {
			expect(
				await run([
					"--actor",
					"ops-wanjiku",
					"--yes",
					"--account",
					CHANGED.toLowerCase(),
					"--json",
				]),
			).toBe(0);

			expect(JSON.parse(last.stdout)).toMatchObject({
				previousAccount: PINNED,
				newAccount: CHANGED,
				actor: "ops-wanjiku",
			});
			expect(await storedPin()).toEqual({
				account: CHANGED,
				accepted_by: "ops-wanjiku",
			});
			const events = await kit.pool.query<{ type: string }>(
				"select type from events where object_type = 'provider_network_account'",
			);
			expect(events.rows.map((row) => row.type)).toEqual([
				"provider.account_changed",
			]);
			const audits = await kit.pool.query<{ actor_id: string }>(
				"select actor_id from audit_logs where object_type = 'provider_network_account'",
			);
			expect(audits.rows.map((row) => row.actor_id)).toEqual(["ops-wanjiku"]);
			expect(last.stderr).toContain('"level":"error"');
			expect(last.stderr).toContain('"event":"provider.account_changed"');
			expect(await baseSepoliaState()).toBe("active");
		});

		it("prints both addresses and needs the last 6 characters typed in a terminal", async () => {
			const wrong = fakePrompts(["999999"]);
			expect(
				await run(["--actor", "ops-wanjiku"], {
					terminal: true,
					prompts: wrong.prompts,
				}),
			).not.toBe(0);
			const shown = stripVTControlCharacters(last.stderr);
			expect(shown).toContain(PINNED);
			expect(shown).toContain(CHANGED);
			expect(await storedPin()).toMatchObject({ account: PINNED });

			const right = fakePrompts([CHANGED.slice(-6)]);
			expect(
				await run(["--actor", "ops-wanjiku"], {
					terminal: true,
					prompts: right.prompts,
				}),
			).toBe(0);
			expect(right.asked).toEqual([expect.objectContaining({ kind: "text" })]);
			expect(await storedPin()).toMatchObject({ account: CHANGED });
		});
	},
);
