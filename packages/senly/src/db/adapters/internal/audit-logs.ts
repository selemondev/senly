import type { AuditAction, AuditActor } from "@senly/shared";

import {
	normalizeRedactionKey,
	PAYER_IDENTIFIER_KEYS,
	REDACTED,
} from "@/core/api/utils/redaction-keys";
import { noteAuditLog } from "@/core/audit/audit-coverage";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { auditLogResponse } from "@/core/db/adapters/internal/responses/delivery";
import type { InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";

const redactAuditPayerFields = <T>(node: T): T => {
	if (Array.isArray(node)) {
		let changed = false;
		const next = node.map((item) => {
			const scrubbed = redactAuditPayerFields(item);
			if (scrubbed !== item) changed = true;
			return scrubbed;
		});
		// SAFETY: Array.isArray confirms `node` is an array; mapping leaves preserves T.
		return (changed ? next : node) as T;
	}
	if (
		node !== null &&
		node !== undefined &&
		Object.prototype.toString.call(node) === "[object Object]"
	) {
		let changed = false;
		const entries = Object.entries(node).map(([key, value]) => {
			if (PAYER_IDENTIFIER_KEYS.has(normalizeRedactionKey(key))) {
				changed = true;
				return [key, REDACTED] as const;
			}
			const scrubbed = redactAuditPayerFields(value);
			if (scrubbed !== value) changed = true;
			return [key, scrubbed] as const;
		});
		// SAFETY: tag check confirms `node` is a plain object; redacting payer key leaves preserves T.
		return (changed ? Object.fromEntries(entries) : node) as T;
	}
	return node;
};

type AuditLogsMethodKeys =
	| "createAuditLog"
	| "findAuditLogById"
	| "listAuditLogs";

export const createAuditLogsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, AuditLogsMethodKeys> => {
	const { create, cursorPage, findOne } = ctx;

	return {
		createAuditLog: async (log) => {
			const result = await create("audit_logs", {
				// SAFETY: audit log callers pass AuditAction enum values.
				action: log.action as AuditAction,
				// SAFETY: audit log callers pass AuditActor enum values.
				actor_type: log.actor_type as AuditActor,
				actor_id: log.actor_id,
				object_type: log.object_type,
				object_id: log.object_id,
				changes:
					log.changes !== undefined
						? redactAuditPayerFields(log.changes)
						: undefined,
				ip_address: log.ip_address,
				user_agent: log.user_agent,
				api_version: log.api_version,
				metadata: redactAuditPayerFields(log.metadata ?? {}),
			});
			noteAuditLog(log.object_id);
			return auditLogResponse(result);
		},

		findAuditLogById: async (logId) => {
			const result = await findOne("audit_logs", [
				{ field: "id", value: logId },
			]);
			if (!result) return null;
			return auditLogResponse(result);
		},

		listAuditLogs: async (limit, startingAfter, endingBefore, where) => {
			const filters: Where[] = [];
			if (where?.action) filters.push({ field: "action", value: where.action });
			if (where?.actor_type)
				filters.push({ field: "actor_type", value: where.actor_type });
			if (where?.actor_id)
				filters.push({ field: "actor_id", value: where.actor_id });
			if (where?.object_type)
				filters.push({ field: "object_type", value: where.object_type });
			if (where?.object_id)
				filters.push({ field: "object_id", value: where.object_id });
			if (where?.created_gte)
				filters.push({
					field: "created_at",
					value: new Date(where.created_gte * 1000),
					operator: "gte",
				});
			if (where?.created_lte)
				filters.push({
					field: "created_at",
					value: new Date(where.created_lte * 1000),
					operator: "lte",
				});
			const { rows: results, hasMore } = await cursorPage(
				"audit_logs",
				filters,
				{
					limit,
					startingAfter,
					endingBefore,
				},
			);

			return {
				object: "list" as const,
				data: results.map(auditLogResponse),
				has_more: hasMore,
			};
		},
	};
};
