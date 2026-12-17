import { z } from "zod";

export const FRAME_WIDTH = 1024;
export const FRAME_HEIGHT = 640;

const API_URL = "https://billing.example.com/api/billing";
const CUSTOMER = {
	email: "clara.bennett@acme.test",
	first_name: "Clara",
	last_name: "Bennett",
};

const SPEED = 1.1;
const MIN_MOVE_MS = 120;
const PRESS_MS = 140;
const KEY_MS = 55;
const READ_MS = 2600;
const EVENT_GAP_MS = 1400;
const WAIT_MS = 8000;
const SETTLED_FRAMES = 4;
const JUMP_PX = 24;
const EDGE = 24;

export interface ReferenceParts {
	frame: HTMLIFrameElement;
	stage: HTMLElement;
	cursor: HTMLElement;
}

type FrameWindow = Window & typeof globalThis;

interface Scene {
	doc: Document;
	win: FrameWindow;
	parts: ReferenceParts;
	signal: AbortSignal;
}

class Stopped extends Error {}

function sleep(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		if (signal.aborted) return reject(new Stopped());
		const onAbort = () => {
			window.clearTimeout(timer);
			reject(new Stopped());
		};
		const timer = window.setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

function nextFrame(signal: AbortSignal) {
	return new Promise<number>((resolve, reject) => {
		if (signal.aborted) return reject(new Stopped());
		const onAbort = () => {
			window.cancelAnimationFrame(frame);
			reject(new Stopped());
		};
		const frame = window.requestAnimationFrame((time) => {
			signal.removeEventListener("abort", onAbort);
			resolve(time);
		});
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

async function waitFor<T>(
	find: () => T | null | undefined,
	signal: AbortSignal,
): Promise<T> {
	const deadline = performance.now() + WAIT_MS;
	for (;;) {
		const found = find();
		if (found) return found;
		if (performance.now() > deadline)
			throw new Error("The Reference did not show the expected screen.");
		await sleep(100, signal);
	}
}

function findButton(root: ParentNode, name: string) {
	for (const button of root.querySelectorAll<HTMLElement>("button")) {
		if (button.offsetParent !== null && button.textContent?.trim() === name)
			return button;
	}
	return null;
}

function findOperation(doc: Document, title: string) {
	for (const link of doc.querySelectorAll<HTMLAnchorElement>(
		'nav[aria-label="API reference"] a',
	)) {
		if (link.lastElementChild?.textContent === title) return link;
	}
	return null;
}

function scrollParent(element: HTMLElement) {
	for (let node = element.parentElement; node; node = node.parentElement) {
		const { overflowY } = getComputedStyle(node);
		if (
			(overflowY === "auto" || overflowY === "scroll") &&
			node.scrollHeight > node.clientHeight
		)
			return node;
	}
	return null;
}

// Scrolls only the container inside the frame: scrollIntoView would also scroll the docs page around it.
function bringIntoView(target: HTMLElement) {
	const container = scrollParent(target);
	if (!container) return;
	const box = container.getBoundingClientRect();
	const rect = target.getBoundingClientRect();
	if (rect.top >= box.top + EDGE && rect.bottom <= box.bottom - EDGE) return;
	container.scrollBy({
		top: rect.top - box.top - box.height / 2 + rect.height / 2,
		behavior: "smooth",
	});
}

function centreOf({ frame, stage }: ReferenceParts, target: HTMLElement) {
	const area = stage.getBoundingClientRect();
	const box = frame.getBoundingClientRect();
	const scale = box.width / FRAME_WIDTH;
	const rect = target.getBoundingClientRect();
	return {
		x: box.left - area.left + (rect.left + rect.width / 2) * scale,
		y: box.top - area.top + (rect.top + rect.height / 2) * scale,
	};
}

async function settle(scene: Scene, target: HTMLElement) {
	const deadline = performance.now() + WAIT_MS;
	let last = centreOf(scene.parts, target);
	for (let still = 0; still < SETTLED_FRAMES;) {
		const time = await nextFrame(scene.signal);
		if (time > deadline) return;
		const now = centreOf(scene.parts, target);
		still = now.x === last.x && now.y === last.y ? still + 1 : 0;
		last = now;
	}
}

function showing(target: HTMLElement) {
	const container = scrollParent(target);
	if (!container) return true;
	const box = container.getBoundingClientRect();
	const rect = target.getBoundingClientRect();
	const centre = rect.top + rect.height / 2;
	return centre > box.top && centre < box.bottom;
}

async function glide(scene: Scene, target: HTMLElement) {
	const { cursor } = scene.parts;
	const { e: fromX, f: fromY } = new DOMMatrix(cursor.style.transform);
	let to = centreOf(scene.parts, target);
	const distance = Math.hypot(to.x - fromX, to.y - fromY);
	const duration = Math.max(distance / SPEED, MIN_MOVE_MS);
	let start: number | undefined;
	for (;;) {
		const time = await nextFrame(scene.signal);
		start ??= time;
		const now = centreOf(scene.parts, target);
		if (Math.hypot(now.x - to.x, now.y - to.y) > JUMP_PX) return false;
		to = now;
		const progress = Math.min((time - start) / duration, 1);
		const eased = 1 - (1 - progress) ** 2;
		const x = fromX + (to.x - fromX) * eased;
		const y = fromY + (to.y - fromY) * eased;
		cursor.style.transform = `translate(${x}px, ${y}px)`;
		if (progress === 1) return true;
	}
}

async function moveTo(scene: Scene, target: HTMLElement) {
	for (;;) {
		bringIntoView(target);
		await settle(scene, target);
		if ((await glide(scene, target)) && showing(target)) return;
	}
}

async function press(scene: Scene) {
	const { cursor } = scene.parts;
	cursor.dataset.press = "";
	try {
		await sleep(PRESS_MS, scene.signal);
	} finally {
		delete cursor.dataset.press;
	}
}

async function click(scene: Scene, target: HTMLElement) {
	await moveTo(scene, target);
	await press(scene);
	target.click();
}

function setValue(scene: Scene, input: HTMLInputElement, value: string) {
	Object.getOwnPropertyDescriptor(
		scene.win.HTMLInputElement.prototype,
		"value",
	)?.set?.call(input, value);
	input.dispatchEvent(new scene.win.Event("input", { bubbles: true }));
}

async function type(scene: Scene, field: string, text: string) {
	const input = await waitFor(
		() =>
			scene.doc.querySelector<HTMLInputElement>(`input[id="_body._${field}"]`),
		scene.signal,
	);
	await moveTo(scene, input);
	await press(scene);
	setValue(scene, input, "");
	for (const character of text) {
		await sleep(KEY_MS, scene.signal);
		setValue(scene, input, input.value + character);
	}
}

// Replacing the location instead of following the link keeps the docs page's history free of the demo's steps.
async function openOperation(scene: Scene, title: string) {
	const link = await waitFor(
		() => findOperation(scene.doc, title),
		scene.signal,
	);
	await moveTo(scene, link);
	await press(scene);
	scene.doc.querySelector("main")?.scrollTo({ top: 0 });
	scene.win.location.replace(link.href);
	return waitFor(() => {
		const heading = scene.doc.querySelector("main h1");
		const form = scene.doc.querySelector<HTMLFormElement>("main form");
		return heading?.textContent === title && form ? form : null;
	}, scene.signal);
}

async function send(scene: Scene, form: HTMLFormElement, until: string) {
	const stale = findButton(form, "Close");
	if (stale) await click(scene, stale);
	await click(
		scene,
		await waitFor(() => findButton(form, "Send"), scene.signal),
	);
	await waitFor(() => findButton(form, until), scene.signal);
}

interface CustomerFields {
	email?: string;
	first_name?: string;
	last_name?: string;
	metadata?: Record<string, string>;
}

function request(
	scene: Scene,
	method: string,
	path: string,
	body?: CustomerFields,
) {
	return scene.win.fetch(`${API_URL}${path}`, {
		method,
		headers: { "content-type": "application/json" },
		body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
	});
}

const customerIdSchema = z.object({ id: z.string() });
const customerListSchema = z.object({
	data: z.array(customerIdSchema.nullable().catch(null)),
});

async function findCustomerIds(scene: Scene): Promise<string[]> {
	const response = await request(
		scene,
		"GET",
		`/customers?email=${encodeURIComponent(CUSTOMER.email)}`,
	);
	if (!response.ok) return [];
	const parsed = customerListSchema.safeParse(await response.json());
	if (!parsed.success) return [];
	return parsed.data.data.flatMap((customer) =>
		customer === null ? [] : [customer.id],
	);
}

async function removeCustomer(scene: Scene) {
	for (const id of await findCustomerIds(scene)) {
		await request(scene, "DELETE", `/customers/${id}`);
	}
}

async function listCustomers(scene: Scene) {
	const form = await openOperation(scene, "List customers");
	await send(scene, form, "Close");
	await sleep(READ_MS, scene.signal);
}

async function createCustomer(scene: Scene) {
	const form = await openOperation(scene, "Create a customer");
	if (!scene.doc.getElementById("_body._email")) {
		await click(
			scene,
			await waitFor(() => findButton(form, "Body"), scene.signal),
		);
	}
	await type(scene, "email", CUSTOMER.email);
	await type(scene, "first_name", CUSTOMER.first_name);
	await type(scene, "last_name", CUSTOMER.last_name);
	await send(scene, form, "Close");
	await sleep(READ_MS, scene.signal);
}

async function streamEvents(scene: Scene) {
	const form = await openOperation(scene, "Stream events");
	let [id] = await findCustomerIds(scene);
	if (id === undefined) {
		await request(scene, "POST", "/customers", CUSTOMER);
		[id] = await findCustomerIds(scene);
	}
	if (id === undefined) throw new Error("The demo customer was not created.");
	await send(scene, form, "Stop stream");
	await sleep(EVENT_GAP_MS, scene.signal);
	await request(scene, "PUT", `/customers/${id}`, {
		metadata: { plan_tier: "scale" },
	});
	await sleep(EVENT_GAP_MS, scene.signal);
	await request(scene, "DELETE", `/customers/${id}`);
	await sleep(READ_MS, scene.signal);
	const stop = findButton(form, "Stop stream");
	if (stop) await click(scene, stop);
	await sleep(READ_MS / 2, scene.signal);
}

export async function playReference(
	parts: ReferenceParts,
	signal: AbortSignal,
) {
	// SAFETY: the frame is same-origin, so its window carries the full set of globals; its own realm's
	// setter and event classes are what React inside it listens for.
	const win = parts.frame.contentWindow as FrameWindow | null;
	const doc = parts.frame.contentDocument;
	if (!win || !doc) return;
	const scene: Scene = { doc, win, parts, signal };
	const { cursor, stage } = parts;
	if (!cursor.style.transform)
		cursor.style.transform = `translate(${stage.clientWidth / 2}px, ${stage.clientHeight / 2}px)`;
	cursor.dataset.visible = "";
	try {
		while (!signal.aborted) {
			try {
				await removeCustomer(scene);
				await listCustomers(scene);
				await createCustomer(scene);
				await streamEvents(scene);
			} catch (error) {
				if (error instanceof Stopped || signal.aborted) return;
				await sleep(READ_MS, signal).catch(() => undefined);
			}
		}
	} finally {
		delete cursor.dataset.visible;
	}
}
