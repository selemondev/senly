import { uuidv7 } from "uuidv7";
import * as z from "zod";

import { getCurrentAdapter } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type { DBAdapter, Where } from "@/core/types/db/adapter";

import { phoneToWaId } from "./crypto";
import { whatsappErrors } from "./errors";
import {
	WHATSAPP_SESSION_WINDOW_MS,
	type WhatsAppCustomerLink,
	type WhatsAppDelivery,
	type WhatsAppDeliveryStatus,
	type WhatsAppInboundKind,
	type WhatsAppMessageKind,
	type WhatsAppSendPayload,
} from "./types";

type AdapterModel = Parameters<DBAdapter["findOne"]>[0]["model"];

// SAFETY: `whatsapp_customer_links` is registered by this plugin's schema and is not in core `ModelMap`.
const LINKS_MODEL = "whatsapp_customer_links" as AdapterModel;
// SAFETY: `whatsapp_deliveries` is registered by this plugin's schema and is not in core `ModelMap`.
const DELIVERIES_MODEL = "whatsapp_deliveries" as AdapterModel;
// SAFETY: `whatsapp_inbound_events` is registered by this plugin's schema and is not in core `ModelMap`.
const INBOUND_MODEL = "whatsapp_inbound_events" as AdapterModel;

const DEFAULT_LIST_LIMIT = 25;
const MAX_LIST_LIMIT = 100;

const STATUS_RANK: Record<WhatsAppDeliveryStatus, number> = {
	queued: 0,
	sent: 1,
	delivered: 2,
	read: 3,
	failed: 1,
};

interface WhatsAppLinkUpdate {
	customer_id?: string;
	wa_id?: string;
	phone_number?: string;
	opted_in?: boolean;
	last_inbound_at?: Date;
	updated_at: Date;
}

interface WhatsAppDeliveryUpdate {
	status: Exclude<WhatsAppDeliveryStatus, "queued">;
	failure_code?: string;
	failure_message?: string | null;
	updated_at: Date;
}

const dateValueSchema = z.union([z.date(), z.string()]);

const linkRowSchema = z.object({
	id: z.string(),
	customer_id: z.string(),
	wa_id: z.string(),
	phone_number: z.string(),
	opted_in: z.union([z.boolean(), z.number()]),
	last_inbound_at: dateValueSchema.nullable().optional(),
	created_at: dateValueSchema,
	updated_at: dateValueSchema.optional(),
});

const deliveryRowSchema = z.object({
	id: z.string(),
	customer_id: z.string().nullable().optional(),
	to_phone: z.string(),
	message_kind: z.enum(["template", "text", "interactive"]),
	template_name: z.string().nullable().optional(),
	payload_json: z.unknown(),
	provider_message_id: z.string().nullable().optional(),
	status: z.enum(["queued", "sent", "delivered", "read", "failed"]),
	failure_code: z.string().nullable().optional(),
	failure_message: z.string().nullable().optional(),
	idempotency_key: z.string(),
	created_at: dateValueSchema,
	updated_at: dateValueSchema.optional(),
});

const toDate = (value: Date | string): Date =>
	value instanceof Date ? value : new Date(value);

const toIso = (value: Date | string): string => toDate(value).toISOString();

const toBool = (value: boolean | number): boolean => Boolean(value);

export const isSessionWindowOpen = (
	lastInboundAt: Date | string | null | undefined,
	at: Date = realClock.now(),
): boolean => {
	if (!lastInboundAt) return false;
	const elapsed = at.getTime() - toDate(lastInboundAt).getTime();
	return elapsed >= 0 && elapsed < WHATSAPP_SESSION_WINDOW_MS;
};

const mapLinkRow = (
	raw: unknown,
	at: Date = realClock.now(),
): WhatsAppCustomerLink => {
	const row = linkRowSchema.parse(raw);
	const lastInboundAt = row.last_inbound_at ? toIso(row.last_inbound_at) : null;
	return {
		id: row.id,
		customerId: row.customer_id,
		waId: row.wa_id,
		phoneNumber: row.phone_number,
		optedIn: toBool(row.opted_in),
		lastInboundAt,
		sessionWindowOpen: isSessionWindowOpen(lastInboundAt, at),
		createdAt: toIso(row.created_at),
	};
};

export interface StoredWhatsAppDelivery extends WhatsAppDelivery {
	payload: WhatsAppSendPayload;
	failureMessage: string | null;
	idempotencyKey: string;
}

const mapDeliveryRow = (raw: unknown): StoredWhatsAppDelivery => {
	const row = deliveryRowSchema.parse(raw);
	return {
		id: row.id,
		customerId: row.customer_id ?? null,
		toPhone: row.to_phone,
		messageKind: row.message_kind,
		templateName: row.template_name ?? null,
		// SAFETY: payload_json is written exclusively as WhatsAppSendPayload by createDelivery.
		// SAFETY: payload_json is written exclusively by this plugin as a serialized WhatsAppSendPayload.
		payload: row.payload_json as WhatsAppSendPayload,
		providerMessageId: row.provider_message_id ?? null,
		status: row.status,
		failureCode: row.failure_code ?? null,
		failureMessage: row.failure_message ?? null,
		idempotencyKey: row.idempotency_key,
		createdAt: toIso(row.created_at),
	};
};

export const toPublicDelivery = (
	stored: StoredWhatsAppDelivery,
): WhatsAppDelivery => ({
	id: stored.id,
	customerId: stored.customerId,
	toPhone: stored.toPhone,
	messageKind: stored.messageKind,
	templateName: stored.templateName,
	providerMessageId: stored.providerMessageId,
	status: stored.status,
	failureCode: stored.failureCode,
	createdAt: stored.createdAt,
});

const encodeCursor = (createdAt: string, id: string): string =>
	Buffer.from(JSON.stringify({ createdAt, id }), "utf8").toString("base64url");

const decodeCursor = (cursor: string): { createdAt: string; id: string } =>
	z
		.object({ createdAt: z.string(), id: z.string() })
		.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));

export const findLinkByCustomerId = async (
	adapter: DBAdapter,
	customerId: string,
	at: Date = realClock.now(),
): Promise<WhatsAppCustomerLink | null> => {
	const db = await getCurrentAdapter(adapter);
	const row = await db.findOne({
		model: LINKS_MODEL,
		where: [{ field: "customer_id", value: customerId }],
	});
	return row ? mapLinkRow(row, at) : null;
};

export const findLinkByWaId = async (
	adapter: DBAdapter,
	waId: string,
	at: Date = realClock.now(),
): Promise<WhatsAppCustomerLink | null> => {
	const db = await getCurrentAdapter(adapter);
	const row = await db.findOne({
		model: LINKS_MODEL,
		where: [{ field: "wa_id", value: waId }],
	});
	return row ? mapLinkRow(row, at) : null;
};

export const findLinkByPhone = async (
	adapter: DBAdapter,
	normalizedPhone: string,
	at: Date = realClock.now(),
): Promise<WhatsAppCustomerLink | null> => {
	const db = await getCurrentAdapter(adapter);
	const row = await db.findOne({
		model: LINKS_MODEL,
		where: [{ field: "phone_number", value: normalizedPhone }],
	});
	return row ? mapLinkRow(row, at) : null;
};

export const upsertCustomerLink = async (
	adapter: DBAdapter,
	input: {
		customerId: string;
		normalizedPhone: string;
		optedIn?: boolean | undefined;
		lastInboundAt?: Date | undefined;
	},
	at: Date = realClock.now(),
): Promise<WhatsAppCustomerLink> => {
	const db = await getCurrentAdapter(adapter);
	const waId = phoneToWaId(input.normalizedPhone);
	const existing = await findLinkByCustomerId(adapter, input.customerId, at);

	if (existing) {
		const update: WhatsAppLinkUpdate = {
			wa_id: waId,
			phone_number: input.normalizedPhone,
			updated_at: at,
		};
		if (input.optedIn !== undefined) update.opted_in = input.optedIn;
		if (input.lastInboundAt !== undefined) {
			update.last_inbound_at = input.lastInboundAt;
		}
		const updated = await db.update({
			model: LINKS_MODEL,
			where: [{ field: "id", value: existing.id }],
			update,
		});
		return mapLinkRow(updated, at);
	}

	const byWa = await findLinkByWaId(adapter, waId, at);
	if (byWa) {
		const update: WhatsAppLinkUpdate = {
			customer_id: input.customerId,
			phone_number: input.normalizedPhone,
			updated_at: at,
		};
		if (input.optedIn !== undefined) update.opted_in = input.optedIn;
		if (input.lastInboundAt !== undefined) {
			update.last_inbound_at = input.lastInboundAt;
		}
		const updated = await db.update({
			model: LINKS_MODEL,
			where: [{ field: "id", value: byWa.id }],
			update,
		});
		return mapLinkRow(updated, at);
	}

	try {
		const created = await db.create({
			model: LINKS_MODEL,
			data: {
				id: `wal_${uuidv7()}`,
				customer_id: input.customerId,
				wa_id: waId,
				phone_number: input.normalizedPhone,
				opted_in: input.optedIn ?? true,
				last_inbound_at: input.lastInboundAt ?? null,
				created_at: at,
				updated_at: at,
			},
		});
		return mapLinkRow(created, at);
	} catch (error) {
		if (isUniqueConstraintViolation(error)) {
			const raced =
				(await findLinkByCustomerId(adapter, input.customerId, at)) ??
				(await findLinkByWaId(adapter, waId, at));
			if (raced) {
				const update: WhatsAppLinkUpdate = {
					customer_id: input.customerId,
					wa_id: waId,
					phone_number: input.normalizedPhone,
					updated_at: at,
				};
				if (input.optedIn !== undefined) update.opted_in = input.optedIn;
				if (input.lastInboundAt !== undefined) {
					update.last_inbound_at = input.lastInboundAt;
				}
				const updated = await db.update({
					model: LINKS_MODEL,
					where: [{ field: "id", value: raced.id }],
					update,
				});
				return mapLinkRow(updated ?? raced, at);
			}
		}
		throw error;
	}
};

export const touchLinkInbound = async (
	adapter: DBAdapter,
	waId: string,
	at: Date = realClock.now(),
): Promise<WhatsAppCustomerLink | null> => {
	const db = await getCurrentAdapter(adapter);
	const existing = await findLinkByWaId(adapter, waId, at);
	if (!existing) return null;
	const updated = await db.update({
		model: LINKS_MODEL,
		where: [{ field: "id", value: existing.id }],
		update: {
			last_inbound_at: at,
			updated_at: at,
		},
	});
	return mapLinkRow(updated, at);
};

export const setLinkOptInStatus = async (
	adapter: DBAdapter,
	normalizedPhone: string,
	optedIn: boolean,
	at: Date = realClock.now(),
): Promise<WhatsAppCustomerLink> => {
	const db = await getCurrentAdapter(adapter);
	const existing =
		(await findLinkByPhone(adapter, normalizedPhone, at)) ??
		(await findLinkByWaId(adapter, phoneToWaId(normalizedPhone), at));
	if (!existing) {
		throw whatsappErrors.linkNotFound();
	}
	const updated = await db.update({
		model: LINKS_MODEL,
		where: [{ field: "id", value: existing.id }],
		update: {
			opted_in: optedIn,
			updated_at: at,
		},
	});
	return mapLinkRow(updated, at);
};

export const deleteLinkByCustomerId = async (
	adapter: DBAdapter,
	customerId: string,
): Promise<{ unlinked: boolean }> => {
	const db = await getCurrentAdapter(adapter);
	const existing = await findLinkByCustomerId(adapter, customerId);
	if (!existing) return { unlinked: false };
	await db.delete({
		model: LINKS_MODEL,
		where: [{ field: "id", value: existing.id }],
	});
	return { unlinked: true };
};

export const createOrGetDelivery = async (
	adapter: DBAdapter,
	input: {
		customerId: string | null;
		toPhone: string;
		messageKind: WhatsAppMessageKind;
		templateName?: string | null | undefined;
		payload: WhatsAppSendPayload;
		idempotencyKey: string;
	},
	at: Date = realClock.now(),
): Promise<{ delivery: StoredWhatsAppDelivery; created: boolean }> => {
	const db = await getCurrentAdapter(adapter);
	const existing = await db.findOne({
		model: DELIVERIES_MODEL,
		where: [{ field: "idempotency_key", value: input.idempotencyKey }],
	});
	if (existing) {
		return { delivery: mapDeliveryRow(existing), created: false };
	}

	try {
		const row = await db.create({
			model: DELIVERIES_MODEL,
			data: {
				id: `wad_${uuidv7()}`,
				customer_id: input.customerId,
				to_phone: input.toPhone,
				message_kind: input.messageKind,
				template_name: input.templateName ?? null,
				payload_json: input.payload,
				provider_message_id: null,
				status: "queued",
				failure_code: null,
				failure_message: null,
				idempotency_key: input.idempotencyKey,
				created_at: at,
				updated_at: at,
			},
		});
		return { delivery: mapDeliveryRow(row), created: true };
	} catch (error) {
		if (isUniqueConstraintViolation(error)) {
			const replayed = await db.findOne({
				model: DELIVERIES_MODEL,
				where: [{ field: "idempotency_key", value: input.idempotencyKey }],
			});
			if (replayed) {
				return { delivery: mapDeliveryRow(replayed), created: false };
			}
		}
		throw error;
	}
};

export const findDeliveryById = async (
	adapter: DBAdapter,
	deliveryId: string,
): Promise<StoredWhatsAppDelivery | null> => {
	const db = await getCurrentAdapter(adapter);
	const row = await db.findOne({
		model: DELIVERIES_MODEL,
		where: [{ field: "id", value: deliveryId }],
	});
	return row ? mapDeliveryRow(row) : null;
};

export const markDeliverySent = async (
	adapter: DBAdapter,
	deliveryId: string,
	providerMessageId: string,
	at: Date = realClock.now(),
): Promise<StoredWhatsAppDelivery> => {
	const db = await getCurrentAdapter(adapter);
	const updated = await db.update({
		model: DELIVERIES_MODEL,
		where: [{ field: "id", value: deliveryId }],
		update: {
			provider_message_id: providerMessageId,
			status: "sent",
			updated_at: at,
		},
	});
	return mapDeliveryRow(updated);
};

export const markDeliveryFailed = async (
	adapter: DBAdapter,
	deliveryId: string,
	failureCode: string,
	failureMessage: string | null,
	at: Date = realClock.now(),
): Promise<StoredWhatsAppDelivery> => {
	const db = await getCurrentAdapter(adapter);
	const updated = await db.update({
		model: DELIVERIES_MODEL,
		where: [{ field: "id", value: deliveryId }],
		update: {
			status: "failed",
			failure_code: failureCode.slice(0, 64),
			failure_message: failureMessage ? failureMessage.slice(0, 500) : null,
			updated_at: at,
		},
	});
	return mapDeliveryRow(updated);
};

export const applyDeliveryStatusWebhook = async (
	adapter: DBAdapter,
	input: {
		providerMessageId: string;
		status: Exclude<WhatsAppDeliveryStatus, "queued">;
		failureCode?: string | null | undefined;
		failureMessage?: string | null | undefined;
	},
	at: Date = realClock.now(),
): Promise<{
	delivery: StoredWhatsAppDelivery;
	transitioned: boolean;
} | null> => {
	const db = await getCurrentAdapter(adapter);
	const row = await db.findOne({
		model: DELIVERIES_MODEL,
		where: [{ field: "provider_message_id", value: input.providerMessageId }],
	});
	if (!row) return null;

	const current = mapDeliveryRow(row);
	if (current.status === input.status) {
		return { delivery: current, transitioned: false };
	}

	if (
		input.status === "failed" &&
		(current.status === "delivered" || current.status === "read")
	) {
		return { delivery: current, transitioned: false };
	}

	if (
		input.status !== "failed" &&
		current.status !== "failed" &&
		STATUS_RANK[input.status] <= STATUS_RANK[current.status]
	) {
		return { delivery: current, transitioned: false };
	}

	const update: WhatsAppDeliveryUpdate = {
		status: input.status,
		updated_at: at,
	};
	if (input.status === "failed") {
		update.failure_code = (input.failureCode ?? "PROVIDER_FAILED").slice(0, 64);
		update.failure_message = input.failureMessage
			? input.failureMessage.slice(0, 500)
			: null;
	}

	const updated = await db.update({
		model: DELIVERIES_MODEL,
		where: [{ field: "id", value: current.id }],
		update,
	});
	return { delivery: mapDeliveryRow(updated), transitioned: true };
};

export const listDeliveries = async (
	adapter: DBAdapter,
	input: {
		customerId?: string | undefined;
		status?: WhatsAppDeliveryStatus | undefined;
		limit?: number | undefined;
		cursor?: string | undefined;
	} = {},
): Promise<{ data: WhatsAppDelivery[]; nextCursor: string | null }> => {
	const db = await getCurrentAdapter(adapter);
	const limit = Math.min(
		Math.max(input.limit ?? DEFAULT_LIST_LIMIT, 1),
		MAX_LIST_LIMIT,
	);
	const where: Where[] = [];
	if (input.customerId) {
		where.push({ field: "customer_id", value: input.customerId });
	}
	if (input.status) {
		where.push({ field: "status", value: input.status });
	}

	const rows = await db.findMany({
		model: DELIVERIES_MODEL,
		where: where.length > 0 ? where : undefined,
		sortBy: { field: "created_at", direction: "desc" },
	});

	let mapped = rows.map(mapDeliveryRow).sort((a, b) => {
		const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
		return diff !== 0 ? diff : b.id.localeCompare(a.id);
	});

	if (input.cursor) {
		const cursor = decodeCursor(input.cursor);
		const cursorTs = Date.parse(cursor.createdAt);
		mapped = mapped.filter((item) => {
			const ts = Date.parse(item.createdAt);
			return ts < cursorTs || (ts === cursorTs && item.id < cursor.id);
		});
	}

	const page = mapped.slice(0, limit);
	const hasMore = mapped.length > limit;
	const last = page[page.length - 1];
	const nextCursor =
		hasMore && last ? encodeCursor(last.createdAt, last.id) : null;

	return {
		data: page.map(toPublicDelivery),
		nextCursor,
	};
};

export const recordInboundEventOnce = async (
	adapter: DBAdapter,
	input: {
		providerMessageId: string;
		waId: string;
		eventKind: WhatsAppInboundKind;
	},
	at: Date = realClock.now(),
): Promise<boolean> => {
	const db = await getCurrentAdapter(adapter);
	const existing = await db.findOne({
		model: INBOUND_MODEL,
		where: [{ field: "provider_message_id", value: input.providerMessageId }],
	});
	if (existing) return false;

	try {
		await db.create({
			model: INBOUND_MODEL,
			data: {
				id: `wai_${uuidv7()}`,
				provider_message_id: input.providerMessageId,
				wa_id: input.waId,
				event_kind: input.eventKind,
				received_at: at,
			},
		});
		return true;
	} catch (error) {
		if (isUniqueConstraintViolation(error)) {
			return false;
		}
		throw error;
	}
};
