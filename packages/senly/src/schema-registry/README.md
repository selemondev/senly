# Database release history

Every release in `TABLE_VERSION_LAYERS` is immutable because a deployment may still need to migrate from that database version after its HTTP API has been retired. Removing an API from `SCHEMA_VERSION_REGISTRY` leaves the database layer and its fingerprint in place.

The lock at `../schemas/schema-version-lock.json` stores one SHA-256 digest per release date covering the resolved, compiled table definitions, including inherited columns, indexes, constraints, and mutation guards. Changing a shared historical definition can affect multiple releases, while response snapshots and API support dates are tracked separately.

## Adding a release

1. Add a dated manifest along with the new or changed tables under `versions/`, then register the layer in `versions/index.ts`.
2. Print the candidate lock from `packages/senly`.

   ```sh
   bun -e 'import { computeSchemaVersionLock } from "./src/schemas/version-lock"; console.log(JSON.stringify(computeSchemaVersionLock(), null, 2))'
   ```

3. Add the new date and digest to the lock, and investigate any change to an existing digest before continuing. From the repository root, run the same checks that CI includes in the package test shards.

   ```sh
   bun test packages/senly/tests/schemas/version-lock.test.ts packages/senly/tests/schemas/versions
   ```

## Correcting history

Ship changes to deployed database behavior in a new layer with an upgrade path. If a historical definition misrepresents what actually shipped, include evidence from the original release in the correction PR. In a dated note beside the corrected manifest, record the reason, affected dates, old and new digests, and compatibility impact. Add a migration test starting from the released schema and report the test results for PostgreSQL and MySQL. For review, ask a database maintainer to inspect the definition and lock diff together, because regenerating the lock alone cannot establish compatibility.
