import { randomUUID } from "node:crypto";
import { relative, resolve } from "node:path";

import {
	accountsMatch,
	DEFAULT_VERSION,
	isValidOperatorActor,
} from "@senly/core";
import { PROVIDER_CATALOG } from "@senly/provider/catalog";
import type { QueryFn } from "@senly/schema/engine";
import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";

import { discoverConfig } from "../../core/config";
import {
	describeTarget,
	nonLocalWarning,
	targetRows,
} from "../../core/database-target";
import { canceled, CliError } from "../../core/errors";
import type { Output } from "../../core/output";
import type { Prompts } from "../../core/prompt";
import { plain } from "../../core/redact";
import { cli, quote } from "../../core/runner";
import { defineCommand, type Warning } from "../../framework/command";
import { t } from "../../framework/schema";
import { openDatabase, type Database, type SqlDialect } from "../database";

export interface ResolvedCatalogNetwork {
	readonly provider: string;
	readonly providerName: string;
	readonly networkId: string;
	readonly slug: string;
	readonly networkName: string;
	readonly receivingAccountVariable: string;
	readonly canonicalAccount?: (value: string) => string | null;
	readonly validate: (
		env: Readonly<Record<string, string>>,
		context: { baseURL: string | null },
	) => readonly {
		kind: string;
		variable?: string;
		code?: string;
		fix?: string;
	}[];
}

export const resolveCatalogNetworkBySlug = (
	slug: string,
): ResolvedCatalogNetwork | null => {
	const needle = slug.trim().toLowerCase();
	for (const entry of PROVIDER_CATALOG) {
		for (const network of entry.networks) {
			if (
				network.receivingAccountVariable !== null &&
				(network.slug.toLowerCase() === needle ||
					network.id.toLowerCase() === needle)
			) {
				return {
					provider: entry.adapterId,
					providerName: entry.name,
					networkId: network.id,
					slug: network.slug,
					networkName: network.name,
					receivingAccountVariable: network.receivingAccountVariable,
					canonicalAccount: network.canonicalAccount,
					validate: network.validate,
				};
			}
		}
	}
	return null;
};

const placeholder = (dialect: SqlDialect, index: number): string =>
	dialect === "postgres" ? `$${index}` : "?";

const formatTimestamp = (dialect: SqlDialect, date: Date): Date | string =>
	dialect === "postgres"
		? date
		: date.toISOString().replace("T", " ").replace("Z", "");

export interface AcceptAccountResult {
	readonly provider: string;
	readonly network: string;
	readonly slug: string;
	readonly previousAccount: string | null;
	readonly newAccount: string;
	readonly actor: string;
	readonly acceptedAt: string;
	readonly eventId: string;
	readonly auditLogId: string;
}

export interface AcceptAccountDeps {
	readonly openDb?: (
		cwd: string,
		config?: string,
	) => Promise<{
		readonly database: Database;
		readonly shownConfig: string;
		readonly warnings: Warning[];
		readonly baseURL: string | null;
	}>;
	readonly env?: () => Readonly<Record<string, string | undefined>>;
	readonly now?: () => Date;
	readonly logError?: (entry: {
		level: "error";
		event: string;
		provider: string;
		network: string;
		slug: string;
		previousAccount: string | null;
		newAccount: string;
		actor: string;
		acceptedAt: string;
		message: string;
	}) => void;
}

const defaultLogError: NonNullable<AcceptAccountDeps["logError"]> = (entry) => {
	process.stderr.write(`${JSON.stringify(entry)}\n`);
};

const validateActorOption = (
	actor: string | undefined,
	rerun: string,
): string => {
	const trimmed = actor?.trim() ?? "";
	if (trimmed === "" || !isValidOperatorActor(trimmed)) {
		throw new CliError({
			reason: "invalid_arguments",
			message:
				"Invalid --actor: must be 3 to 64 characters and cannot start with 'studio:'.",
			why: "Receiving account changes require an explicit operator actor.",
			fix: {
				text: "Pass a valid --actor, then run:",
				command: `${rerun} --actor <id>`,
			},
			data: { option: "--actor" },
		});
	}
	return trimmed;
};

const readPinnedAccount = async (
	query: QueryFn,
	dialect: SqlDialect,
	provider: string,
	network: string,
): Promise<string | null> => {
	const result = await query(
		`select account from provider_network_accounts where provider = ${placeholder(dialect, 1)} and network = ${placeholder(dialect, 2)}`,
		[provider, network],
	);
	const raw = result.rows[0]?.account;
	return raw === undefined || raw === null ? null : String(raw);
};

const writeAccountChangeTransaction = async (
	query: QueryFn,
	dialect: SqlDialect,
	input: {
		provider: string;
		network: string;
		slug: string;
		previousAccount: string | null;
		newAccount: string;
		actor: string;
		acceptedAt: Date;
	},
): Promise<{ eventId: string; auditLogId: string }> => {
	const eventId = randomUUID();
	const auditLogId = randomUUID();
	const objectId = `${input.provider}:${input.network}`;
	const acceptedAtUnix = Math.floor(input.acceptedAt.getTime() / 1000);
	const ts = formatTimestamp(dialect, input.acceptedAt);
	const eventData = JSON.stringify({
		provider: input.provider,
		network: input.network,
		slug: input.slug,
		previous_account: input.previousAccount,
		new_account: input.newAccount,
		actor: input.actor,
		accepted_at: acceptedAtUnix,
	});
	const auditChanges = JSON.stringify({
		before: { account: input.previousAccount },
		after: {
			account: input.newAccount,
			accepted_by: input.actor,
			accepted_at: acceptedAtUnix,
		},
	});
	const auditMetadata = JSON.stringify({
		provider: input.provider,
		network: input.network,
		slug: input.slug,
	});
	const idempotencyKey = `${EventsEnum.PROVIDER_ACCOUNT_CHANGED}:${objectId}:${input.newAccount}:${input.acceptedAt.getTime()}`;

	await query("begin");
	try {
		if (dialect === "postgres") {
			await query(
				`insert into provider_network_accounts (provider, network, account, accepted_at, accepted_by)
				 values ($1, $2, $3, $4, $5)
				 on conflict (provider, network) do update
				 set account = excluded.account,
				     accepted_at = excluded.accepted_at,
				     accepted_by = excluded.accepted_by`,
				[input.provider, input.network, input.newAccount, ts, input.actor],
			);
			await query(
				`insert into events (id, type, data, object_type, object_id, api_version, idempotency_key, delivery_count, successful_deliveries, failed_deliveries, created_at)
				 values ($1, $2, $3::jsonb, $4, $5, $6, $7, 0, 0, 0, $8)`,
				[
					eventId,
					EventsEnum.PROVIDER_ACCOUNT_CHANGED,
					eventData,
					"provider_network_account",
					objectId,
					DEFAULT_VERSION,
					idempotencyKey,
					ts,
				],
			);
			await query(
				`insert into audit_logs (id, action, actor_type, actor_id, object_type, object_id, changes, api_version, metadata, created_at)
				 values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10)`,
				[
					auditLogId,
					AuditAction.UPDATE,
					AuditActor.SYSTEM,
					input.actor,
					"provider_network_account",
					objectId,
					auditChanges,
					DEFAULT_VERSION,
					auditMetadata,
					ts,
				],
			);
		} else {
			await query(
				`insert into provider_network_accounts (provider, network, account, accepted_at, accepted_by)
				 values (?, ?, ?, ?, ?)
				 on duplicate key update
				   account = values(account),
				   accepted_at = values(accepted_at),
				   accepted_by = values(accepted_by)`,
				[input.provider, input.network, input.newAccount, ts, input.actor],
			);
			await query(
				`insert into events (id, type, data, object_type, object_id, api_version, idempotency_key, delivery_count, successful_deliveries, failed_deliveries, created_at)
				 values (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)`,
				[
					eventId,
					EventsEnum.PROVIDER_ACCOUNT_CHANGED,
					eventData,
					"provider_network_account",
					objectId,
					DEFAULT_VERSION,
					idempotencyKey,
					ts,
				],
			);
			await query(
				`insert into audit_logs (id, action, actor_type, actor_id, object_type, object_id, changes, api_version, metadata, created_at)
				 values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				[
					auditLogId,
					AuditAction.UPDATE,
					AuditActor.SYSTEM,
					input.actor,
					"provider_network_account",
					objectId,
					auditChanges,
					DEFAULT_VERSION,
					auditMetadata,
					ts,
				],
			);
		}
		await query("commit");
		return { eventId, auditLogId };
	} catch (error) {
		await query("rollback").catch(() => undefined);
		throw error;
	}
};

export const runAcceptAccount = async (
	input: {
		readonly slug: string;
		readonly actor: string;
		readonly yes: boolean;
		readonly account?: string;
		readonly cwd: string;
		readonly config?: string;
		readonly output: Output;
		readonly prompts: Prompts;
	},
	deps: AcceptAccountDeps = {},
): Promise<{ result: AcceptAccountResult; warnings: Warning[] }> => {
	const root = resolve(input.cwd);
	const baseCommand = cli(
		"providers",
		"accept-account",
		quote(input.slug),
		...(root === process.cwd() ? [] : ["--cwd", quote(root)]),
		...(input.config === undefined ? [] : ["--config", quote(input.config)]),
	);

	const actor = validateActorOption(input.actor, baseCommand);
	const resolved = resolveCatalogNetworkBySlug(input.slug);
	if (resolved === null) {
		const supported = PROVIDER_CATALOG.flatMap((entry) =>
			entry.networks
				.filter((network) => network.receivingAccountVariable !== null)
				.map((network) => network.slug),
		);
		throw new CliError({
			reason: "invalid_arguments",
			message: `Unknown provider network slug '${input.slug}'.`,
			rows: [["Known slugs", supported.join(", ")]],
			data: { slug: input.slug, known: supported },
		});
	}

	const openDb =
		deps.openDb ??
		(async (cwdPath: string, configPath?: string) => {
			const loaded = await discoverConfig({ cwd: cwdPath, config: configPath });
			const shown = relative(cwdPath, loaded.path) || loaded.path;
			const database = await openDatabase(
				loaded.instance.options.database,
				shown,
			);
			const target = describeTarget(
				loaded.instance.options.database,
				database.dialect,
				loaded.envOrigins,
			);
			input.output.rows(targetRows(shown, database.dialect, target));
			const warnings: Warning[] = [];
			const nonLocal = nonLocalWarning(
				target,
				"accept-account updates provider_network_accounts.",
			);
			if (nonLocal !== null) {
				if (input.output.json) {
					warnings.push({ reason: "database_not_local", message: nonLocal });
				} else {
					input.output.warn(nonLocal);
				}
			}
			return {
				database,
				shownConfig: shown,
				warnings,
				baseURL: loaded.baseURL ?? null,
			};
		});

	const opened = await openDb(root, input.config);
	try {
		const envSource = deps.env ? deps.env() : process.env;
		const envSnapshot: Record<string, string> = {};
		for (const [key, value] of Object.entries(envSource)) {
			if (value !== undefined) envSnapshot[key] = value;
		}
		const envAddress =
			envSnapshot[resolved.receivingAccountVariable]?.trim() ?? "";
		if (envAddress === "") {
			throw new CliError({
				reason: "invalid_arguments",
				message: `${resolved.receivingAccountVariable} is not set in the environment.`,
				why: "Set the new receiving account in the environment before accepting it.",
				data: { variable: resolved.receivingAccountVariable },
			});
		}
		const accountIssue = resolved
			.validate(envSnapshot, { baseURL: opened.baseURL })
			.find(
				(issue) =>
					issue.kind === "invalid_variable" &&
					issue.variable === resolved.receivingAccountVariable,
			);
		if (accountIssue !== undefined) {
			throw new CliError({
				reason: "invalid_arguments",
				message: `${resolved.receivingAccountVariable} is invalid (${accountIssue.code ?? "INVALID"}).`,
				why: accountIssue.fix,
				data: {
					variable: resolved.receivingAccountVariable,
					code: accountIssue.code ?? null,
				},
			});
		}

		const previousAccount = await opened.database.withConnection((query) =>
			readPinnedAccount(
				query,
				opened.database.dialect,
				resolved.provider,
				resolved.networkId,
			),
		);

		input.output.rows([
			["Network", `${resolved.networkName} (${resolved.slug})`],
			["Current pinned account", previousAccount ?? "(none)"],
			["New environment account", envAddress],
			["Actor", actor],
		]);

		const rerunWithActor = `${baseCommand} --actor ${quote(actor)}`;
		if (input.yes || !input.output.mode.interactive) {
			if (!input.yes || !input.account?.trim()) {
				throw new CliError({
					reason: "confirmation_required",
					message:
						"Non-interactive accept-account requires both --yes and --account <address>.",
					why: "Nothing was changed.",
					fix: {
						text: "Confirm the exact new receiving account with both flags:",
						command: `${rerunWithActor} --yes --account ${quote(envAddress)}`,
					},
					data: {
						requiredOptions: ["--yes", "--account"],
						previousAccount,
						newAccount: envAddress,
					},
				});
			}
			const providedAccount = input.account.trim();
			if (
				!accountsMatch(providedAccount, envAddress, resolved.canonicalAccount)
			) {
				throw new CliError({
					reason: "invalid_arguments",
					message: `--account does not match ${resolved.receivingAccountVariable}.`,
					why: `Expected ${envAddress}, received ${providedAccount}. Nothing was changed.`,
					data: {
						expected: envAddress,
						provided: providedAccount,
					},
				});
			}
		} else {
			const expectedSuffix = envAddress.slice(-6);
			const entered = await input.prompts.text({
				option: "--account",
				hint: "<ADDRESS>",
				rerun: `${rerunWithActor} --yes`,
				message: `Type the last 6 characters of the new account (${resolved.slug}) to accept the change:`,
				validate: (value) => {
					const trimmed = value?.trim() ?? "";
					if (trimmed.length === 0) {
						return "Enter the last 6 characters of the new receiving account.";
					}
					return undefined;
				},
			});
			if (entered.trim() !== expectedSuffix) {
				throw canceled();
			}
		}

		const acceptedAt = (deps.now ?? (() => new Date()))();
		const written = await opened.database.withConnection((query) =>
			writeAccountChangeTransaction(query, opened.database.dialect, {
				provider: resolved.provider,
				network: resolved.networkId,
				slug: resolved.slug,
				previousAccount,
				newAccount: envAddress,
				actor,
				acceptedAt,
			}),
		);

		const acceptedAtIso = acceptedAt.toISOString();
		const logError = deps.logError ?? defaultLogError;
		logError({
			level: "error",
			event: EventsEnum.PROVIDER_ACCOUNT_CHANGED,
			provider: resolved.provider,
			network: resolved.networkId,
			slug: resolved.slug,
			previousAccount,
			newAccount: envAddress,
			actor,
			acceptedAt: acceptedAtIso,
			message: `Receiving account for ${resolved.provider}/${resolved.networkId} (${resolved.slug}) changed from ${previousAccount ?? "(none)"} to ${envAddress} by ${actor}`,
		});

		input.output.success(
			`Accepted receiving account ${envAddress} for ${resolved.networkName} (${resolved.slug}). Restart the server to activate the new account.`,
		);

		return {
			result: {
				provider: resolved.provider,
				network: resolved.networkId,
				slug: resolved.slug,
				previousAccount,
				newAccount: envAddress,
				actor,
				acceptedAt: acceptedAtIso,
				eventId: written.eventId,
				auditLogId: written.auditLogId,
			},
			warnings: opened.warnings,
		};
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw new CliError({
			reason: "internal_error",
			message: `Failed to accept receiving account for ${resolved.slug}.`,
			rows: [
				[
					"Cause",
					plain(error instanceof Error ? error.message : String(error)),
				],
			],
		});
	} finally {
		await opened.database.close().catch(() => undefined);
	}
};

export default defineCommand({
	name: "accept-account",
	summary: "Accept a changed receiving account for a provider network",
	context: ["billing-file", "database"],
	args: {
		slug: {
			summary: "Network slug whose receiving account changed, such as base",
			required: true,
		},
	},
	options: {
		actor: {
			type: "string",
			hint: "<ID>",
			required: true,
			summary:
				"Operator identifier recording the change (3-64 characters, not starting with studio:)",
		},
		account: {
			type: "string",
			hint: "<ADDRESS>",
			summary:
				"New receiving account address (required with --yes for non-interactive use)",
		},
		yes: {
			type: "boolean",
			short: "y",
			summary: "Accept without prompting (requires --account <ADDRESS>)",
		},
	},
	examples: [
		"npx @senly/cli providers accept-account base --actor alice",
		"npx @senly/cli providers accept-account base --actor alice --yes --account 0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
	],
	notes: [
		"Prints the current pinned account and the new environment account before updating provider_network_accounts.",
		"Interactive runs require typing the last 6 characters of the new address. Non-interactive runs require both --yes and --account.",
		"Emits a provider.account_changed event, writes an audit log entry, and logs an error-level record. Restart the server afterward.",
	],
	result: t.object({
		provider: t.string("Provider adapter ID"),
		network: t.string("Network ID"),
		slug: t.string("Network slug"),
		previousAccount: t.nullable(
			t.string("Previously pinned receiving account"),
		),
		newAccount: t.string("Newly accepted receiving account"),
		actor: t.string("Operator actor who accepted the account"),
		acceptedAt: t.string("ISO timestamp when the account was accepted"),
		eventId: t.string("ID of the emitted provider.account_changed event"),
		auditLogId: t.string("ID of the written audit log entry"),
	}),
	run: async ({ args, options, cwd, output, prompts }) => {
		const { result, warnings } = await runAcceptAccount({
			slug: args.slug,
			actor: options.actor,
			yes: options.yes,
			account: options.account,
			cwd,
			config: options.config,
			output,
			prompts,
		});
		return { json: { ...result }, warnings };
	},
});
