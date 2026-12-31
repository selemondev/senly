import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import type { SenlyOptions } from "@senly/core";
import { PROVIDER_CATALOG } from "@senly/provider/catalog";
import { daraja } from "@senly/provider/daraja";
import { flutterwave } from "@senly/provider/flutterwave";
import { stripe } from "@senly/provider/stripe";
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
import { readStoredPins } from "@/core/providers/load";
import {
	schemaWithout,
	startMigratedDatabase,
	MIGRATED_ENGINES,
} from "@/test-support/migrated-database";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { runAcceptAccount } from "../../src/commands/providers/accept-account";
import { detectMode } from "../../src/core/mode";
import { createOutput } from "../../src/core/output";
import { useNpxRunner } from "../npx-runner";
import { type CliRun, fakePrompts, runMain } from "../support/cli";

useNpxRunner();

const DATABASE_KEY = "__senlyAcceptAccountDatabase";
const BILLING = `const database = globalThis.${DATABASE_KEY};
export const billing = { $schema: database.schema, options: { database: database.pool, providers: database.providers } };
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
		const config: Pick<SenlyOptions, "providers"> = {};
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

		const configure = (
			providers: NonNullable<SenlyOptions["providers"]>,
			settings: Record<string, string>,
		) => {
			config.providers = providers;
			for (const [name, value] of Object.entries(settings)) {
				saved.set(name, process.env[name]);
				process.env[name] = value;
			}
		};
		const acceptMpesa = (account: string, ...args: string[]) =>
			runMain([
				"providers",
				"accept-account",
				"mpesa",
				"--actor",
				"ops-sam",
				"--yes",
				"--account",
				account,
				"--json",
				"--cwd",
				cwd,
				"--config",
				"billing.ts",
				...args,
			]);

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
				[DATABASE_KEY]: Object.assign(config, {
					schema: schemaWithout([]),
					pool: shared,
				}),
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
			config.providers = undefined;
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
			saved.clear();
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

		it("rejects an ambiguous network and writes only the chosen registration", async () => {
			configure(
				{ till: daraja(), transfers: flutterwave({ channel: "mpesa" }) },
				{
					FLUTTERWAVE_ACCOUNT_ID: "321",
					FLUTTERWAVE_SECRET_KEY: "FLWSECK_TEST-demo-X",
					FLUTTERWAVE_WEBHOOK_SECRET: "demo",
					FLUTTERWAVE_REDIRECT_URL: "https://shop.example/return",
				},
			);
			await kit.internalAdapter.pinProviderNetworkAccount({
				provider: "till",
				network: "mpesa",
				account: "600101",
			});
			const ambiguous = await acceptMpesa("321");
			expect(ambiguous.code).not.toBe(0);
			expect(ambiguous.stderr).toContain("--registration");
			const chosen = await acceptMpesa("321", "--registration", "transfers");
			expect(chosen.code, chosen.stderr).toBe(0);
			expect(JSON.parse(chosen.stdout)).toMatchObject({
				provider: "transfers",
				network: "mpesa",
				newAccount: "321",
			});
			expect(
				(await kit.internalAdapter.listProviderNetworkAccounts()).filter(
					(row) => row.network === "mpesa",
				),
			).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ provider: "till", account: "600101" }),
					expect.objectContaining({ provider: "transfers", account: "321" }),
				]),
			);
		});

		it.each(["600101", "600102"])(
			"rotates only agreeing legacy and current pins with old short code %s",
			async (old) => {
				configure([daraja()], {
					DARAJA_CONSUMER_KEY: "test",
					DARAJA_CONSUMER_SECRET: "test",
					DARAJA_BUSINESS_SHORT_CODE: "600103",
					DARAJA_PASS_KEY: "pass",
					DARAJA_CALLBACK_TOKEN_SECRET: "demo-test-secret-12345678901234567890",
				});
				await kit.internalAdapter.pinProviderNetworkAccount({
					provider: "DARAJA",
					network: "mpesa",
					account: old,
				});
				await kit.internalAdapter.pinProviderNetworkAccount({
					provider: "daraja",
					network: "mpesa",
					account: "600101",
				});
				const result = await acceptMpesa("600103");
				const agrees = old === "600101";
				expect(result.code, result.stderr).toBe(agrees ? 0 : 2);
				const accounts = await readStoredPins(kit.internalAdapter);
				expect(accounts).toMatchObject({
					"DARAJA:mpesa": agrees ? "600103" : old,
					"daraja:mpesa": agrees ? "600103" : "600101",
				});
				expect(
					(
						await kit.pool.query(
							"select object_id from audit_logs where object_type='provider_network_account'",
						)
					).rows,
				).toHaveLength(agrees ? 2 : 0);
			},
		);

		it("does not create a pin for an unregistered network", async () => {
			await kit.pool.query(
				"delete from provider_network_accounts where provider = 'EVM'",
			);
			expect(
				await run(["--actor", "ops-sam", "--yes", "--account", CHANGED]),
			).not.toBe(0);
			expect(await storedPin()).toBeNull();
		});

		it("refuses a stale confirmation after another operator changes the pin", async () => {
			const prompts = fakePrompts().prompts;
			prompts.text = async () => {
				await kit.pool.query(
					"update provider_network_accounts set account = 'newer' where provider = 'EVM'",
				);
				return CHANGED.slice(-6);
			};
			expect(
				await run(["--actor", "ops-sam"], { terminal: true, prompts }),
			).not.toBe(0);
			expect(await storedPin()).toMatchObject({ account: "newer" });
			expect(
				(
					await kit.pool.query(
						"select id from events where object_type = 'provider_network_account'",
					)
				).rows,
			).toEqual([]);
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

it.skipIf(integrationUnavailableReason() !== null)(
	"rotates a Stripe card account on MySQL and rejects a shared legacy pin",
	async () => {
		const db = await startMigratedDatabase(
			MIGRATED_ENGINES.find((engine) => engine.startsWith("mysql:"))!,
			schemaWithout([]),
		);
		try {
			const input = {
				cwd: process.cwd(),
				output: createOutput(
					detectMode({
						json: true,
						nonInteractive: true,
						color: false,
						debug: false,
					}),
				),
				prompts: fakePrompts().prompts,
				slug: "card",
				actor: "ops-sam",
				yes: true,
				account: "acct_new",
			};
			const accept = (shared: boolean) =>
				runAcceptAccount(
					{ ...input, registration: shared ? "shop" : undefined },
					{
						openDb: async () => ({
							database: {
								dialect: db.dialect,
								query: db.query,
								withConnection: db.withConnection,
								close: async () => {},
							},
							shownConfig: "billing.ts",
							baseURL: "https://shop.example",
							warnings: [],
							providers: shared
								? { shop: stripe(), other: stripe() }
								: [stripe()],
						}),
						env: () => ({
							STRIPE_ACCOUNT_ID: "acct_new",
							STRIPE_SECRET_KEY: "sk_test_dummy",
							STRIPE_WEBHOOK_SECRET: "whsec_demo",
							STRIPE_SUCCESS_URL: "https://shop.example/success",
							STRIPE_CANCEL_URL: "https://shop.example/cancel",
						}),
						logError: () => {},
					},
				);
			await db.internal.pinProviderNetworkAccount({
				provider: "stripe",
				network: "card",
				account: "acct_old",
			});
			await expect(accept(true)).rejects.toThrow(/shared/);
			expect((await accept(false)).result).toMatchObject({
				provider: "stripe",
				network: "card",
				previousAccount: "acct_old",
				newAccount: "acct_new",
			});
			expect(await db.internal.listProviderNetworkAccounts()).toEqual([
				expect.objectContaining({ provider: "stripe", account: "acct_new" }),
			]);
		} finally {
			await db.teardown();
		}
	},
	300_000,
);
