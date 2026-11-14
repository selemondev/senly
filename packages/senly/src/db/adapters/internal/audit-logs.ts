import type { AuditAction, AuditActor } from "@senly/shared";

import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { auditLogResponse } from "@/core/db/adapters/internal/responses/delivery";
import type { InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";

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
				action: log.action as AuditAction,
				actor_type: log.actor_type as AuditActor,
				actor_id: log.actor_id,
				object_type: log.object_type,
				object_id: log.object_id,
				changes: log.changes,
				ip_address: log.ip_address,
				user_agent: log.user_agent,
				api_version: log.api_version,
				metadata: log.metadata ?? {},
			});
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
