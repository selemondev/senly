import { AsyncLocalStorage } from "node:async_hooks";

import { AuditAction, AuditActor } from "@senly/shared";
import * as z from "zod";

import { stripPrefix } from "@/core/db/utils";
import type { InternalAdapter } from "@/core/types/context";

export const MONEY_AUDIT_OBJECT_TYPES: ReadonlySet<string> = new Set([
	"credit_note",
	"customer_balance_transaction",
	"invoice",
	"payment_intent",
	"payment_receipt",
	"payout",
	"refund",
	"subscription_seat",
	"vat_bad_debt_relief",
	"x402_payment",
]);

type AuditScope = { audited: Set<string>; parent: AuditScope | undefined };

const scopes = new AsyncLocalStorage<AuditScope>();

export const withAuditScope = <T>(
	run: (audited: ReadonlySet<string>) => Promise<T>,
): Promise<T> => {
	const scope: AuditScope = { audited: new Set(), parent: scopes.getStore() };
	return scopes.run(scope, () => run(scope.audited));
};

export const noteAuditLog = (objectId: string): void => {
	const key = stripPrefix(objectId);
	for (let scope = scopes.getStore(); scope; scope = scope.parent) {
		scope.audited.add(key);
	}
};

type AuditedEvent = {
	id: string;
	type: string;
	data: unknown;
	object_type: string | null;
	object_id: string | null;
	api_version: string;
	request_id: string | null;
};

const objectSchema = z.record(z.string(), z.unknown());

const ACTION_BY_VERB: ReadonlyMap<string, AuditAction> = new Map([
	["created", AuditAction.CREATE],
	["canceled", AuditAction.CANCEL],
	["deleted", AuditAction.DELETE],
]);

export const missingAudit = (
	event: AuditedEvent,
	audited: ReadonlySet<string>,
): Parameters<InternalAdapter["createAuditLog"]>[0] | null => {
	const { object_type: objectType, object_id: objectId } = event;
	if (objectType === null || objectId === null) return null;
	if (!MONEY_AUDIT_OBJECT_TYPES.has(objectType)) return null;
	if (audited.has(stripPrefix(objectId))) return null;
	const data = objectSchema.safeParse(event.data);
	const after = data.success
		? objectSchema.safeParse(data.data[objectType])
		: null;
	return {
		action:
			ACTION_BY_VERB.get(event.type.slice(event.type.lastIndexOf(".") + 1)) ??
			AuditAction.UPDATE,
		actor_type: event.request_id ? AuditActor.API : AuditActor.SYSTEM,
		object_type: objectType,
		object_id: objectId,
		changes: after?.success ? { after: after.data } : undefined,
		api_version: event.api_version,
		metadata: {
			event_id: event.id,
			event_type: event.type,
			request_id: event.request_id,
		},
	};
};
