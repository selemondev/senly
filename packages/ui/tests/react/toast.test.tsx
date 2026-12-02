import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import type {
	ToastManagerAddOptions,
	ToastManagerUpdateOptions,
} from "@base-ui/react/toast";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { manager } from "../../src/lib/toast-store";
import { toast } from "../../src/toast";

interface DeckToast {
	id: string;
	type?: string;
	title?: unknown;
	priority?: string;
	timeout?: number;
	limited?: boolean;
	transitionStatus?: string;
	actionProps?: { children?: unknown };
}

interface DeckState {
	timeout: number;
	limit: number;
	viewport: { ownerDocument: { activeElement: null } };
	toasts: DeckToast[];
	hovering: boolean;
	focused: boolean;
	isWindowFocused: boolean;
	prevFocusElement: null;
}

interface Deck {
	state: { toasts: DeckToast[] };
	timers: Map<string, unknown>;
	addToast(toast: ToastManagerAddOptions<object>): string;
	updateToast(id: string, updates: ToastManagerUpdateOptions<object>): void;
	closeToast(id?: string): void;
	removeToast(id: string): void;
	clearTimers(): void;
}

const require = createRequire(import.meta.url);
// SAFETY: Base UI ships the store behind its Toaster unexported; Deck lists the members the Toaster calls.
const { ToastStore } = (await import(
	pathToFileURL(
		join(dirname(require.resolve("@base-ui/react/toast")), "store.mjs"),
	).href
)) as { ToastStore: new (state: DeckState) => Deck };

let deck: Deck;
let unsubscribe: () => void;

beforeEach(() => {
	deck = new ToastStore({
		timeout: 5000,
		limit: 3,
		viewport: { ownerDocument: { activeElement: null } },
		toasts: [],
		hovering: false,
		focused: false,
		isWindowFocused: true,
		prevFocusElement: null,
	});
	unsubscribe = manager[" subscribe"](({ action, options }) => {
		if (action === "update") deck.updateToast(options.id, options.updates);
		else if (action === "close") deck.closeToast(options.id);
		else deck.addToast(options);
	});
});

afterEach(() => {
	unsubscribe();
	deck.clearTimers();
});

function closeByUser(id: string): void {
	deck.closeToast(id);
	deck.removeToast(id);
}

function shown(): DeckToast[] {
	return deck.state.toasts.filter((item) => item.transitionStatus !== "ending");
}

describe("toast.promise", () => {
	it("brings the outcome back after the user closed the loading toast", async () => {
		const work = Promise.withResolvers<string>();
		const result = toast.promise(work.promise, {
			loading: { title: "Saving plan" },
			success: (name) => ({ title: `Saved ${name}` }),
			error: { title: "Couldn't save plan" },
		});
		const [loading] = deck.state.toasts;
		if (!loading) throw new Error("The loading toast was not shown");
		closeByUser(loading.id);
		expect(deck.state.toasts).toEqual([]);

		work.resolve("Pro");

		expect(await result).toEqual({ ok: true, value: "Pro" });
		expect(shown()).toMatchObject([
			{ id: loading.id, type: "success", title: "Saved Pro" },
		]);
	});

	it("turns a failed loading toast into a high-priority error that dismisses itself after 8 s", async () => {
		const failure = new Error("network down");
		const result = await toast.promise(Promise.reject(failure), {
			loading: { title: "Saving plan" },
			success: { title: "Saved plan" },
			error: () => ({
				title: "Couldn't save plan",
				action: { label: "Retry", onClick() {} },
			}),
		});

		expect(result).toEqual({ ok: false, error: failure });
		const [errorToast] = shown();
		if (!errorToast) throw new Error("The error toast was not shown");
		expect(errorToast).toMatchObject({
			type: "error",
			title: "Couldn't save plan",
			priority: "high",
			timeout: 8000,
			actionProps: { children: "Retry" },
		});
		expect(deck.timers.has(errorToast.id)).toBe(true);
	});

	it("shows the error step and resolves when the success mapper throws", async () => {
		const mapperError = new Error("unexpected shape");
		const result = await toast.promise(Promise.resolve({}), {
			loading: { title: "Saving plan" },
			success: () => {
				throw mapperError;
			},
			error: (error) => ({ title: `Couldn't save plan: ${String(error)}` }),
		});

		expect(result).toEqual({ ok: false, error: mapperError });
		expect(shown()).toMatchObject([
			{
				type: "error",
				title: "Couldn't save plan: Error: unexpected shape",
			},
		]);
	});

	it("closes the loading toast and resolves when the error mapper throws too", async () => {
		const failure = new Error("network down");
		const result = await toast.promise(Promise.reject(failure), {
			loading: { title: "Saving plan" },
			success: { title: "Saved plan" },
			error: () => {
				throw new Error("mapper broke");
			},
		});

		expect(result).toEqual({ ok: false, error: failure });
		expect(shown()).toEqual([]);
	});
});

describe("toast.dismiss", () => {
	it("drops a loading toast so a later outcome for it stays hidden", () => {
		const id = toast.loading({ title: "Importing rows" });
		toast.dismiss(id);
		deck.removeToast(id);

		toast.update(id, { type: "success", title: "Imported rows" });

		expect(deck.state.toasts).toEqual([]);
	});
});

describe("toast limit", () => {
	it("hides the oldest toast when a returning outcome becomes the newest", () => {
		const loading = toast.loading({ title: "Exporting CSV" });
		closeByUser(loading);
		const first = toast.info({ title: "First" });
		toast.info({ title: "Second" });
		toast.info({ title: "Third" });

		toast.update(loading, { type: "success", title: "Exported CSV" });

		expect(shown().map(({ id, limited }) => ({ id, limited }))).toEqual([
			{ id: loading, limited: false },
			expect.objectContaining({ limited: false }),
			expect.objectContaining({ limited: false }),
			{ id: first, limited: true },
		]);
	});
});
