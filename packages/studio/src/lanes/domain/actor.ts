/**
 * Who studio says it is when it writes.
 *
 * This string belongs in the connector's own journal, and at most in an audit
 * row's free-form `actor_id` varchar. It is NOT an `audit_logs.actor_type`:
 * that column is the closed Postgres enum
 * `audit_actor('PROVIDER','SYSTEM','API')` (see
 * `packages/senly/src/schema-registry/versions/2026-08-27/tables/audit-logs.ts`),
 * and adding a member to it is a schema migration this phase does not make.
 * Every write studio runs is audited as `API`, which is honest: it runs the
 * api's own endpoint.
 */
export const STUDIO_ACTOR = "studio:dev";
