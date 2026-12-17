import { randomUUID } from "node:crypto";

import * as z from "zod";

import { getCurrentAdapter, runInSavepoint } from "@/core/context";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type { DBAdapter } from "@/core/types/db/adapter";

import type {
	TelegramChannelBinding,
	TelegramChannelGrant,
	TelegramCustomerLink,
	TelegramGrantStatus,
} from "./types";

type AdapterModel = Parameters<DBAdapter["findOne"]>[0]["model"];

// SAFETY: plugin tables are registered into the DBAdapter at runtime by the plugin loader.
const LINKS_MODEL = "telegram_customer_links" as AdapterModel;
// SAFETY: plugin tables are registered into the DBAdapter at runtime by the plugin loader.
const TOKENS_MODEL = "telegram_link_tokens" as AdapterModel;
// SAFETY: plugin tables are registered into the DBAdapter at runtime by the plugin loader.
const CHANNELS_MODEL = "telegram_benefit_channels" as AdapterModel;
// SAFETY: plugin tables are registered into the DBAdapter at runtime by the plugin loader.
const GRANTS_MODEL = "telegram_channel_grants" as AdapterModel;
// SAFETY: plugin tables are registered into the DBAdapter at runtime by the plugin loader.
const UPDATES_MODEL = "telegram_inbound_updates" as AdapterModel;

const ACTIVE_GRANT_STATUSES: readonly TelegramGrantStatus[] = [
	"invited",
	"joined",
];

interface TelegramLinkUpdate {
	customer_id?: string;
	telegram_user_id?: string;
	username?: string | null;
	phone_number?: string | null;
	updated_at: Date;
}

interface TelegramGrantUpdate {
	telegram_user_id?: string | null;
	invite_url?: string | null;
	status?: TelegramGrantStatus;
	failure_reason?: string | null;
	expires_at?: Date | null;
	updated_at: Date;
}

const dateValueSchema = z.union([z.date(), z.string()]);

const linkRowSchema = z.object({
	id: z.string(),
	customer_id: z.string(),
	telegram_user_id: z.string(),
	username: z.string().nullable().optional(),
	phone_number: z.string().nullable().optional(),
	created_at: dateValueSchema,
	updated_at: dateValueSchema.optional(),
});

const tokenRowSchema = z.object({
	id: z.string(),
	token_hash: z.string(),
	customer_id: z.string(),
	expires_at: dateValueSchema,
	consumed_at: dateValueSchema.nullable().optional(),
	created_at: dateValueSchema,
});

const channelRowSchema = z.object({
	id: z.string(),
	benefit_id: z.string(),
	chat_id: z.string(),
	title: z.string().nullable().optional(),
	remove_on_revoke: z.union([z.boolean(), z.number()]).nullable().optional(),
	created_at: dateValueSchema,
});

const grantRowSchema = z.object({
	id: z.string(),
	benefit_grant_id: z.string(),
	benefit_id: z.string(),
	customer_id: z.string(),
	chat_id: z.string(),
	telegram_user_id: z.string().nullable().optional(),
	invite_url: z.string().nullable().optional(),
	status: z.enum(["pending_link", "invited", "joined", "revoked", "failed"]),
	failure_reason: z.string().nullable().optional(),
	expires_at: dateValueSchema.nullable().optional(),
	created_at: dateValueSchema,
	updated_at: dateValueSchema.optional(),
});

const toIso = (value: Date | string): string =>
	value instanceof Date ? value.toISOString() : new Date(value).toISOString();

const toIsoOrNull = (value: Date | string | null | undefined): string | null =>
	value ? toIso(value) : null;

const toDate = (value: Date | string): Date =>
	value instanceof Date ? value : new Date(value);

const newPrefixedId = (prefix: string): string =>
	`${prefix}_${randomUUID().replace(/-/g, "")}`;

const mapLinkRow = (raw: unknown): TelegramCustomerLink => {
	const row = linkRowSchema.parse(raw);
	return {
		id: row.id,
		customerId: row.customer_id,
		telegramUserId: row.telegram_user_id,
		username: row.username ?? null,
		phoneNumber: row.phone_number ?? null,
		createdAt: toIso(row.created_at),
	};
};

const mapChannelRow = (raw: unknown): TelegramChannelBinding => {
	const row = channelRowSchema.parse(raw);
	const removeOnRevoke =
		row.remove_on_revoke === null || row.remove_on_revoke === undefined
			? null
			: Boolean(row.remove_on_revoke);
	return {
		id: row.id,
		benefitId: row.benefit_id,
		chatId: row.chat_id,
		title: row.title ?? null,
		removeOnRevoke,
		createdAt: toIso(row.created_at),
	};
};

const mapGrantRow = (raw: unknown): TelegramChannelGrant => {
	const row = grantRowSchema.parse(raw);
	return {
		id: row.id,
		benefitGrantId: row.benefit_grant_id,
		benefitId: row.benefit_id,
		customerId: row.customer_id,
		chatId: row.chat_id,
		telegramUserId: row.telegram_user_id ?? null,
		inviteUrl: row.invite_url ?? null,
		status: row.status,
		expiresAt: toIsoOrNull(row.expires_at),
		createdAt: toIso(row.created_at),
	};
};

export const findTelegramLinkByCustomer = async (
	adapter: DBAdapter,
	customerId: string,
): Promise<TelegramCustomerLink | null> => {
	const db = await getCurrentAdapter(adapter);
	const row = await db.findOne({
		model: LINKS_MODEL,
		where: [{ field: "customer_id", value: customerId }],
	});
	return row ? mapLinkRow(row) : null;
};

export const findTelegramLinkByUser = async (
	adapter: DBAdapter,
	telegramUserId: string,
): Promise<TelegramCustomerLink | null> => {
	const db = await getCurrentAdapter(adapter);
	const row = await db.findOne({
		model: LINKS_MODEL,
		where: [{ field: "telegram_user_id", value: telegramUserId }],
	});
	return row ? mapLinkRow(row) : null;
};

export const upsertTelegramCustomerLink = async (
	adapter: DBAdapter,
	input: {
		customerId: string;
		telegramUserId: string;
		username?: string | null | undefined;
		phoneNumber?: string | null | undefined;
	},
	now: Date,
): Promise<TelegramCustomerLink> => {
	const db = await getCurrentAdapter(adapter);
	const rawByCustomer = await db.findOne({
		model: LINKS_MODEL,
		where: [{ field: "customer_id", value: input.customerId }],
	});
	const rawByUser = await db.findOne({
		model: LINKS_MODEL,
		where: [{ field: "telegram_user_id", value: input.telegramUserId }],
	});

	const byCustomer = rawByCustomer ? linkRowSchema.parse(rawByCustomer) : null;
	const byUser = rawByUser ? linkRowSchema.parse(rawByUser) : null;

	if (byUser && byCustomer && byUser.id !== byCustomer.id) {
		await db.delete({
			model: LINKS_MODEL,
			where: [{ field: "id", value: byUser.id }],
		});
	}

	const target = byCustomer ?? byUser;
	if (target) {
		const update: TelegramLinkUpdate = {
			customer_id: input.customerId,
			telegram_user_id: input.telegramUserId,
			updated_at: now,
		};
		if (input.username !== undefined) {
			update.username = input.username;
		}
		if (
			input.phoneNumber !== undefined ||
			target.telegram_user_id !== input.telegramUserId
		) {
			update.phone_number = input.phoneNumber ?? null;
		}
		const updated = await db.update({
			model: LINKS_MODEL,
			where: [{ field: "id", value: target.id }],
			update,
		});
		return mapLinkRow(updated ?? target);
	}

	try {
		const created = await runInSavepoint(() =>
			db.create({
				model: LINKS_MODEL,
				forceAllowId: true,
				data: {
					id: newPrefixedId("tgl"),
					customer_id: input.customerId,
					telegram_user_id: input.telegramUserId,
					username: input.username ?? null,
					phone_number: input.phoneNumber ?? null,
					created_at: now,
					updated_at: now,
				},
			}),
		);
		return mapLinkRow(created);
	} catch (error) {
		if (isUniqueConstraintViolation(error)) {
			const racedRaw =
				(await db.findOne({
					model: LINKS_MODEL,
					where: [{ field: "customer_id", value: input.customerId }],
				})) ??
				(await db.findOne({
					model: LINKS_MODEL,
					where: [{ field: "telegram_user_id", value: input.telegramUserId }],
				}));
			if (racedRaw) {
				const raced = linkRowSchema.parse(racedRaw);
				const update: TelegramLinkUpdate = {
					customer_id: input.customerId,
					telegram_user_id: input.telegramUserId,
					updated_at: now,
				};
				if (input.username !== undefined) update.username = input.username;
				if (
					input.phoneNumber !== undefined ||
					raced.telegram_user_id !== input.telegramUserId
				) {
					update.phone_number = input.phoneNumber ?? null;
				}
				const updated = await db.update({
					model: LINKS_MODEL,
					where: [{ field: "id", value: raced.id }],
					update,
				});
				return mapLinkRow(updated ?? raced);
			}
		}
		throw error;
	}
};

export const updateTelegramLinkPhone = async (
	adapter: DBAdapter,
	telegramUserId: string,
	phoneNumber: string,
	username: string | null | undefined,
	now: Date,
): Promise<TelegramCustomerLink | null> => {
	const db = await getCurrentAdapter(adapter);
	const raw = await db.findOne({
		model: LINKS_MODEL,
		where: [{ field: "telegram_user_id", value: telegramUserId }],
	});
	if (!raw) return null;
	const existing = linkRowSchema.parse(raw);

	const update: TelegramLinkUpdate = {
		phone_number: phoneNumber,
		updated_at: now,
	};
	if (username !== undefined) {
		update.username = username;
	}
	const updated = await db.update({
		model: LINKS_MODEL,
		where: [{ field: "id", value: existing.id }],
		update,
	});
	return mapLinkRow(updated ?? existing);
};

export const deleteTelegramLinkByCustomer = async (
	adapter: DBAdapter,
	customerId: string,
): Promise<boolean> => {
	const db = await getCurrentAdapter(adapter);
	const raw = await db.findOne({
		model: LINKS_MODEL,
		where: [{ field: "customer_id", value: customerId }],
	});
	if (!raw) return false;
	const existing = linkRowSchema.parse(raw);
	await db.delete({
		model: LINKS_MODEL,
		where: [{ field: "id", value: existing.id }],
	});
	return true;
};

export const createTelegramLinkToken = async (
	adapter: DBAdapter,
	input: {
		tokenHash: string;
		customerId: string;
		expiresAt: Date;
	},
	now: Date,
): Promise<{ id: string; expiresAt: string }> => {
	const db = await getCurrentAdapter(adapter);
	const created = tokenRowSchema.parse(
		await db.create({
			model: TOKENS_MODEL,
			forceAllowId: true,
			data: {
				id: newPrefixedId("tgt"),
				token_hash: input.tokenHash,
				customer_id: input.customerId,
				expires_at: input.expiresAt,
				consumed_at: null,
				created_at: now,
			},
		}),
	);
	return {
		id: created.id,
		expiresAt: toIso(created.expires_at),
	};
};

export const consumeTelegramLinkToken = async (
	adapter: DBAdapter,
	tokenHash: string,
	now: Date,
): Promise<
	| { status: "ok"; customerId: string }
	| { status: "expired" }
	| { status: "invalid" }
> => {
	const db = await getCurrentAdapter(adapter);
	const raw = await db.findOne({
		model: TOKENS_MODEL,
		where: [{ field: "token_hash", value: tokenHash }],
	});
	if (!raw) {
		return { status: "invalid" };
	}
	const row = tokenRowSchema.parse(raw);
	if (row.consumed_at !== null && row.consumed_at !== undefined) {
		return { status: "invalid" };
	}
	if (toDate(row.expires_at).getTime() <= now.getTime()) {
		return { status: "expired" };
	}

	const updated = await db.update({
		model: TOKENS_MODEL,
		where: [
			{ field: "id", value: row.id },
			{ field: "consumed_at", value: null },
		],
		update: {
			consumed_at: now,
		},
	});
	if (!updated) {
		return { status: "invalid" };
	}
	return { status: "ok", customerId: row.customer_id };
};

export const upsertBenefitChannel = async (
	adapter: DBAdapter,
	input: {
		benefitId: string;
		chatId: string;
		title: string | null;
		removeOnRevoke: boolean | null;
	},
	now: Date,
): Promise<TelegramChannelBinding> => {
	const db = await getCurrentAdapter(adapter);
	const raw = await db.findOne({
		model: CHANNELS_MODEL,
		where: [{ field: "benefit_id", value: input.benefitId }],
	});
	if (raw) {
		const existing = channelRowSchema.parse(raw);
		const updated = await db.update({
			model: CHANNELS_MODEL,
			where: [{ field: "id", value: existing.id }],
			update: {
				chat_id: input.chatId,
				title: input.title,
				remove_on_revoke: input.removeOnRevoke,
			},
		});
		return mapChannelRow(updated ?? existing);
	}

	try {
		const created = await db.create({
			model: CHANNELS_MODEL,
			forceAllowId: true,
			data: {
				id: newPrefixedId("tgc"),
				benefit_id: input.benefitId,
				chat_id: input.chatId,
				title: input.title,
				remove_on_revoke: input.removeOnRevoke,
				created_at: now,
			},
		});
		return mapChannelRow(created);
	} catch (error) {
		if (isUniqueConstraintViolation(error)) {
			const racedRaw = await db.findOne({
				model: CHANNELS_MODEL,
				where: [{ field: "benefit_id", value: input.benefitId }],
			});
			if (racedRaw) {
				const raced = channelRowSchema.parse(racedRaw);
				const updated = await db.update({
					model: CHANNELS_MODEL,
					where: [{ field: "id", value: raced.id }],
					update: {
						chat_id: input.chatId,
						title: input.title,
						remove_on_revoke: input.removeOnRevoke,
					},
				});
				return mapChannelRow(updated ?? raced);
			}
		}
		throw error;
	}
};

export const findBenefitChannelByBenefitId = async (
	adapter: DBAdapter,
	benefitId: string,
): Promise<TelegramChannelBinding | null> => {
	const db = await getCurrentAdapter(adapter);
	const row = await db.findOne({
		model: CHANNELS_MODEL,
		where: [{ field: "benefit_id", value: benefitId }],
	});
	return row ? mapChannelRow(row) : null;
};

export const deleteBenefitChannel = async (
	adapter: DBAdapter,
	benefitId: string,
): Promise<boolean> => {
	const db = await getCurrentAdapter(adapter);
	const raw = await db.findOne({
		model: CHANNELS_MODEL,
		where: [{ field: "benefit_id", value: benefitId }],
	});
	if (!raw) return false;
	const existing = channelRowSchema.parse(raw);
	await db.delete({
		model: CHANNELS_MODEL,
		where: [{ field: "id", value: existing.id }],
	});
	return true;
};

export const listBenefitChannels = async (
	adapter: DBAdapter,
): Promise<TelegramChannelBinding[]> => {
	const db = await getCurrentAdapter(adapter);
	const rows = await db.findMany({
		model: CHANNELS_MODEL,
		sortBy: { field: "created_at", direction: "desc" },
	});
	return rows.map(mapChannelRow);
};

export const upsertChannelGrant = async (
	adapter: DBAdapter,
	input: {
		benefitGrantId: string;
		benefitId: string;
		customerId: string;
		chatId: string;
		telegramUserId: string | null;
		status: TelegramGrantStatus;
	},
	now: Date,
): Promise<TelegramChannelGrant> => {
	const db = await getCurrentAdapter(adapter);
	const raw = await db.findOne({
		model: GRANTS_MODEL,
		where: [
			{ field: "benefit_grant_id", value: input.benefitGrantId },
			{ field: "chat_id", value: input.chatId },
		],
	});
	// A replay of onBenefitGranted must never reset a joined or revoked grant.
	if (raw) return mapGrantRow(raw);

	try {
		const created = await db.create({
			model: GRANTS_MODEL,
			forceAllowId: true,
			data: {
				id: newPrefixedId("tgg"),
				benefit_grant_id: input.benefitGrantId,
				benefit_id: input.benefitId,
				customer_id: input.customerId,
				chat_id: input.chatId,
				telegram_user_id: input.telegramUserId,
				invite_url: null,
				status: input.status,
				failure_reason: null,
				expires_at: null,
				created_at: now,
				updated_at: now,
			},
		});
		return mapGrantRow(created);
	} catch (error) {
		if (isUniqueConstraintViolation(error)) {
			const racedRaw = await db.findOne({
				model: GRANTS_MODEL,
				where: [
					{ field: "benefit_grant_id", value: input.benefitGrantId },
					{ field: "chat_id", value: input.chatId },
				],
			});
			if (racedRaw) return mapGrantRow(racedRaw);
		}
		throw error;
	}
};

export const findChannelGrantById = async (
	adapter: DBAdapter,
	id: string,
): Promise<TelegramChannelGrant | null> => {
	const db = await getCurrentAdapter(adapter);
	// A link webhook can enqueue its job just before commit. Wait for the
	// pending grant's new recipient to become visible before processing it.
	const [row] = await db.findMany({
		lock: "share",
		limit: 1,
		model: GRANTS_MODEL,
		where: [{ field: "id", value: id }],
	});
	return row ? mapGrantRow(row) : null;
};

export const findChannelGrantByBenefitGrantId = async (
	adapter: DBAdapter,
	benefitGrantId: string,
): Promise<TelegramChannelGrant | null> => {
	const db = await getCurrentAdapter(adapter);
	const row = await db.findOne({
		model: GRANTS_MODEL,
		where: [{ field: "benefit_grant_id", value: benefitGrantId }],
	});
	return row ? mapGrantRow(row) : null;
};

export const findChannelGrantByInviteUrl = async (
	adapter: DBAdapter,
	inviteUrl: string,
): Promise<TelegramChannelGrant | null> => {
	const db = await getCurrentAdapter(adapter);
	const row = await db.findOne({
		model: GRANTS_MODEL,
		where: [{ field: "invite_url", value: inviteUrl }],
	});
	return row ? mapGrantRow(row) : null;
};

export const findPendingChannelGrantsByCustomer = async (
	adapter: DBAdapter,
	customerId: string,
): Promise<TelegramChannelGrant[]> => {
	const db = await getCurrentAdapter(adapter);
	const rows = await db.findMany({
		model: GRANTS_MODEL,
		where: [
			{ field: "customer_id", value: customerId },
			{ field: "status", value: "pending_link" },
		],
	});
	return rows.map(mapGrantRow);
};

export const listChannelGrants = async (
	adapter: DBAdapter,
	query: {
		customerId?: string | undefined;
		chatId?: string | undefined;
		status?: TelegramGrantStatus | undefined;
	},
): Promise<TelegramChannelGrant[]> => {
	const db = await getCurrentAdapter(adapter);
	const where: { field: string; value: string }[] = [];
	if (query.customerId) {
		where.push({ field: "customer_id", value: query.customerId });
	}
	if (query.chatId) {
		where.push({ field: "chat_id", value: query.chatId });
	}
	if (query.status) {
		where.push({ field: "status", value: query.status });
	}

	const rows = await db.findMany({
		model: GRANTS_MODEL,
		where: where.length > 0 ? where : undefined,
		sortBy: { field: "created_at", direction: "desc" },
	});
	return rows.map(mapGrantRow);
};

export const updateChannelGrant = async (
	adapter: DBAdapter,
	grantId: string,
	patch: {
		telegramUserId?: string | null | undefined;
		inviteUrl?: string | null | undefined;
		status?: TelegramGrantStatus | undefined;
		failureReason?: string | null | undefined;
		expiresAt?: Date | null | undefined;
	},
	now: Date,
	expected?: Pick<TelegramChannelGrant, "status" | "inviteUrl">,
): Promise<TelegramChannelGrant | null> => {
	const db = await getCurrentAdapter(adapter);
	const update: TelegramGrantUpdate = { updated_at: now };
	if (patch.telegramUserId !== undefined) {
		update.telegram_user_id = patch.telegramUserId;
	}
	if (patch.inviteUrl !== undefined) {
		update.invite_url = patch.inviteUrl;
	}
	if (patch.status !== undefined) {
		update.status = patch.status;
	}
	if (patch.failureReason !== undefined) {
		update.failure_reason = patch.failureReason;
	}
	if (patch.expiresAt !== undefined) {
		update.expires_at = patch.expiresAt;
	}
	const updated = await db.update({
		model: GRANTS_MODEL,
		where: [
			{ field: "id", value: grantId },
			...(expected
				? [
						{ field: "status", value: expected.status },
						{ field: "invite_url", value: expected.inviteUrl },
					]
				: []),
		],
		update,
	});
	return updated ? mapGrantRow(updated) : null;
};

export const hasOtherActiveGrantForCustomerChat = async (
	adapter: DBAdapter,
	customerId: string,
	chatId: string,
	excludeGrantId: string,
): Promise<boolean> => {
	const db = await getCurrentAdapter(adapter);
	const rows = await db.findMany({
		model: GRANTS_MODEL,
		where: [
			{ field: "customer_id", value: customerId },
			{ field: "chat_id", value: chatId },
		],
	});
	return rows
		.map(mapGrantRow)
		.some(
			(row) =>
				row.id !== excludeGrantId && ACTIVE_GRANT_STATUSES.includes(row.status),
		);
};

export const recordInboundUpdateOnce = async (
	adapter: DBAdapter,
	updateId: number,
	now: Date,
): Promise<boolean> => {
	const db = await getCurrentAdapter(adapter);
	const existing = await db.findOne({
		model: UPDATES_MODEL,
		where: [{ field: "update_id", value: updateId }],
	});
	if (existing) return false;

	try {
		await runInSavepoint(() =>
			db.create({
				model: UPDATES_MODEL,
				data: {
					update_id: updateId,
					received_at: now,
				},
			}),
		);
		return true;
	} catch {
		const raceCheck = await db.findOne({
			model: UPDATES_MODEL,
			where: [{ field: "update_id", value: updateId }],
		});
		if (raceCheck) return false;
		throw new Error(
			`Failed to record Telegram inbound update '${String(updateId)}'`,
		);
	}
};
