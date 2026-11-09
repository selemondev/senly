// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { useWriteDialog } from "../src/components/use-write-dialog";
import type { WriteDialog } from "../src/components/use-write-dialog";

type Errors = { name?: string };

type Probe = {
	dialog: WriteDialog<Errors>;
	open: boolean;
	value: string;
	setOpen: (open: boolean) => void;
	setValue: (value: string) => void;
};

const Harness = ({
	calls,
	keepErrors,
	onRender,
}: {
	calls: string[];
	keepErrors?: boolean;
	onRender: (probe: Probe) => void;
}) => {
	const [open, setOpen] = useState(false);
	const [value, setValue] = useState("");
	const dialog = useWriteDialog<Errors>({
		open,
		onOpenChange: setOpen,
		dirty: value !== "",
		noErrors: {},
		resetRequests: () => calls.push("resetRequests"),
		seed: () => calls.push("seed"),
		clearForm: () => {
			calls.push("clearForm");
			setValue("");
		},
		keepErrors,
	});
	onRender({ dialog, open, value, setOpen, setValue });
	return null;
};

let root: Root | null = null;

const mount = async (
	keepErrors?: boolean,
): Promise<{ probe: () => Probe; calls: string[] }> => {
	const calls: string[] = [];
	let latest: Probe | undefined;
	root = createRoot(document.createElement("div"));
	await act(async () => {
		root?.render(
			<Harness
				calls={calls}
				keepErrors={keepErrors}
				onRender={(probe) => {
					latest = probe;
				}}
			/>,
		);
	});
	return {
		calls,
		probe: () => {
			if (latest === undefined) throw new Error("harness did not render");
			return latest;
		},
	};
};

const run = (step: () => void) =>
	act(async () => {
		step();
	});

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
});

describe("useWriteDialog", () => {
	it("seeds the form and resets the request when the parent opens it", async () => {
		const { probe, calls } = await mount();
		calls.length = 0;
		await run(() => probe().setOpen(true));
		expect(probe().dialog.state).toBe("editing");
		expect(calls).toEqual(["resetRequests", "seed"]);
	});

	it("closes a clean form and clears its errors", async () => {
		const { probe } = await mount();
		await run(() => probe().setOpen(true));
		await run(() => probe().dialog.setErrors({ name: "Enter a name" }));
		await run(() => probe().dialog.sheet.onOpenChange(false));
		expect(probe().open).toBe(false);
		expect(probe().dialog.state).toBe("closed");
		expect(probe().dialog.errors).toEqual({});
	});

	it("asks before discarding a dirty form, then clears it and closes", async () => {
		const { probe } = await mount();
		await run(() => probe().setOpen(true));
		await run(() => probe().setValue("Acme"));
		await run(() => probe().dialog.sheet.onOpenChange(false));
		expect(probe().open).toBe(true);
		expect(probe().dialog.discardGuard.open).toBe(true);

		await run(() => probe().dialog.discardGuard.onOpenChange(false));
		expect(probe().dialog.discardGuard.open).toBe(false);
		expect(probe().value).toBe("Acme");

		await run(() => probe().dialog.sheet.onOpenChange(false));
		await run(() => probe().dialog.discardGuard.onDiscard());
		expect(probe().open).toBe(false);
		expect(probe().value).toBe("");
		expect(probe().dialog.state).toBe("closed");
	});

	it("reports pending from submit until the write settles, and closes on success", async () => {
		const { probe } = await mount();
		await run(() => probe().setOpen(true));
		await run(() => probe().setValue("Acme"));
		await run(() => probe().dialog.submitted());
		expect(probe().dialog.pending).toBe(true);
		await run(() => probe().dialog.succeeded());
		expect(probe().dialog.pending).toBe(false);
		expect(probe().open).toBe(false);
		expect(probe().value).toBe("");
	});

	it("closes without asking while a write runs and stays pending until it settles", async () => {
		const { probe, calls } = await mount();
		await run(() => probe().setOpen(true));
		await run(() => probe().setValue("Acme"));
		await run(() => probe().dialog.submitted());
		await run(() => probe().dialog.sheet.onOpenChange(false));
		expect(probe().open).toBe(false);
		expect(probe().dialog.discardGuard.open).toBe(false);
		expect(probe().dialog.state).toBe("background");
		expect(probe().dialog.pending).toBe(true);

		calls.length = 0;
		await run(() => probe().setOpen(true));
		expect(probe().dialog.state).toBe("submitting");
		expect(calls).toEqual([]);
		expect(probe().value).toBe("Acme");

		await run(() => probe().dialog.failed());
		expect(probe().dialog.state).toBe("failed");
		expect(probe().open).toBe(true);
	});

	it("keeps the idempotency key across a retry and rotates it after an edit", async () => {
		const { probe } = await mount();
		await run(() => probe().setOpen(true));
		const first = probe().dialog.idempotencyKey;
		await run(() => probe().dialog.submitted());
		await run(() => probe().dialog.failed());
		expect(probe().dialog.idempotencyKey).toBe(first);
		await run(() => probe().dialog.edited());
		expect(probe().dialog.idempotencyKey).not.toBe(first);
	});

	it("keeps validation errors across a clean close when asked to", async () => {
		const { probe } = await mount(true);
		await run(() => probe().setOpen(true));
		await run(() => probe().dialog.setErrors({ name: "Enter a name" }));
		await run(() => probe().dialog.sheet.onOpenChange(false));
		await run(() => probe().setOpen(true));
		expect(probe().dialog.errors).toEqual({ name: "Enter a name" });
	});
});
