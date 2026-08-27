/** A catalog query, per target, returning one row per affected object. */
export interface DetectionQuery {
	kind: "query";
	/** Returns affected objects; empty result set ⇒ the database is not affected. */
	postgres: string;
	mysql: string;
}

/** The construct never produces valid DDL, so no live database can hold it. */
export interface NotInLiveDatabase {
	kind: "not_in_live_db";
	why: string;
}

export interface RefusalRule {
	/** The `SchemaIssue.code` this rule governs. */
	code: string;
	/** Tracking identifier for the finding that introduced this refusal. */
	spec: string;
	/**
	 * The version this refusal takes effect from, ISO date. A pin before this is
	 * grandfathered; a pin at or after it, and authoring with no pin, are subject
	 * to it.
	 */
	since: string;
	summary: string;
	detection: DetectionQuery | NotInLiveDatabase;
	repair: { statement: string; cost: string };
}

/** The first schema version supported by this package. */
export const MINIMUM_SCHEMA_VERSION = "2026-08-27";

/**
 * Every refusal the package emits.
 *
 * All rules present in the first release take effect at the baseline version.
 * Future rules carry the release date that introduces them. Unpinned authoring
 * applies every rule. The registry test requires detection and repair metadata
 * for every entry.
 */
export const REFUSAL_RULES: readonly RefusalRule[] = [
	{
		code: "unportable_inline_unique",
		spec: "EXP-002",
		since: MINIMUM_SCHEMA_VERSION,
		summary:
			"an inline .unique() whose MySQL key exceeds InnoDB's 3072-byte limit",
		detection: {
			kind: "query",
			postgres: `select null as table_name where false`,
			mysql: `select null as table_name, null as index_name where false`,
		},
		repair: {
			statement:
				"Narrow every unique-key member until the complete key fits MySQL's 3072-byte limit, or use a portable surrogate key.",
			cost: "Narrowing changes the accepted value domain. A surrogate changes database identity and every referencing foreign key.",
		},
	},
	{
		code: "unportable_foreign_key_width",
		spec: "EXP-008",
		since: MINIMUM_SCHEMA_VERSION,
		summary:
			"a foreign key between mismatched integer widths (MySQL rejects it)",
		detection: {
			kind: "query",
			// A live database where an FK column's width differs from its referent's.
			// The paired unnest covers EVERY key position — `conkey[1]`/`confkey[1]`
			// missed width mismatches past the first column of a composite FK.
			postgres: `
        select con.conname as foreign_key
          from pg_constraint con
          join lateral unnest(con.conkey, con.confkey) as k(attnum, refattnum) on true
          join pg_attribute la on la.attrelid = con.conrelid and la.attnum = k.attnum
          join pg_attribute ra on ra.attrelid = con.confrelid and ra.attnum = k.refattnum
          join pg_type lt on lt.oid = la.atttypid
          join pg_type rt on rt.oid = ra.atttypid
         where con.contype = 'f'
           and lt.typlen in (2, 4, 8) and rt.typlen in (2, 4, 8)
           and lt.typlen <> rt.typlen`,
			mysql: `
        select kcu.CONSTRAINT_NAME as foreign_key
          from information_schema.key_column_usage kcu
          join information_schema.columns lc
            on lc.TABLE_SCHEMA = kcu.TABLE_SCHEMA and lc.TABLE_NAME = kcu.TABLE_NAME
           and lc.COLUMN_NAME = kcu.COLUMN_NAME
          join information_schema.columns rc
            on rc.TABLE_SCHEMA = kcu.REFERENCED_TABLE_SCHEMA
           and rc.TABLE_NAME = kcu.REFERENCED_TABLE_NAME
           and rc.COLUMN_NAME = kcu.REFERENCED_COLUMN_NAME
         where kcu.CONSTRAINT_SCHEMA = database()
           and kcu.REFERENCED_TABLE_NAME is not null
           and lc.COLUMN_TYPE <> rc.COLUMN_TYPE`,
		},
		repair: {
			statement:
				"ALTER TABLE <table> MODIFY <column> <the referent's exact type>; then " +
				"regenerate the migration. In the DSL, declare the column with the same " +
				"width as its referent (column.id() is bigint-shaped).",
			cost:
				"A widening (integer → bigint) is lossless. A narrowing would truncate " +
				"and is never emitted by this fix; the referent's width is always the " +
				"one adopted.",
		},
	},
	{
		code: "identifier_case_collision",
		spec: "EXP-007",
		since: MINIMUM_SCHEMA_VERSION,
		summary:
			"two identifiers differing only in case (MySQL folds them; outcome is environment-dependent for tables)",
		detection: {
			kind: "query",
			// Columns AND tables — PostgreSQL keeps both distinct under quoting, so
			// either can coexist case-folded in a deployed database.
			postgres: `
        select 'column' as kind, table_name || '.' || lower(column_name) as folded
          from information_schema.columns
         where table_schema = 'public'
         group by table_name, lower(column_name)
        having count(distinct column_name) > 1
         union all
        select 'table', lower(table_name)::text
          from information_schema.tables
         where table_schema = 'public'
         group by lower(table_name)
        having count(distinct table_name) > 1`,
			mysql: `
        select lower(TABLE_NAME) as folded, count(distinct TABLE_NAME) as n
          from information_schema.tables
         where TABLE_SCHEMA = database()
         group by lower(TABLE_NAME)
        having count(distinct TABLE_NAME) > 1`,
		},
		repair: {
			statement:
				"Rename one of the colliding identifiers to differ by more than case, in " +
				"the DSL, then regenerate and apply the migration (which becomes a " +
				"RENAME on the live database).",
			cost:
				"A rename is visible to any code referencing the old name by string. On " +
				"MySQL with lower_case_table_names=1/2 the two never coexisted, so only " +
				"one of them holds data; on PostgreSQL both did and the rename must " +
				"preserve whichever is canonical.",
		},
	},
	{
		code: "identifier_too_long",
		spec: "EXP-006",
		since: MINIMUM_SCHEMA_VERSION,
		summary:
			"an authored identifier longer than the 63-character portable limit",
		detection: {
			kind: "query",
			// PostgreSQL truncation erases the original spelling. A stored name at
			// exactly 63 characters is therefore only a potential match and requires
			// comparison with the historical schema source. MySQL rejects names over
			// its 64-character limit, so only boundary-length names can exist there.
			postgres: `
        select 'relation' as kind, c.relname as name
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and length(c.relname) = 63
         union all
        select 'column', a.attname
          from pg_attribute a
          join pg_class c on c.oid = a.attrelid
          join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and a.attnum > 0 and not a.attisdropped
           and length(a.attname) = 63
         union all
        select 'constraint', con.conname
          from pg_constraint con
          join pg_namespace n on n.oid = con.connamespace
         where n.nspname = 'public' and length(con.conname) = 63`,
			mysql: `
        select 'table' as kind, TABLE_NAME as name
          from information_schema.tables
         where TABLE_SCHEMA = database() and length(TABLE_NAME) = 64
         union all
        select 'column', COLUMN_NAME
          from information_schema.columns
         where TABLE_SCHEMA = database() and length(COLUMN_NAME) = 64
         union all
        select 'constraint', CONSTRAINT_NAME
          from information_schema.table_constraints
         where CONSTRAINT_SCHEMA = database() and length(CONSTRAINT_NAME) = 64
         union all
        select 'index', INDEX_NAME
          from information_schema.statistics
         where TABLE_SCHEMA = database() and length(INDEX_NAME) = 64`,
		},
		repair: {
			statement:
				"Compare every boundary-length result with the historical schema source. " +
				"Give each over-limit table, column, constraint, index, or plugin an " +
				"explicit name of at most 63 characters, then apply a rename migration " +
				"where a database object already exists.",
			cost:
				"PostgreSQL may already store a silently truncated 63-character name, " +
				"so detection is conservative and can report legitimate boundary names. " +
				"Plugin names exist only in schema source and cannot be detected from a " +
				"live database. Verify dependencies before renaming. A MySQL identifier " +
				"over 64 characters could never deploy; repair the source before retrying.",
		},
	},
	{
		code: "derived_identifier_too_long",
		spec: "EXP-006",
		since: MINIMUM_SCHEMA_VERSION,
		summary:
			"a derived identifier that PostgreSQL would silently truncate over 63 bytes",
		detection: {
			kind: "query",
			// A live PG database where a senly_* object name is exactly 63 bytes
			// (truncation leaves no trace, so length-63 is the only observable signal).
			postgres: `
        select tgname as name from pg_trigger where length(tgname) = 63 and tgname like 'senly_%'
         union all
        select proname from pg_proc where length(proname) = 63 and proname like 'senly_%'`,
			mysql: `select TRIGGER_NAME as name from information_schema.triggers
               where TRIGGER_SCHEMA = database() and length(TRIGGER_NAME) = 64 and TRIGGER_NAME like 'senly_%'`,
		},
		repair: {
			statement:
				"Shorten the source identifier (the table or column the name derives " +
				"from) in the DSL so the derived name fits, then regenerate. The guard " +
				"function/triggers are recreated under the new name.",
			cost:
				"A guarded table name over 42 characters must shrink. If two objects had " +
				"already merged under one truncated name on PostgreSQL, the second's " +
				"definition had silently replaced the first — verify which enforcement " +
				"the live database actually has before renaming.",
		},
	},
	{
		code: "duplicate_derived_identifier",
		spec: "EXP-006",
		since: MINIMUM_SCHEMA_VERSION,
		summary: "two derived identifiers that collide once the target truncates",
		detection: {
			kind: "query",
			postgres: `
        select left(tgname, 63) as truncated, count(*) as n
          from pg_trigger where tgname like 'senly_%'
         group by left(tgname, 63) having count(*) > 1`,
			mysql: `
        select left(TRIGGER_NAME, 64) as truncated, count(*) as n
          from information_schema.triggers where TRIGGER_SCHEMA = database() and TRIGGER_NAME like 'senly_%'
         group by left(TRIGGER_NAME, 64) having count(*) > 1`,
		},
		repair: {
			statement:
				"Rename one of the source identifiers so the derived names no longer " +
				"collide, then regenerate.",
			cost:
				"On PostgreSQL the two objects had become one and the later definition " +
				"won; the earlier table's guard may not have been enforced at all. " +
				"Confirm the live enforcement of each before and after.",
		},
	},
	{
		code: "uninsertable_foreign_key_cycle",
		spec: "CYC-003",
		since: MINIMUM_SCHEMA_VERSION,
		summary:
			"a foreign-key cycle whose every edge is NOT NULL — no row can be inserted",
		detection: {
			kind: "query",
			// The DDL applies and the cyclic tables exist (holding zero rows), so
			// this IS detectable from the catalog: walk the FK graph and report
			// cycles whose every edge column is NOT NULL.
			postgres: `
        with recursive paths as (
          select con.conrelid as origin, con.conrelid as child, con.confrelid as parent,
                 array[con.oid] as path
            from pg_constraint con where con.contype = 'f'
          union all
          select p.origin, con.conrelid, con.confrelid, p.path || con.oid
            from paths p
            join pg_constraint con on con.contype = 'f' and con.conrelid = p.parent
           where not con.oid = any(p.path)
        )
        select distinct origin::regclass as table_name
          from paths p
         where parent = origin
           and not exists (
             select 1
               from unnest(p.path) as edge(oid)
               join pg_constraint e on e.oid = edge.oid
               join lateral unnest(e.conkey) as k(attnum) on true
               join pg_attribute a on a.attrelid = e.conrelid and a.attnum = k.attnum
              where not a.attnotnull
           )`,
			mysql: `
        with recursive fk as (
          select distinct rc.CONSTRAINT_SCHEMA as sch, rc.CONSTRAINT_NAME as name,
                 kcu.TABLE_NAME as child, kcu.REFERENCED_TABLE_NAME as parent
            from information_schema.referential_constraints rc
            join information_schema.key_column_usage kcu
              on kcu.CONSTRAINT_SCHEMA = rc.CONSTRAINT_SCHEMA
             and kcu.CONSTRAINT_NAME = rc.CONSTRAINT_NAME
           where rc.CONSTRAINT_SCHEMA = database()
        ),
        paths as (
          select child as origin, child, parent, cast(name as char(512)) as path from fk
          union all
          select p.origin, fk.child, fk.parent, concat(p.path, '/', fk.name)
            from paths p join fk on fk.child = p.parent and fk.sch = database()
           where locate(concat('/', fk.name, '/'), concat('/', p.path, '/')) = 0
        )
        select distinct origin as table_name from paths p
         where parent = origin
           and not exists (
             select 1 from fk edge
               join information_schema.key_column_usage k
                 on k.CONSTRAINT_SCHEMA = edge.sch and k.CONSTRAINT_NAME = edge.name
                and k.TABLE_NAME = edge.child
               join information_schema.columns c
                 on c.TABLE_SCHEMA = k.CONSTRAINT_SCHEMA and c.TABLE_NAME = k.TABLE_NAME
                and c.COLUMN_NAME = k.COLUMN_NAME
              where edge.sch = database()
                and locate(concat('/', edge.name, '/'), concat('/', p.path, '/')) > 0
                and c.IS_NULLABLE = 'YES'
           )`,
		},
		repair: {
			statement:
				"Make at least one participating foreign-key column nullable, or break the cycle.",
			cost: "A nullable link column allows the first row to be inserted with a NULL that a later UPDATE fills.",
		},
	},
	{
		code: "empty_key_columns",
		spec: "2026-08-05 review (empty index/unique key)",
		since: MINIMUM_SCHEMA_VERSION,
		summary: "an index or unique declaring no columns and no expressions",
		detection: {
			kind: "not_in_live_db",
			why: '`create index "n" on "t" ()` is a syntax error on both targets, so the statement never succeeded and no live database contains the index.',
		},
		repair: {
			statement: "Give .on(...) at least one column, or drop the index.",
			cost: "None — the index never existed in any database.",
		},
	},
	{
		code: "unportable_primary_key_width",
		spec: "2026-08-05 review (EXP-002 shape on the PK path)",
		since: MINIMUM_SCHEMA_VERSION,
		summary:
			"a primary key MySQL cannot index (TEXT/JSON member, or over 3072 bytes)",
		detection: {
			kind: "query",
			// PostgreSQL has no key-width limit, so a PostgreSQL database deployed
			// under an old pin CAN hold this: find primary keys with a text/json
			// member or an over-budget declared width (varchar counted at utf8mb4's
			// 4 bytes per character, the same accounting the validator uses).
			postgres: `
        select conrelid::regclass as table_name, con.conname as primary_key
          from pg_constraint con
          join lateral unnest(con.conkey) as k(attnum) on true
          join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.attnum
          join pg_type t on t.oid = a.atttypid
         where con.contype = 'p'
         group by conrelid, con.conname
        having bool_or(t.typname in ('text', 'json', 'jsonb'))
            or sum(case
                     -- The same accounting mysqlKeyBytes applies (utf8mb4):
                     -- char(36) is uuid, 1-2 bytes for an enum member, 4 for a
                     -- timestamp. An unmapped type claims the whole budget.
                     when t.typname = 'varchar' then coalesce(nullif(a.atttypmod, -1) - 4, 191) * 4 + 2
                     when t.typname = 'bpchar' then coalesce(nullif(a.atttypmod, -1) - 4, 1) * 4 + 2
                     when t.typname = 'uuid' then 36 * 4 + 2
                     when t.typname in ('int8', 'bigint') then 8
                     when t.typname in ('int4', 'integer') then 4
                     when t.typname in ('int2', 'smallint') then 2
                     when t.typname = 'bool' then 1
                     when t.typname like 'timestamp%' then 4
                     when t.typname = 'date' then 3
                     when t.typname = 'numeric' then 30
                     when t.typtype = 'e' then 2
                     else 3072
                   end) > 3072`,
			// MySQL rejected the CREATE TABLE (error 1070/1075-family), so no MySQL
			// database can hold the construct.
			mysql: `select null as table_name, null as primary_key where false`,
		},
		repair: {
			statement:
				"Make the primary key a portable surrogate column.id(), repoint every foreign key at it, and either narrow the former natural key until an exact unique index fits MySQL or enforce that identity outside this shared schema.",
			cost: "The primary-key identity and every referencing foreign key change. External enforcement of the former natural key is weaker than a database unique constraint.",
		},
	},
	{
		code: "empty_expression",
		spec: "EXP-011",
		since: MINIMUM_SCHEMA_VERSION,
		summary: "an empty and()/or() that renders as `check ()`",
		detection: {
			kind: "not_in_live_db",
			why: "`check ()` is a syntax error on both targets, so the CREATE TABLE never succeeded and no live database contains the table.",
		},
		repair: {
			statement: "Give the helper at least one column, or drop the constraint.",
			cost: "None — the schema never applied.",
		},
	},
	{
		code: "invalid_auto_increment_column",
		spec: "EXP-004",
		since: MINIMUM_SCHEMA_VERSION,
		summary: "an autoIncrement column that leads no key",
		detection: {
			kind: "not_in_live_db",
			why: "MySQL rejects the CREATE TABLE because an AUTO_INCREMENT column must be a key. PostgreSQL builds before the supported baseline could emit a plain integer or bigint with no sequence, which is catalog-indistinguishable from a deliberately ordinary column. From the 2026-08-27 baseline, PostgreSQL emits serial or bigserial, so this construct cannot reach a live database under any supported pin.",
		},
		repair: {
			statement:
				"Make the column a key (.primaryKey()/.unique()/first index column), or use column.id().",
			cost: "None on MySQL (never applied). On PostgreSQL the column gains a sequence and stops being caller-supplied.",
		},
	},
	{
		code: "invalid_enum_value_length",
		spec: "EXP-010",
		since: MINIMUM_SCHEMA_VERSION,
		summary: "an enum label over PostgreSQL's 63-byte NAMEDATALEN limit",
		detection: {
			kind: "query",
			// PostgreSQL rejects CREATE TYPE for a label over 63 bytes, and enum
			// types are emitted first — no PostgreSQL database can hold this.
			postgres: `select null as table_name, null as column_name where false`,
			// MySQL accepts the long member. The validator counts BYTES
			// (Buffer.byteLength > 63), so the catalog must too — OCTET, not
			// CHARACTER, or a multi-byte label under 64 characters slips through.
			mysql: `
        select TABLE_NAME as table_name, COLUMN_NAME as column_name
          from information_schema.columns
         where TABLE_SCHEMA = database()
           and DATA_TYPE = 'enum'
           and CHARACTER_OCTET_LENGTH > 63`,
		},
		repair: {
			statement: "Shorten the enum label to 63 bytes or fewer.",
			cost: "Renaming an enum member rewrites every row holding it.",
		},
	},
	{
		code: "unportable_partial_index",
		spec: "2026-08-17 portability review",
		since: MINIMUM_SCHEMA_VERSION,
		summary: "a non-unique partial index that MySQL cannot represent",
		detection: {
			kind: "query",
			postgres: `
        select schemaname, indexname
          from pg_indexes
         where schemaname = current_schema()
           and indexdef ilike '% where %'`,
			mysql: `select null as table_name, null as index_name where false`,
		},
		repair: {
			statement:
				"Remove the shared index predicate, or manage target-specific access-path indexes outside the portable schema.",
			cost: "Removing the predicate can increase index size and write cost; a target-specific index adds deployment ownership.",
		},
	},
	{
		code: "unsupported_array_column",
		spec: "2026-08-17 portability review",
		since: MINIMUM_SCHEMA_VERSION,
		summary:
			"a PostgreSQL typed array that MySQL can store only as untyped JSON",
		detection: {
			kind: "query",
			postgres: `select table_name, column_name
                   from information_schema.columns
                  where table_schema = current_schema() and data_type = 'ARRAY'`,
			mysql: `select TABLE_NAME as table_name, COLUMN_NAME as column_name
                from information_schema.columns
               where TABLE_SCHEMA = database() and DATA_TYPE = 'json'`,
		},
		repair: {
			statement:
				"Replace the SQL array with a typed JSON column, or move the array to target-specific schema code.",
			cost: "JSON does not enforce one SQL element type. Target-specific schema code removes the shared portability guarantee.",
		},
	},
	{
		code: "unsupported_raw_expression",
		spec: "2026-08-17 portability review",
		since: MINIMUM_SCHEMA_VERSION,
		summary:
			"raw SQL whose references and dialect semantics cannot be validated",
		detection: {
			kind: "query",
			postgres: `select conrelid::regclass::text as table_name, conname as object_name
                   from pg_constraint
                  where contype = 'c'
                 union all
                 select schemaname || '.' || tablename, indexname
                   from pg_indexes
                  where schemaname = current_schema() and indexdef like '%(%'`,
			mysql: `select tc.TABLE_NAME as table_name, tc.CONSTRAINT_NAME as object_name
                from information_schema.table_constraints tc
               where tc.CONSTRAINT_SCHEMA = database() and tc.CONSTRAINT_TYPE = 'CHECK'
               union all
              select TABLE_NAME, INDEX_NAME
                from information_schema.statistics
               where TABLE_SCHEMA = database() and EXPRESSION is not null`,
		},
		repair: {
			statement:
				"Replace each raw node with structured expression nodes, or move the constraint to target-specific schema code.",
			cost: "Structured expressions support only the shared operator set. Target-specific schema code removes the shared portability guarantee.",
		},
	},
	{
		code: "unsupported_key_expression",
		spec: "2026-08-17 portability review",
		since: MINIMUM_SCHEMA_VERSION,
		summary: "an expression key with target-specific expression semantics",
		detection: {
			kind: "query",
			postgres: `select c.relname as table_name, i.relname as index_name
                   from pg_index x
                   join pg_class c on c.oid = x.indrelid
                   join pg_class i on i.oid = x.indexrelid
                  where x.indexprs is not null`,
			mysql: `select TABLE_NAME as table_name, INDEX_NAME as index_name
                from information_schema.statistics
               where TABLE_SCHEMA = database() and EXPRESSION is not null`,
		},
		repair: {
			statement:
				"Index physical columns only, or manage the expression index outside the shared schema.",
			cost: "A physical-column index can require a stored generated column. A target-specific index adds deployment ownership.",
		},
	},
	{
		code: "unportable_unique_key",
		spec: "EXP-002",
		since: MINIMUM_SCHEMA_VERSION,
		summary:
			"a table-level exact key that exceeds the supported InnoDB key budget",
		detection: {
			kind: "query",
			postgres: `select schemaname, indexname
                   from pg_indexes
                  where schemaname = current_schema() and indexdef ilike 'create unique%'`,
			mysql: `select null as table_name, null as index_name where false`,
		},
		repair: {
			statement:
				"Narrow the complete unique key, or replace it with a portable surrogate key.",
			cost: "Narrowing changes the value domain. A surrogate changes the database identity and every referencing foreign key.",
		},
	},
	{
		code: "unportable_self_referential_guard_action",
		spec: "EXP-018",
		since: MINIMUM_SCHEMA_VERSION,
		summary: "a native self-referential action that bypasses a MySQL row guard",
		detection: {
			kind: "query",
			postgres: `select con.conrelid::regclass::text as table_name, con.conname
                   from pg_constraint con
                  where con.contype = 'f' and con.conrelid = con.confrelid
                    and (con.confdeltype in ('c', 'n') or con.confupdtype in ('c', 'n'))`,
			mysql: `select rc.TABLE_NAME as table_name, rc.CONSTRAINT_NAME
                from information_schema.referential_constraints rc
               where rc.CONSTRAINT_SCHEMA = database()
                 and rc.TABLE_NAME = rc.REFERENCED_TABLE_NAME
                 and (rc.DELETE_RULE in ('CASCADE', 'SET NULL')
                   or rc.UPDATE_RULE in ('CASCADE', 'SET NULL'))`,
		},
		repair: {
			statement:
				"Remove the writing action, the mutation guard, or the self-reference.",
			cost: "Removing an action moves dependent-row updates to the application. Removing the guard weakens mutation protection.",
		},
	},
	{
		code: "unportable_regex_pattern",
		spec: "2026-08-17 portability review",
		since: MINIMUM_SCHEMA_VERSION,
		summary: "a regular expression outside the shared literal-substring subset",
		detection: {
			kind: "query",
			postgres: `select conrelid::regclass::text as table_name, conname
                   from pg_constraint
                  where contype = 'c' and pg_get_constraintdef(oid) like '% ~ %'`,
			mysql: `select tc.TABLE_NAME as table_name, tc.CONSTRAINT_NAME
                from information_schema.table_constraints tc
                join information_schema.check_constraints cc
                  on cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA
                 and cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
               where tc.CONSTRAINT_SCHEMA = database()
                 and lower(cc.CHECK_CLAUSE) like '%regexp%'`,
		},
		repair: {
			statement:
				"Use a literal substring with an optional start anchor, or enforce the richer pattern in application code.",
			cost: "The portable subset does not support classes, repetition, alternation, or end anchors. Application enforcement is not a database constraint.",
		},
	},
	{
		code: "unportable_self_referential_check_action",
		spec: "2026-08-17 portability review; scope widened 2026-08-21 (audit S-002)",
		since: MINIMUM_SCHEMA_VERSION,
		summary:
			"a MySQL self-referential action on a column a CHECK or partial-unique predicate column reads",
		detection: {
			kind: "query",
			postgres: `select con.conrelid::regclass::text as table_name, con.conname
                   from pg_constraint con
                  where con.contype = 'f' and con.conrelid = con.confrelid
                    and (con.confdeltype in ('c', 'n') or con.confupdtype in ('c', 'n'))`,
			mysql: `select rc.TABLE_NAME as table_name, rc.CONSTRAINT_NAME
                from information_schema.referential_constraints rc
               where rc.CONSTRAINT_SCHEMA = database()
                 and rc.TABLE_NAME = rc.REFERENCED_TABLE_NAME
                 and (rc.DELETE_RULE in ('CASCADE', 'SET NULL')
                   or rc.UPDATE_RULE in ('CASCADE', 'SET NULL'))`,
		},
		repair: {
			statement:
				"Remove the writing action, the conflicting CHECK or partial-unique predicate, or the self-reference.",
			cost: "Removing the action moves dependent-row updates to the application. Removing a CHECK or predicate weakens the stored value domain.",
		},
	},
	{
		code: "unportable_mysql_table_limit",
		spec: "2026-08-17 portability review",
		since: MINIMUM_SCHEMA_VERSION,
		summary:
			"a table exceeds an InnoDB column, key-part, index, or row-size limit",
		detection: {
			kind: "query",
			postgres: `select c.relname as table_name, 'column_count' as limit_kind
                   from pg_class c
                   join pg_attribute a on a.attrelid = c.oid
                  where c.relnamespace = current_schema()::regnamespace
                    and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
                  group by c.relname
                 having count(*) > 1017
                 union all
                 select c.relname, 'index_parts'
                   from pg_index i
                   join pg_class c on c.oid = i.indrelid
                  where c.relnamespace = current_schema()::regnamespace
                    and i.indnkeyatts > 16
                 union all
                 select tablename, 'index_count'
                   from pg_indexes
                  where schemaname = current_schema()
                  group by tablename
                 having count(*) > 64
                 union all
                 select table_name, 'row_size'
                   from information_schema.columns
                  where table_schema = current_schema()
                  group by table_name
                 having sum(coalesce(character_maximum_length, 0) * 4) > 65000`,
			mysql: `select null as table_name, null as limit_kind where false`,
		},
		repair: {
			statement:
				"Split the table, narrow bounded strings, combine indexes, or replace a wide key with a portable surrogate.",
			cost: "A split adds joins and foreign keys. Narrowing changes the value domain. Removing an index can make reads slower.",
		},
	},
	{
		code: "unportable_character_ordering",
		spec: "2026-08-17 portability review",
		since: MINIMUM_SCHEMA_VERSION,
		summary: "character ordering whose Unicode sort order differs by target",
		detection: {
			kind: "query",
			postgres: `select n.nspname as schema_name, c.relname as table_name, con.conname
                   from pg_constraint con
                   join pg_class c on c.oid = con.conrelid
                   join pg_namespace n on n.oid = c.relnamespace
                  where con.contype = 'c' and n.nspname = current_schema()`,
			mysql: `select TABLE_NAME, CONSTRAINT_NAME
                from information_schema.table_constraints
               where CONSTRAINT_SCHEMA = database() and CONSTRAINT_TYPE = 'CHECK'`,
		},
		repair: {
			statement:
				"Use exact equality or membership in the database, and perform target-independent sorting in application code.",
			cost: "Application ordering moves work out of indexes and can require additional rows to be read.",
		},
	},
	{
		code: "unportable_btree_index_width",
		spec: "2026-08-17 portability review",
		since: MINIMUM_SCHEMA_VERSION,
		summary:
			"a B-tree key or access path outside the shared entry-size ceiling",
		detection: {
			kind: "query",
			postgres: `select schemaname, indexname
                   from pg_indexes
                  where schemaname = current_schema()`,
			mysql: `select distinct TABLE_NAME as table_name, INDEX_NAME as index_name
                from information_schema.statistics
               where TABLE_SCHEMA = database()`,
		},
		repair: {
			statement:
				"Narrow the indexed columns. Use a surrogate for an exact key, or manage a target-specific non-unique access path.",
			cost: "Narrowing changes the value domain. A surrogate changes identity. A target-specific index adds deployment ownership.",
		},
	},
];

const RULES_BY_CODE: ReadonlyMap<string, RefusalRule> = new Map(
	REFUSAL_RULES.map((rule) => [rule.code, rule]),
);

/**
 * Whether a refusal applies to a compile targeting `version`.
 *
 * No version (authoring) ⇒ every rule applies, the strictest posture. A pinned
 * version ⇒ only rules whose `since` is at or before it. ISO-date strings order
 * correctly under `<=`.
 */
export const refusalActiveAt = (
	code: string,
	version: string | undefined,
): boolean => {
	const rule = RULES_BY_CODE.get(code);
	if (!rule) return true; // not a versioned refusal — baseline validation, always on
	if (version === undefined) return true;
	return rule.since <= version;
};

/**
 * Drop issues for versioned refusals not yet in effect at `version`.
 *
 * A code with no rule is never dropped — baseline validation (invalid names,
 * unresolved references) applies to every version. This is the whole runtime
 * surface of the mechanism: validators push as normal, and a pinned compile
 * filters out refusals newer than the pin.
 */
export const filterVersionedRefusals = <T extends { code: string }>(
	issues: T[],
	version: string | undefined,
): T[] => {
	if (version === undefined) return issues;
	return issues.filter((issue) => refusalActiveAt(issue.code, version));
};
