import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { RegisteredSchemaVersion } from "../src/schemas/registry";
import { SCHEMA_VERSION_REGISTRY } from "../src/schemas/registry";
import {
	describeBreakingChanges,
	findBreakingChanges,
	readResponseSnapshot,
	responseSnapshotPath,
	snapshotResponseSchemas,
} from "../src/schemas/response-snapshot";

let refused = false;
for (const version of Object.keys(
	SCHEMA_VERSION_REGISTRY,
) as RegisteredSchemaVersion[]) {
	const current = snapshotResponseSchemas(version);
	const committed = readResponseSnapshot(version);
	const breaking = committed ? findBreakingChanges(committed, current) : [];
	if (breaking.length > 0) {
		refused = true;
		console.error(
			`Refusing to update the ${version} snapshot. A released API version keeps every response field; register a new version for these changes:`,
		);
		for (const line of describeBreakingChanges(version, breaking)) {
			console.error(`  ${line}`);
		}
		continue;
	}
	const path = responseSnapshotPath(version);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(current, null, "\t")}\n`);
	console.log(
		`${version}: ${Object.keys(current).length} response schemas written to ${path}`,
	);
}
process.exit(refused ? 1 : 0);
