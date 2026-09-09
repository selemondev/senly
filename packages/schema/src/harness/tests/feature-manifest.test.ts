/**
 * The feature-to-test coverage manifest is self-consistent, and every declared
 * feature is actually exercised at an executable-semantic layer.
 *
 * Every supported feature must name executable semantic coverage or document
 * why that coverage is unavailable. A builder feature without a manifest entry
 * remains unverified and fails this suite.
 */
import { describe, expect, it } from "vitest";

import {
	FEATURE_MANIFEST,
	manifestViolations,
} from "@/harness/conformance/feature-manifest";

describe("feature-to-test coverage manifest", () => {
	it("is non-empty and internally consistent", () => {
		expect(FEATURE_MANIFEST.length).toBeGreaterThan(0);
		expect(manifestViolations(FEATURE_MANIFEST)).toEqual([]);
	});

	it("reports a feature with no executable-semantic coverage and no reason", () => {
		const violations = manifestViolations([
			{
				id: "column/ghost",
				cov: {
					ir: true,
					pgSnapshot: true,
					mySnapshot: true,
					pgExec: false,
					myExec: false,
					differential: false,
					invalid: true,
					property: true,
				},
			},
		]);
		expect(
			violations,
			"a snapshot-only feature with no reason must be flagged",
		).toEqual([
			"column/ghost has no executable semantic coverage and no documented reason",
		]);
	});

	it("accepts a feature whose missing executable layer is documented", () => {
		const violations = manifestViolations([
			{
				id: "column/ghost",
				cov: {
					ir: true,
					pgSnapshot: true,
					mySnapshot: true,
					pgExec: false,
					myExec: false,
					differential: false,
					invalid: true,
					property: true,
				},
				reason: "declared for snapshot purposes only; no live target runs it.",
			},
		]);
		expect(violations).toEqual([]);
	});

	it("reports duplicate feature ids", () => {
		const base = FEATURE_MANIFEST[0]?.cov ?? {
			ir: true,
			pgSnapshot: false,
			mySnapshot: false,
			pgExec: true,
			myExec: true,
			differential: false,
			invalid: false,
			property: true,
		};
		const violations = manifestViolations([
			{ id: "a/x", cov: { ...base } },
			{ id: "a/x", cov: { ...base } },
		]);
		expect(violations).toContain("duplicate feature id a/x");
	});
});
