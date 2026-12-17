// @vitest-environment happy-dom
import { act, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { useWriteDialog } from "../src/components/use-write-dialog";
import type { WriteDialog } from "../src/components/use-write-dialog";

type Errors = { name?: string; email?: string };

type Probe = {
	dialog: WriteDialog<Errors>;
	open: boolean;
	value: string;
	setOpen: (open: boolean) => void;
	setValue: (value: string) => void;
	setEmail: (email: string) => void;
};

const NAME_REQUIRED = "Enter a name";
const EMAIL_FORMAT = "Enter an email address";

const check = (form: { name: string; email: string }): Errors => {
	const errors: Errors = {};
	if (form.name.trim() === "") errors.name = NAME_REQUIRED;
	if (form.email !== "" && !form.email.includes("@")) {
		errors.email = EMAIL_FORMAT;
	}
	return errors;
};

const Harness = ({
	calls,
	seeded,
	onRender,
}: {
	calls: string[];
	seeded: boolean;
	onRender: (probe: Probe) => void;
}) => {
	const [open, setOpen] = useState(false);
	const [value, setValue] = useState("");
	const [email, setEmail] = useState("");
	const form = useMemo(() => ({ name: value, email }), [value, email]);
	const dialog = useWriteDialog({
		open,
		onOpenChange: setOpen,
		dirty: value !== "",
		values: form,
		check,
		noErrors: {},
		resetRequests: () => calls.push("resetRequests"),
		seed: seeded ? () => calls.push("seed") : undefined,
		clearForm: () => {
			calls.push("clearForm");
			setValue("");
		},
	});
	onRender({ dialog, open, value, setOpen, setValue, setEmail });
	return null;
};

let root: Root | null = null;

const mount = async (
	seeded = true,
): Promise<{ probe: () => Probe; calls: string[] }> => {
	const calls: string[] = [];
	let latest: Probe | undefined;
	root = createRoot(document.createElement("div"));
	await act(async () => {
		root?.render(
			<Harness
				calls={calls}
				seeded={seeded}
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
		await run(() => probe().dialog.setErrors({ name: NAME_REQUIRED }));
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

	it("accepts only one submission before React renders the pending state", async () => {
		const { probe } = await mount(false);
		await run(() => probe().setOpen(true));
		await run(() => {
			const { dialog } = probe();
			expect(dialog.submitted()).toBe(true);
			expect(dialog.submitted()).toBe(false);
		});
		await run(() => probe().dialog.failed());
		await run(() => {
			expect(probe().dialog.submitted()).toBe(true);
		});
	});

	it("reports pending from submit until the write settles, and closes on success", async () => {
		const { probe } = await mount(false);
		await run(() => probe().setOpen(true));
		await run(() => probe().setValue("Acme"));
		await run(() => probe().dialog.submitted());
		expect(probe().dialog.pending).toBe(true);
		await run(() => probe().dialog.succeeded());
		expect(probe().dialog.pending).toBe(false);
		expect(probe().open).toBe(false);
		expect(probe().value).toBe("");
	});

	it("keeps a seeded form untouched while it closes on success and reseeds it on the next open", async () => {
		const { probe, calls } = await mount();
		await run(() => probe().setOpen(true));
		await run(() => probe().setValue("Acme"));
		await run(() => probe().dialog.submitted());
		calls.length = 0;
		await run(() => probe().dialog.succeeded());
		expect(probe().open).toBe(false);
		expect(probe().value).toBe("Acme");
		expect(calls).toEqual([]);

		await run(() => probe().setOpen(true));
		expect(calls).toEqual(["resetRequests", "seed"]);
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

	it("drops validation errors when the parent reopens the dialog", async () => {
		const { probe } = await mount();
		await run(() => probe().setOpen(true));
		await run(() => probe().dialog.setErrors({ name: NAME_REQUIRED }));
		await run(() => probe().setOpen(false));
		expect(probe().dialog.errors).toEqual({ name: NAME_REQUIRED });
		await run(() => probe().setOpen(true));
		expect(probe().dialog.errors).toEqual({});
		await run(() => probe().setValue("Acme"));
		await run(() => probe().setValue(""));
		expect(probe().dialog.errors).toEqual({});
	});

	it("clears a field's error as soon as the field holds a valid value", async () => {
		const { probe } = await mount();
		await run(() => probe().setOpen(true));
		await run(() => probe().dialog.setErrors(check({ name: "", email: "" })));
		expect(probe().dialog.errors).toEqual({ name: NAME_REQUIRED });
		await run(() => probe().setValue("A"));
		expect(probe().dialog.errors).toEqual({});
		await run(() => probe().setValue(" "));
		expect(probe().dialog.errors).toEqual({ name: NAME_REQUIRED });
	});

	it("shows no error on a field that has not shown one while the reader types", async () => {
		const { probe } = await mount();
		await run(() => probe().setOpen(true));
		await run(() => probe().setEmail("amina"));
		expect(probe().dialog.errors).toEqual({});
		await run(() => probe().setEmail(""));
		await run(() => probe().dialog.setErrors(check({ name: "", email: "" })));
		await run(() => probe().setEmail("amina"));
		expect(probe().dialog.errors).toEqual({ name: NAME_REQUIRED });
	});
});
