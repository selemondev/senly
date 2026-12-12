-- Run once as a trusted administrator in a single merchant's database.
-- Set the login credential separately through your secret manager.
BEGIN;
CREATE ROLE senly_mcp_reader LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE senly_mcp_reader SET default_transaction_read_only = on;
ALTER ROLE senly_mcp_reader SET statement_timeout = '5s';
CREATE SCHEMA senly_mcp;
REVOKE ALL ON SCHEMA senly_mcp FROM PUBLIC;

CREATE VIEW senly_mcp.payment_counts WITH (security_barrier = true) AS
SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
       currency, status::text AS status, count(*) AS records
FROM public.payment_intents
GROUP BY 1, 2, 3;

CREATE VIEW senly_mcp.invoice_counts WITH (security_barrier = true) AS
SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
       currency, status::text AS status, count(*) AS records
FROM public.invoices
GROUP BY 1, 2, 3;

REVOKE ALL ON senly_mcp.payment_counts, senly_mcp.invoice_counts FROM PUBLIC;
GRANT USAGE ON SCHEMA senly_mcp TO senly_mcp_reader;
GRANT SELECT ON senly_mcp.payment_counts, senly_mcp.invoice_counts TO senly_mcp_reader;
COMMIT;
