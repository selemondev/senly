import { describe, expect, expectTypeOf, it } from "vitest";

import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";

import expectedKeys from "./internal-adapter-keys.json";

describe("createInternalAdapter", () => {
	it("returns every method the adapter had before it was split by record family", () => {
		const adapter = createInternalAdapter(
			partialFake<DBAdapter<SenlyOptions>>({}),
		);

		expect(Object.keys(adapter).sort()).toEqual(expectedKeys);
	});

	it("types its result as InternalAdapter", () => {
		expectTypeOf<
			keyof ReturnType<typeof createInternalAdapter>
		>().toEqualTypeOf<keyof InternalAdapter>();
	});
});
