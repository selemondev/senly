# Database release history

Every release in `TABLE_VERSION_LAYERS` is immutable. A deployment may still need
to migrate from that database version after its HTTP API has been retired.
Removing an API from `SCHEMA_VERSION_REGISTRY` leaves the database layer and
its fingerprint in place.

The lock in `../schemas/schema-version-lock.json` stores a SHA-256 digest per
release date. Each digest covers the resolved, compiled table definitions,
including inherited columns, indexes, constraints and mutation guards. A
change to a shared historical definition can affect multiple releases.
Response snapshots and API support dates are tracked separately.

## Adding a release

1. Add a dated manifest and the new or changed tables under `versions/`.
   Register the layer in `versions/index.ts`.
2. From `packages/senly`, print the candidate lock.

   ```sh
   bun -e 'import { computeSchemaVersionLock } from "./src/schemas/version-lock"; console.log(JSON.stringify(computeSchemaVersionLock(), null, 2))'
   ```

3. Add the new date and digest to the lock. Investigate any change to an
   existing digest before proceeding. Run the same checks that CI includes
   in the package test shards from the repository root.

   ```sh
   bun test packages/senly/tests/schemas/version-lock.test.ts packages/senly/tests/schemas/versions
   ```

## Correcting history

Ship changes to deployed database behavior in a new layer with an upgrade
path. If a historical definition misrepresents what actually shipped, include
the evidence from the original release in the correction PR. Record the reason,
affected dates, old and new digests and compatibility impact in a dated note
beside the corrected manifest. Include a migration test starting from the
released schema and results for PostgreSQL and MySQL. Ask a database
maintainer to review the definition and lock diff together. Regenerating
the lock alone cannot establish compatibility.
