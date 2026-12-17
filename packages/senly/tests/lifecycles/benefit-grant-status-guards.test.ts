import { benefitGrantLifecycle } from "@senly/machines/benefit_grant/benefit_grant.transition.machine";
import { describe, expect, test } from "vitest";

import {
	REVOCABLE_GRANTED_GRANT_STATUSES,
	REVOCABLE_ON_BENEFIT_DELETE_GRANT_STATUSES,
	REVOCABLE_PENDING_GRANT_STATUSES,
} from "@/core/benefits/grant-statuses";

const expectNarrowerGuard = (
	narrow: readonly string[],
	sources: readonly string[],
) => {
	expect(narrow.length).toBeGreaterThan(0);
	for (const status of narrow) expect(sources).toContain(status);
};

describe("benefit grant status guards narrower than REVOKE", () => {
	test.each([
		["revoking a pending grant", REVOCABLE_PENDING_GRANT_STATUSES],
		["revoking a granted grant", REVOCABLE_GRANTED_GRANT_STATUSES],
		[
			"revoking the ungranted grants of a deleted benefit",
			REVOCABLE_ON_BENEFIT_DELETE_GRANT_STATUSES,
		],
	])("%s stays within the lifecycle sources", (_, narrow) => {
		expectNarrowerGuard(
			narrow,
			benefitGrantLifecycle.sources({ type: "REVOKE" }),
		);
	});
});
