import { randomUUID } from "node:crypto";

import type { PaybillRegistration } from "@senly/provider/daraja";
import { AuditAction, AuditActor } from "@senly/shared";

import type { Database } from "./database";

const OBJECT_TYPE = "paybill_url_registration";

export interface StoredPaybillRegistration {
	shortCode: string;
	baseURL: string | null;
	validationURL?: string | null;
	confirmationURL?: string | null;
	recordedAt: Date;
}

export const recordPaybillRegistration = async (
	database: Database,
	registration: Extract<PaybillRegistration, { status: "registered" }>,
	recordedAt: Date,
): Promise<void> => {
	const postgres = database.dialect === "postgres";
	const metadata = JSON.stringify({
		status: registration.status,
		base_url: registration.base_url,
		confirmation_url: registration.confirmation_url,
		validation_url: registration.validation_url,
		response_type: registration.response_type,
		response_code: registration.response_code,
		response_description: registration.response_description,
	});
	await database.query(
		postgres
			? "insert into audit_logs (id, action, actor_type, object_type, object_id, metadata, created_at) values ($1, $2, $3, $4, $5, $6::jsonb, $7)"
			: "insert into audit_logs (id, action, actor_type, object_type, object_id, metadata, created_at) values (?, ?, ?, ?, ?, ?, ?)",
		[
			randomUUID(),
			AuditAction.CREATE,
			AuditActor.SYSTEM,
			OBJECT_TYPE,
			registration.short_code,
			metadata,
			postgres
				? recordedAt
				: recordedAt.toISOString().replace("T", " ").replace("Z", ""),
		],
	);
};

export const readPaybillRegistration = async (
	database: Database,
): Promise<StoredPaybillRegistration | null> => {
	const { rows } = await database.query(
		database.dialect === "postgres"
			? "select object_id, metadata->>'base_url' as base_url, metadata->>'validation_url' as validation_url, metadata->>'confirmation_url' as confirmation_url, created_at from audit_logs where object_type = $1 and metadata->>'status' = 'registered' order by created_at desc limit 1"
			: "select object_id, json_unquote(json_extract(metadata, '$.base_url')) as base_url, json_unquote(json_extract(metadata, '$.validation_url')) as validation_url, json_unquote(json_extract(metadata, '$.confirmation_url')) as confirmation_url, created_at from audit_logs where object_type = ? and json_unquote(json_extract(metadata, '$.status')) = 'registered' order by created_at desc limit 1",
		[OBJECT_TYPE],
	);
	const row = rows[0];
	if (row === undefined || row.object_id == null) return null;
	return {
		shortCode: String(row.object_id),
		validationURL:
			row.validation_url == null ? null : String(row.validation_url),
		confirmationURL:
			row.confirmation_url == null ? null : String(row.confirmation_url),
		baseURL: row.base_url == null ? null : String(row.base_url),
		recordedAt:
			row.created_at instanceof Date
				? row.created_at
				: new Date(String(row.created_at)),
	};
};
