/**
 * Who studio says it is when it writes: a journal and `actor_id` value, never
 * an `audit_logs.actor_type`. That column is the closed `audit_actor` enum, so
 * studio's writes are audited as `API`, the endpoint they run.
 */
export const STUDIO_ACTOR = "studio:dev";
