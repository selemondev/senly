/**
 * Compare the invariant registry with an independently maintained manifest.
 * Every other harness test consumes the registry, so a missing invariant would
 * otherwise remove its own detection.
 */
import { describe, expect, it } from "vitest";

import { MANIFEST, RETIRED } from "@/harness/invariant-manifest";
import { INVARIANTS, KNOWN_FINDINGS } from "@/harness/invariants";

const registry = [...INVARIANTS].sort((a, b) => a.id.localeCompare(b.id));
const manifest = [...MANIFEST].sort((a, b) => a.id.localeCompare(b.id));

describe("invariant registry vs frozen manifest", () => {
	it("contains exactly the manifested ids — nothing lost, nothing unlisted", () => {
		const inRegistry = registry.map((entry) => entry.id);
		const inManifest = manifest.map((entry) => entry.id);
		const lost = inManifest.filter((id) => !inRegistry.includes(id));
		const unlisted = inRegistry.filter((id) => !inManifest.includes(id));
		expect(
			lost.join(", "),
			`manifested invariants MISSING from the registry — if this is a deliberate retirement, delete the manifest line and add a RETIRED entry in the same commit: ${lost.join(", ")}`,
		).toBe("");
		expect(
			unlisted.join(", "),
			`invariants in the registry that the manifest does not list — add them: ${unlisted.join(", ")}`,
		).toBe("");
	});

	it("agrees on status and phase for every invariant", () => {
		const drift: string[] = [];
		for (const entry of manifest) {
			const actual = registry.find((candidate) => candidate.id === entry.id);
			if (!actual) continue;
			if (actual.status !== entry.status) {
				drift.push(
					`${entry.id}: manifest says ${entry.status}, registry says ${actual.status}`,
				);
			}
			if (actual.phase !== entry.phase) {
				drift.push(
					`${entry.id}: manifest says phase ${entry.phase}, registry says ${actual.phase}`,
				);
			}
		}
		expect(drift.join("\n"), `manifest drift:\n${drift.join("\n")}`).toBe("");
	});

	it("has no duplicate ids", () => {
		const ids = registry.map((entry) => entry.id);
		expect(ids.length - new Set(ids).size).toBe(0);
	});

	it("does not readmit a retired invariant without a decision", () => {
		const retiredIds = RETIRED.map((entry) => entry.id);
		const readmitted = registry
			.map((entry) => entry.id)
			.filter((id) => retiredIds.includes(id));
		expect(
			readmitted.join(", "),
			`these were retired because the compiler now refuses the shape; re-adding one means the refusal was removed, which needs saying out loud: ${readmitted.join(", ")}`,
		).toBe("");
	});

	it("every KNOWN_FINDINGS key names a live invariant", () => {
		// An orphaned finding entry silently permits nothing and can hide that no
		// live invariant needs the tolerance.
		const ids = registry.map((entry) => entry.id);
		const orphans = Object.keys(KNOWN_FINDINGS).filter(
			(id) => !ids.includes(id),
		);
		expect(
			orphans.join(", "),
			`KNOWN_FINDINGS entries with no matching invariant: ${orphans.join(", ")}`,
		).toBe("");
	});

	it("every `open` invariant has a KNOWN_FINDINGS entry, and no other status does", () => {
		const mislabelled: string[] = [];
		for (const entry of registry) {
			const known = entry.id in KNOWN_FINDINGS;
			if (entry.status === "open" && !known) {
				mislabelled.push(`${entry.id} is open but has no finding`);
			}
			if (entry.status !== "open" && known) {
				mislabelled.push(
					`${entry.id} is ${entry.status} but carries a finding entry`,
				);
			}
		}
		expect(mislabelled.join("\n")).toBe("");
	});
});
