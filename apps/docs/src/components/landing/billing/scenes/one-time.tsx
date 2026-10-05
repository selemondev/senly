"use client";

import { useEffect, useState } from "react";

import { usePrefersReducedMotion } from "../../kit/use-playback";
import { useSceneStep, type SceneProps } from "./scene-kit";

const PRINTING = 1;
const PAID = 2;
const DURATIONS = [1300, 1900, 3800] as const;

const STAGES = [
	{ id: "processing", label: "Processing" },
	{ id: "printing", label: "Printing your receipt" },
	{ id: "paid", label: "Paid" },
] as const;

const LICENSE_KEY = "ACME-7F3K-2Q9M-X4TB";
const MASKED_KEY = LICENSE_KEY.replace(/[^-]/g, "•");
const GLYPHS = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789";
const SCRAMBLE_MS = 600;
const GLYPH_MS = 40;

const TEETH = 24;
const TOOTH_DEPTH = "5px";
const TORN_EDGE = `polygon(0 0, 100% 0, 100% calc(100% - ${TOOTH_DEPTH}), ${Array.from(
	{ length: TEETH * 2 },
	(_, index) => {
		const x = 100 - ((index + 1) * 100) / (TEETH * 2);
		const y = index % 2 === 0 ? "100%" : `calc(100% - ${TOOTH_DEPTH})`;
		return `${x}% ${y}`;
	},
).join(", ")})`;

/**
 * `text` that resolves left to right out of random glyphs over `SCRAMBLE_MS` while `run` is
 * true. Separators stay put; stopping early snaps straight to `text`.
 */
function useScramble(text: string, run: boolean): string {
	const [frame, setFrame] = useState(text);

	useEffect(() => {
		if (!run) return;
		let raf = 0;
		let lastSwap = -GLYPH_MS;
		const start = performance.now();
		const tick = (now: number) => {
			const elapsed = now - start;
			if (elapsed >= SCRAMBLE_MS) {
				setFrame(text);
				return;
			}
			if (elapsed - lastSwap >= GLYPH_MS) {
				lastSwap = elapsed;
				const settled = Math.floor((elapsed / SCRAMBLE_MS) * text.length);
				setFrame(
					[...text]
						.map((char, index) =>
							index < settled || char === "-"
								? char
								: GLYPHS[Math.floor(Math.random() * GLYPHS.length)],
						)
						.join(""),
				);
			}
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(raf);
	}, [run, text]);

	return run ? frame : text;
}

function StatusIcon({ paid }: { paid: boolean }) {
	return (
		<span className="billing-scene__screen-icon" aria-hidden="true">
			<svg
				viewBox="0 0 16 16"
				fill="none"
				data-icon="spinner"
				data-on={paid ? undefined : ""}
			>
				<circle
					cx="8"
					cy="8"
					r="6"
					stroke="currentColor"
					strokeOpacity="0.25"
					strokeWidth="1.75"
				/>
				<path
					d="M8 2a6 6 0 0 1 6 6"
					stroke="currentColor"
					strokeWidth="1.75"
					strokeLinecap="round"
				/>
			</svg>
			<svg
				viewBox="0 0 16 16"
				fill="none"
				data-icon="check"
				data-on={paid ? "" : undefined}
			>
				<circle cx="8" cy="8" r="6.5" fill="currentColor" />
				<path
					d="m5.25 8.25 1.75 1.75 3.75-4"
					stroke="var(--senly-color-foreground)"
					strokeWidth="1.5"
					strokeLinecap="round"
					strokeLinejoin="round"
				/>
			</svg>
		</span>
	);
}

/** A one-time purchase: payment clears and a receipt prints with the license key on it. */
export function OneTimeScene({ active, onDone }: SceneProps) {
	const step = useSceneStep(active, DURATIONS, onDone);
	const reduced = usePrefersReducedMotion();
	const stage = STAGES[step] ?? STAGES[PAID];
	const paid = step >= PAID;
	const licenseKey = useScramble(LICENSE_KEY, active && !reduced && paid);

	return (
		<div
			className="billing-scene billing-scene--one-time"
			data-scene="one-time"
			data-stage={stage.id}
		>
			<div className="billing-scene__printer">
				<div className="billing-scene__screen" role="status" aria-live="polite">
					<StatusIcon paid={paid} />
					<span className="billing-scene__screen-label" key={stage.id}>
						{stage.label}
					</span>
				</div>
				<span className="billing-scene__led" aria-hidden="true" />
				<span className="billing-scene__slot" aria-hidden="true" />
			</div>

			<div className="billing-scene__output">
				<article
					className="billing-scene__receipt"
					style={{ clipPath: TORN_EDGE }}
					aria-hidden={step < PRINTING}
				>
					<header className="billing-scene__receipt-head">
						<span className="billing-scene__receipt-brand">Acme</span>
						<span>Receipt</span>
					</header>
					<hr />
					<div className="billing-scene__receipt-row">
						<span>Acme Field Guide</span>
						<span>KES 2,500</span>
					</div>
					<div className="billing-scene__receipt-row" data-muted="">
						<span>One-time purchase</span>
					</div>
					<hr />
					<div className="billing-scene__receipt-row" data-total="">
						<span>Total paid</span>
						<span>KES 2,500</span>
					</div>
					<div className="billing-scene__receipt-row" data-muted="">
						<span>Paid with</span>
						<span>Mobile money</span>
					</div>
					<div className="billing-scene__receipt-row" data-muted="">
						<span>Reference</span>
						<span>ACME-4K9T2M</span>
					</div>
					<hr />
					<div className="billing-scene__receipt-key">
						<span>License key</span>
						<span
							aria-label={paid ? LICENSE_KEY : undefined}
							data-revealed={paid ? "" : undefined}
						>
							{paid ? licenseKey : MASKED_KEY}
						</span>
					</div>
					<p className="billing-scene__receipt-foot">Thank you</p>
				</article>
			</div>
		</div>
	);
}
