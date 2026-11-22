import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepWindow } from "../step";
import { tableExists } from "../tables";

const ISO_TIMESTAMP =
	"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$";

const RECEIPT_ID =
	"^rcpt_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

const CHECKOUT_KEY = "^[A-Za-z0-9_.-]+$";

const RESULT_KEYS = [
	"merchant_request_id",
	"result_code",
	"result_desc",
	"provider_callback_id",
] as const;

interface Dialect {
	object(column: string): string;
	text(doc: string, key: string): string;
	isJsonNull(doc: string, key: string): string;
	value(doc: string, key: string): string;
	isArray(doc: string, key: string): string;
	timestamp(text: string): string;
	uuid(seed: string): string;
	same(left: string, right: string): string;
	asText(column: string): string;
	attemptStatus(value: string): string;
	attemptFlow(value: string): string;
	placeholder(index: number): string;
	account(param: string): string;
	promptPhone(doc: string, reference: string): string;
	raw(
		always: [string, string][],
		when: string,
		pairs: [string, string][],
	): string;
	earlier(alias: string): string;
	earlierId: string;
	receiptId(text: string): string;
}

const hexUuid = (hash: string): string =>
	`concat(substr(${hash}, 1, 8), '-', substr(${hash}, 9, 4), '-8', substr(${hash}, 14, 3), '-8', substr(${hash}, 18, 3), '-', substr(${hash}, 21, 12))`;

const postgres: Dialect = {
	object: (column) =>
		`case when jsonb_typeof(${column}) = 'object' then ${column} end`,
	text: (doc, key) =>
		`case when jsonb_typeof(${doc} -> '${key}') = 'string' then ${doc} ->> '${key}' end`,
	isJsonNull: (doc, key) =>
		`coalesce(jsonb_typeof(${doc} -> '${key}') = 'null', false)`,
	value: (doc, key) => `${doc} -> '${key}'`,
	isArray: (doc, key) =>
		`coalesce(jsonb_typeof(${doc} -> '${key}') = 'array', false)`,
	timestamp: (text) =>
		`case when ${text} ~ '${ISO_TIMESTAMP}' then cast(${text} as timestamptz) end`,
	uuid: (seed) =>
		`cast(${hexUuid(`encode(sha256(convert_to(${seed}, 'UTF8')), 'hex')`)} as uuid)`,
	same: (left, right) => `${left} is not distinct from ${right}`,
	asText: (column) => `cast(${column} as text)`,
	attemptStatus: (value) => `cast(${value} as payment_attempt_status)`,
	attemptFlow: (value) => `cast(${value} as payment_attempt_flow)`,
	placeholder: (index) => `$${index}`,
	account: (param) => `cast(${param} as varchar(128))`,
	promptPhone: (doc, reference) =>
		`case when jsonb_typeof(${doc} -> 'prompt_phone_numbers' -> ${reference}) = 'string' then ${doc} -> 'prompt_phone_numbers' ->> ${reference} end`,
	raw: (always, when, pairs) => {
		const object = (entries: [string, string][]) =>
			`jsonb_build_object(${entries.map(([key, value]) => `'${key}', ${value}`).join(", ")})`;
		const conditional = `case when ${when} then ${object(pairs)} else '{}'::jsonb end`;
		const merged =
			always.length === 0 ? conditional : `${object(always)} || ${conditional}`;
		return `nullif(jsonb_strip_nulls(${merged}), '{}'::jsonb)`;
	},
	earlier: (alias) =>
		`cross join lateral jsonb_array_elements(case when jsonb_typeof(${alias}.m -> 'earlier_checkout_request_ids') = 'array' then ${alias}.m -> 'earlier_checkout_request_ids' else '[]'::jsonb end) as e(value)`,
	earlierId: `case when jsonb_typeof(e.value) = 'string' then e.value #>> '{}' end`,
	receiptId: (text) =>
		`case when ${text} ~ '${RECEIPT_ID}' then cast(substr(${text}, 6) as uuid) end`,
};

const mysqlPath = (key: string) => `'$.${key}'`;

const mysqlType = (json: string) =>
	`(json_type(${json}) collate utf8mb4_0900_bin)`;

const mysql: Dialect = {
	object: (column) =>
		`case when ${mysqlType(column)} = 'OBJECT' then ${column} end`,
	text: (doc, key) =>
		`case when ${mysqlType(`json_extract(${doc}, ${mysqlPath(key)})`)} = 'STRING' then (json_unquote(json_extract(${doc}, ${mysqlPath(key)})) collate utf8mb4_0900_bin) end`,
	isJsonNull: (doc, key) =>
		`coalesce(${mysqlType(`json_extract(${doc}, ${mysqlPath(key)})`)} = 'NULL', false)`,
	value: (doc, key) => `json_extract(${doc}, ${mysqlPath(key)})`,
	isArray: (doc, key) =>
		`coalesce(${mysqlType(`json_extract(${doc}, ${mysqlPath(key)})`)} = 'ARRAY', false)`,
	timestamp: (text) =>
		`case when regexp_like(${text}, '${ISO_TIMESTAMP}', 'c') then cast(replace(replace(${text}, 'T', ' '), 'Z', '') as datetime(6)) end`,
	uuid: (seed) => hexUuid(`sha2(${seed}, 256)`),
	same: (left, right) => `${left} <=> ${right}`,
	asText: (column) => column,
	attemptStatus: (value) => value,
	attemptFlow: (value) => value,
	placeholder: () => "?",
	account: (param) => `cast(${param} as char(128))`,
	promptPhone: (doc, reference) => {
		const path = `concat('$.prompt_phone_numbers."', ${reference}, '"')`;
		return `case when regexp_like(${reference}, '${CHECKOUT_KEY}', 'c') then (case when ${mysqlType(`json_extract(${doc}, ${path})`)} = 'STRING' then (json_unquote(json_extract(${doc}, ${path})) collate utf8mb4_0900_bin) end) end`;
	},
	raw: (always, when, pairs) => {
		const object = (entries: [string, string][]) =>
			`json_object(${entries.map(([key, value]) => `'${key}', ${value}`).join(", ")})`;
		const conditional = `case when ${when} then ${object(pairs)} else '{}' end`;
		const merged = `json_merge_patch('{}', ${always.length === 0 ? "'{}'" : object(always)}, ${conditional})`;
		return `case when json_length(${merged}) = 0 then null else ${merged} end`;
	},
	earlier: (alias) =>
		`cross join json_table(cast(${alias}.m as json), '$.earlier_checkout_request_ids[*]' columns (value json path '$')) as e`,
	earlierId: `case when ${mysqlType("e.value")} = 'STRING' then (json_unquote(e.value) collate utf8mb4_0900_bin) end`,
	receiptId: (text) =>
		`case when regexp_like(${text}, '${RECEIPT_ID}', 'c') then (convert(substr(${text}, 6) using ascii) collate ascii_bin) end`,
};

const DIALECTS: Record<SqlDialect, Dialect> = { postgres, mysql };

type Bind = (value: unknown) => string;

const currentId = (d: Dialect, intentId: string) =>
	d.uuid(`concat('senly:payment_attempt:', ${intentId}, ':current')`);

const inWindow = (column: string, bind: Bind, window: StepWindow | null) =>
	window === null
		? "true"
		: `${column} > ${bind(window.after)} and ${column} <= ${bind(window.upTo)}`;

const intents = (d: Dialect, full: boolean, range: string): string => {
	const columns = [
		"i.id",
		"i.status",
		"i.provider_transaction_id as ptx",
		`${d.object("i.provider_metadata")} as m`,
		`${d.object("i.metadata")} as md`,
		...(full
			? [
					"i.amount",
					`${d.asText("i.currency")} as currency`,
					"i.phone_number",
					"i.last_error",
					"i.dunning_attempt",
					"i.status_checked_at",
					"i.reconciliation_required_at",
					"i.created_at",
					"i.updated_at",
				]
			: []),
	];
	const read = `select ${columns.join(", ")} from payment_intents i where ${range}`;
	const fields = `select b.*,
		nullif(${d.text("b.m", "initiation_attempt")}, '') as attempt_key,
		${d.text("b.m", "initiation_sent_attempt")} as sent_key,
		(${d.text("b.m", "initiation_sent_attempt")} is not null or ${d.isJsonNull("b.m", "initiation_sent_attempt")}) as sent_present,
		${d.text("b.m", "prompt_attempt")} as prompt_key,
		${d.text("b.m", "prompt_sent_at")} as prompt_sent_at,
		${d.text("b.m", "initiation_sent_at")} as initiation_sent_at,
		coalesce(${d.text("b.m", "initiation_outcome")} = 'unknown', false) as outcome_unknown,
		${d.text("b.m", "checkout_request_id")} as checkout_id,
		(b.status = 'SUCCEEDED' and coalesce(${d.text("b.md", "kind")} = 'balance_funding', false)) as balance,
		${d.text("b.md", "payment_receipt_id")} as receipt_ref
		from (${read}) b`;
	const phase = `select c.*,
		case
			when c.ptx is not null and c.ptx <> '' and c.prompt_sent_at is not null and ${d.same("c.prompt_key", "c.attempt_key")} then 'prompt_stored'
			when c.sent_present and ${d.same("c.sent_key", "c.attempt_key")} then (case when c.outcome_unknown then 'outcome_unknown' else 'sent_without_prompt' end)
			else 'not_sent'
		end as phase,
		(not c.balance and c.status = 'SUCCEEDED' and c.ptx is not null and not (${d.same("c.ptx", "c.checkout_id")})) as paybill
		from (${fields}) c`;
	const ownsPtx =
		"(s.balance or s.paybill or s.status in ('SUCCEEDED', 'FAILED', 'CANCELED') or s.phase = 'prompt_stored' or s.attempt_key is null)";
	return `select s.*,
		(s.balance or s.status in ('SUCCEEDED', 'FAILED') or s.attempt_key is not null or (s.ptx is not null and s.ptx <> '') or s.phase <> 'not_sent') as has_current,
		case
			when s.status = 'SUCCEEDED' then 'SUCCEEDED'
			when s.status in ('FAILED', 'REQUIRES_CONFIRMATION') then 'FAILED'
			when s.status = 'CANCELED' then 'SUPERSEDED'
			when s.phase = 'prompt_stored' then 'PENDING'
			when s.phase = 'outcome_unknown' then 'OUTCOME_UNKNOWN'
			else 'STARTED'
		end as current_status,
		(s.balance or s.paybill) as unsolicited,
		case when ${ownsPtx} then nullif(s.ptx, '') end as current_ref,
		case when s.ptx <> '' and not ${ownsPtx} then s.ptx end as ptx_superseded,
		case
			when s.balance or s.paybill then null
			when s.sent_present and ${d.same("s.sent_key", "s.attempt_key")} then ${d.timestamp("s.initiation_sent_at")}
			when ${d.same("s.prompt_key", "s.attempt_key")} then ${d.timestamp("s.prompt_sent_at")}
		end as sent_at,
		${currentId(d, "s.id")} as current_id
		from (${phase}) s`;
};

const ATTEMPT_COLUMNS = [
	"id",
	"payment_intent_id",
	"provider",
	"network",
	"account",
	"flow",
	"status",
	"reference",
	"provider_reference",
	"payer_type",
	"payer_identifier",
	"amount",
	"currency",
	"asset_id",
	"asset_symbol",
	"asset_decimals",
	"asset_unit",
	"asset_amount",
	"asset_offset",
	"asset_amount_received",
	"raw",
	"last_error",
	"receipt_id",
	"dunning_attempt",
	"sent_at",
	"checked_at",
	"reconciliation_required_at",
	"created_at",
	"updated_at",
].join(", ");

const resultPairs = (d: Dialect, doc: string): [string, string][] =>
	RESULT_KEYS.map((key) => [key, d.value(doc, key)]);

const currentResultPairs = (d: Dialect, doc: string): [string, string][] =>
	RESULT_KEYS.map((key) => [
		key,
		key === "merchant_request_id"
			? d.value(doc, key)
			: `case when r.status not in ('PROCESSING', 'REQUIRES_ACTION') then ${d.value(doc, key)} end`,
	]);

const noProgress = (intentId: string) =>
	`not exists (select 1 from payment_intent_progress p where p.payment_intent_id = ${intentId})`;

const HELD = "held_provider_reference";

const heldElsewhere = (reference: string, intentId: string) =>
	`exists (select 1 from payment_attempts x where x.provider = 'DARAJA' and x.provider_reference = ${reference} and x.payment_intent_id <> ${intentId})`;

const currentAttempts = (
	d: Dialect,
	bind: Bind,
	account: string | null,
	window: StepWindow | null,
): string => `insert into payment_attempts (${ATTEMPT_COLUMNS})
	select
		r.current_id,
		r.id,
		'DARAJA',
		'mpesa',
		${d.account(bind(account))},
		${d.attemptFlow("case when r.unsolicited then 'UNSOLICITED' else 'PUSH_PROMPT' end")},
		${d.attemptStatus("r.current_status")},
		case when r.unsolicited then null else concat('pi_', r.id) end,
		case when r.held then null else r.current_ref end,
		'phone',
		coalesce(${d.promptPhone("r.m", "r.current_ref")}, r.phone_number),
		r.amount,
		r.currency,
		'KES',
		'KES',
		2,
		r.currency,
		r.amount,
		0,
		case when r.current_status = 'SUCCEEDED' then r.amount else 0 end,
		${d.raw(
			[
				["initiation_attempt", d.value("r.m", "initiation_attempt")],
				[HELD, "case when r.held then r.current_ref end"],
			],
			"r.current_ref is not null and r.current_ref = r.checkout_id",
			currentResultPairs(d, "r.m"),
		)},
		case when r.unsolicited then null else r.last_error end,
		case when r.balance then (select p.id from payment_receipts p where p.id = ${d.receiptId("r.receipt_ref")}) end,
		r.dunning_attempt,
		r.sent_at,
		r.status_checked_at,
		r.reconciliation_required_at,
		r.updated_at,
		r.updated_at
	from (
		select q.*, (q.current_ref is not null and ${heldElsewhere("q.current_ref", "q.id")}) as held
		from (${intents(d, true, inWindow("i.id", bind, window))}) q
	) r
	where r.has_current
		and ${noProgress("r.id")}
		and not exists (select 1 from payment_attempts x where x.id = r.current_id)`;

const supersededAttempts = (
	d: Dialect,
	bind: Bind,
	account: string | null,
	window: StepWindow | null,
): string => {
	const columns =
		"r.id, r.amount, r.currency, r.phone_number, r.m, r.checkout_id, r.created_at, r.updated_at";
	return `insert into payment_attempts (${ATTEMPT_COLUMNS})
	select
		d.attempt_id,
		d.id,
		'DARAJA',
		'mpesa',
		${d.account(bind(account))},
		${d.attemptFlow("'PUSH_PROMPT'")},
		${d.attemptStatus("'SUPERSEDED'")},
		null,
		case when d.held then null else d.cid end,
		'phone',
		coalesce(${d.promptPhone("d.m", "d.cid")}, d.phone_number),
		d.amount,
		d.currency,
		'KES',
		'KES',
		2,
		d.currency,
		d.amount,
		0,
		0,
		${d.raw([[HELD, "case when d.held then d.cid end"]], "d.cid = d.checkout_id", resultPairs(d, "d.m"))},
		null,
		null,
		null,
		null,
		null,
		null,
		d.created_at,
		d.updated_at
	from (
		select f.*,
			(f.rn > 1 or ${heldElsewhere("f.cid", "f.id")}) as held,
			${d.uuid("concat('senly:payment_attempt:', f.id, ':superseded:', f.cid)")} as attempt_id
		from (
			select o.*, row_number() over (partition by o.cid order by o.id) as rn
			from (
				select c.*, row_number() over (partition by c.id, c.cid order by c.id) as own_rank
				from (
					select ${columns}, ${d.earlierId} as cid
					from (${intents(d, true, inWindow("i.id", bind, window))}) r ${d.earlier("r")}
					where ${d.isArray("r.m", "earlier_checkout_request_ids")}
					union all
					select ${columns}, r.ptx_superseded as cid
					from (${intents(d, true, inWindow("i.id", bind, window))}) r
					where r.ptx_superseded is not null
				) c
				where c.cid is not null and char_length(c.cid) between 1 and 255
			) o
			where o.own_rank = 1
		) f
	) d
	where ${noProgress("d.id")}
		and not exists (select 1 from payment_attempts x where x.provider = 'DARAJA' and x.provider_reference = d.cid and x.payment_intent_id = d.id)
		and not exists (select 1 from payment_attempts x where x.id = d.attempt_id)`;
};

const progressRows = (
	d: Dialect,
	bind: Bind,
	window: StepWindow | null,
): string => `insert into payment_intent_progress (payment_intent_id, latest_attempt_id, amount_received, updated_at)
	select
		i.id,
		coalesce(
			(select x.id from payment_attempts x where x.id = ${currentId(d, "i.id")}),
			(select x.id from payment_attempts x where x.payment_intent_id = i.id order by x.created_at desc, x.id desc limit 1)
		),
		case when i.status = 'SUCCEEDED' then i.amount else 0 end,
		i.updated_at
	from payment_intents i
	where ${inWindow("i.id", bind, window)}
		and ${noProgress("i.id")}`;

const count = async (query: QueryFn, sql: string): Promise<number> =>
	Number((await query(sql)).rows[0]?.total ?? 0);

export const paymentAttemptsBackfill: MigrationStep = {
	id: "2026-11-20-01-payment-attempts-backfill",
	position: "after_diff",
	tables: ["payment_intents", "payment_attempts", "payment_intent_progress"],
	window: { table: "payment_intents", size: 5_000 },
	statements: (dialect, settings, window) => {
		const d = DIALECTS[dialect];
		return [
			(bind: Bind) => currentAttempts(d, bind, settings.mpesaAccount, window),
			(bind: Bind) =>
				supersededAttempts(d, bind, settings.mpesaAccount, window),
			(bind: Bind) => progressRows(d, bind, window),
		].map((build) => {
			const params: unknown[] = [];
			const sql = build((value) => {
				params.push(value);
				return d.placeholder(params.length);
			});
			return { sql, params };
		});
	},
	isApplied: async (query) =>
		(await count(
			query,
			"select count(*) as total from payment_intents i where not exists (select 1 from payment_intent_progress p where p.payment_intent_id = i.id)",
		)) === 0,
	refusal: async (query, dialect, settings) => {
		if (settings.mpesaAccount !== null) return null;
		if (!(await tableExists(query, dialect, "payment_intents"))) return null;
		const unprogressed = (await tableExists(
			query,
			dialect,
			"payment_intent_progress",
		))
			? ` and ${noProgress("r.id")}`
			: "";
		const needed = await count(
			query,
			`select count(*) as total from (${intents(DIALECTS[dialect], false, "true")}) r where r.has_current${unprogressed}`,
		);
		if (needed === 0) return null;
		return {
			reason: "mpesa_account_missing",
			message: "Can't record payment attempts without the M-PESA account.",
			rows: [
				["Payments", `${needed} payment intents need an attempt row`],
				[
					"Missing",
					"DARAJA_BUSINESS_SHORT_CODE, or DARAJA_TILL_NUMBER with DARAJA_TRANSACTION_TYPE=till",
				],
			],
			fix: "Set DARAJA_BUSINESS_SHORT_CODE in .env to the shortcode payments were made to, or set DARAJA_TRANSACTION_TYPE=till and DARAJA_TILL_NUMBER to the till number, then run:",
		};
	},
};
