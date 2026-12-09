export const WEBHOOKS_FRAME_WIDTH = 1280;
export const WEBHOOKS_FRAME_HEIGHT = 800;

const SPEED = 1.0;
const MIN_MOVE_MS = 140;
const PRESS_MS = 150;
const READ_MS = 2800;
const WAIT_MS = 12_000;
const EDGE = 28;

export interface WebhooksDemoParts {
	frame: HTMLIFrameElement;
	stage: HTMLElement;
	cursor: HTMLElement;
}

class Stopped extends Error {}

function sleep(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		if (signal.aborted) return reject(new Stopped());
		const timer = window.setTimeout(resolve, ms);
		signal.addEventListener(
			"abort",
			() => {
				window.clearTimeout(timer);
				reject(new Stopped());
			},
			{ once: true },
		);
	});
}

function nextFrame(signal: AbortSignal) {
	return new Promise<number>((resolve, reject) => {
		if (signal.aborted) return reject(new Stopped());
		const id = window.requestAnimationFrame(resolve);
		signal.addEventListener(
			"abort",
			() => {
				window.cancelAnimationFrame(id);
				reject(new Stopped());
			},
			{ once: true },
		);
	});
}

function easeOutCubic(t: number): number {
	return 1 - (1 - t) ** 3;
}

function waitForElement<T extends Element>(
	find: () => T | null,
	signal: AbortSignal,
	timeout = WAIT_MS,
): Promise<T> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) return reject(new Stopped());
		const start = performance.now();
		const tick = () => {
			if (signal.aborted) return reject(new Stopped());
			const found = find();
			if (found) return resolve(found);
			if (performance.now() - start > timeout) return reject(new Stopped());
			window.setTimeout(tick, 120);
		};
		tick();
	});
}

interface StagePoint {
	x: number;
	y: number;
}

function stagePoint(el: Element, parts: WebhooksDemoParts): StagePoint {
	const rect = el.getBoundingClientRect();
	const scale = parts.stage.clientWidth / WEBHOOKS_FRAME_WIDTH;
	return {
		x: Math.max(
			EDGE,
			Math.min(
				parts.stage.clientWidth - EDGE,
				(rect.left + rect.width / 2) * scale,
			),
		),
		y: Math.max(
			EDGE,
			Math.min(
				parts.stage.clientHeight - EDGE,
				(rect.top + rect.height / 2) * scale,
			),
		),
	};
}

async function moveCursor(
	cursor: HTMLElement,
	from: { x: number; y: number },
	to: { x: number; y: number },
	signal: AbortSignal,
): Promise<{ x: number; y: number }> {
	const dist = Math.hypot(to.x - from.x, to.y - from.y);
	const duration = Math.max(MIN_MOVE_MS, Math.min(900, dist * 1.4 * SPEED));
	const start = performance.now();
	while (true) {
		const now = await nextFrame(signal);
		const t = Math.min(1, (now - start) / duration);
		const k = easeOutCubic(t);
		const x = from.x + (to.x - from.x) * k;
		const y = from.y + (to.y - from.y) * k;
		cursor.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
		if (t >= 1) break;
	}
	return to;
}

async function clickTarget(
	el: HTMLElement,
	parts: WebhooksDemoParts,
	pos: { x: number; y: number },
	signal: AbortSignal,
): Promise<{ x: number; y: number }> {
	const next = await moveCursor(
		parts.cursor,
		pos,
		stagePoint(el, parts),
		signal,
	);
	parts.cursor.dataset.pressed = "";
	await sleep(PRESS_MS, signal);
	el.click();
	delete parts.cursor.dataset.pressed;
	await sleep(220, signal);
	return next;
}

function findExpandButtons(doc: Document): HTMLButtonElement[] {
	return [...doc.querySelectorAll<HTMLButtonElement>("tbody tr button")].filter(
		(btn) => {
			const label = (btn.getAttribute("aria-label") ?? "").toLowerCase();
			return (
				label.includes("expand") ||
				label.includes("collapse") ||
				btn.hasAttribute("aria-expanded")
			);
		},
	);
}

function findButtonByText(
	doc: Document,
	text: string,
): HTMLButtonElement | null {
	const target = text.toLowerCase();
	for (const btn of doc.querySelectorAll<HTMLButtonElement>("button")) {
		if ((btn.textContent ?? "").trim().toLowerCase() === target) return btn;
	}
	return null;
}

export async function playWebhooks(
	parts: WebhooksDemoParts,
	signal: AbortSignal,
): Promise<void> {
	const { cursor } = parts;
	let pos = {
		x: parts.stage.clientWidth * 0.65,
		y: parts.stage.clientHeight * 0.45,
	};
	cursor.style.transform = `translate3d(${pos.x.toFixed(1)}px, ${pos.y.toFixed(1)}px, 0)`;

	try {
		const doc = parts.frame.contentDocument;
		if (!doc) return;

		await waitForElement(() => findExpandButtons(doc)[0] ?? null, signal);
		await sleep(600, signal);
		cursor.dataset.visible = "";

		while (!signal.aborted) {
			const expanders = findExpandButtons(doc);
			const target = expanders[2] ?? expanders[0];
			if (target) {
				pos = await clickTarget(target, parts, pos, signal);
				await sleep(READ_MS, signal);
				if (target.isConnected) {
					pos = await clickTarget(target, parts, pos, signal);
				}
				await sleep(900, signal);
			}

			const statusBtn = findButtonByText(doc, "Status");
			if (statusBtn) {
				pos = await clickTarget(statusBtn, parts, pos, signal);
				await sleep(450, signal);
				const retryingOption = [
					...doc.querySelectorAll<HTMLElement>(
						'[role="menuitemcheckbox"], [role="option"], label, button',
					),
				].find((el) => (el.textContent ?? "").trim() === "Retrying");
				if (retryingOption) {
					pos = await clickTarget(retryingOption, parts, pos, signal);
					await sleep(READ_MS, signal);
					const resetBtn =
						findButtonByText(doc, "Reset") ?? findButtonByText(doc, "Clear");
					if (resetBtn) {
						pos = await clickTarget(resetBtn, parts, pos, signal);
					} else if (retryingOption.isConnected) {
						pos = await clickTarget(retryingOption, parts, pos, signal);
					}
				}
				const heading = doc.querySelector<HTMLElement>("h1");
				if (heading) heading.click();
				await sleep(1200, signal);
			} else {
				await sleep(READ_MS, signal);
			}
		}
	} catch (error) {
		if (!(error instanceof Stopped)) throw error;
	} finally {
		delete cursor.dataset.visible;
		delete cursor.dataset.pressed;
	}
}
