import { describe, test } from "vitest";

import { adapterConformanceCases } from "@/test-support/conformance/adapter";
import { familyConformanceCases } from "@/test-support/conformance/family";
import {
	tronAdapterHarness,
	tronFamilyHarness,
} from "@/test-support/tron/conformance";

describe("Tron conformance on recorded Nile HTTP", () => {
	for (const entry of adapterConformanceCases(tronAdapterHarness())) {
		test(`adapter: ${entry.name}`, entry.run, 60_000);
	}
	for (const entry of familyConformanceCases(tronFamilyHarness())) {
		test(`family: ${entry.name}`, entry.run, 60_000);
	}
});
