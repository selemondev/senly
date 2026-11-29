import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { findUnreadProperties } from "./unread-properties.ts";

const fixtures = join(import.meta.dirname, "fixtures");

test("reports properties that are only declared, assigned, deleted or set in object literals", () => {
	const report = findUnreadProperties({
		root: fixtures,
		tsconfig: join(fixtures, "tsconfig.json"),
		types: { "metadata.ts": ["FieldMeta", "TableMeta"] },
		allowed: [
			{ property: "FieldMeta.allowed", reason: "read by a consumer" },
			{ property: "FieldMeta.removed", reason: "read by a consumer" },
		],
	});

	assert.deepEqual(report.unread, [
		{ property: "FieldMeta.assigned", file: "metadata.ts", line: 3 },
		{ property: "FieldMeta.deleted", file: "metadata.ts", line: 5 },
		{ property: "FieldMeta.literalOnly", file: "metadata.ts", line: 9 },
		{ property: "FieldMeta.nested.innerUnread", file: "metadata.ts", line: 12 },
	]);
	assert.deepEqual(
		report.unmatchedAllowances.map((allowance) => allowance.property),
		["FieldMeta.removed"],
	);
});
