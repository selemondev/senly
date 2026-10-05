"use client";

import { AnimatedNumber } from "@senly/react";

import { cssVars, KES, KES_CENTS, LOCALE, useSceneStep } from "./scene-kit";

const DAILY = [
	{ date: "Oct 1", calls: 4100 },
	{ date: "Oct 2", calls: 5200 },
	{ date: "Oct 3", calls: 3100 },
	{ date: "Oct 4", calls: 6900 },
	{ date: "Oct 5", calls: 7400 },
	{ date: "Oct 6", calls: 9510 },
	{ date: "Oct 7", calls: 12000 },
] as const;
const TOTAL = DAILY.reduce((sum, day) => sum + day.calls, 0);
const PEAK = Math.max(...DAILY.map((day) => day.calls));
const PRICE_PER_CALL = 0.05;
const PATHS = [
	"/v1/search",
	"/v1/embed",
	"/v1/chat",
	"/v1/search",
	"/v1/rank",
] as const;

const TICKS = 16;
const DURATIONS = [...Array.from({ length: TICKS }, () => 280), 3200];

function callsAt(tick: number) {
	const progress = Math.min(tick / TICKS, 1);
	return Math.round(TOTAL * (1 - (1 - progress) ** 2));
}

/** Metered API calls: usage events stream in, the counter and the invoice line grow with them. */
export function UsageScene({ active }: { active: boolean }) {
	const tick = useSceneStep(active, DURATIONS);
	const calls = callsAt(tick);

	let remaining = calls;
	const bars = DAILY.map((day) => {
		const value = Math.min(day.calls, remaining);
		remaining -= value;
		return { ...day, value };
	});
	const today = bars.reduce(
		(last, bar, index) => (bar.value > 0 ? index : last),
		-1,
	);

	const events = Array.from({ length: 4 }, (_, offset) => tick - offset)
		.filter((value) => value >= 1)
		.map((value) => ({
			id: value,
			path: PATHS[value % PATHS.length]!,
			quantity: callsAt(value) - callsAt(value - 1),
		}));

	return (
		<div className="billing-scene" data-scene="usage">
			<div className="billing-scene__card">
				<div className="billing-scene__row">
					<span className="billing-scene__muted">API calls this period</span>
					<span className="billing-scene__pill" data-tone="success">
						<span className="billing-scene__live" />
						Live
					</span>
				</div>
				<span className="billing-scene__big">
					<AnimatedNumber value={calls} locales={LOCALE} />
				</span>
				<ul className="billing-scene__stream" aria-hidden="true">
					{events.map((event) => (
						<li
							key={event.id}
							className="billing-scene__stream-row billing-scene__enter"
						>
							<span className="billing-scene__group">
								<span className="billing-scene__mono">api.call</span>
								<span className="billing-scene__mono billing-scene__muted">
									{event.path}
								</span>
							</span>
							<span className="billing-scene__mono">
								+{event.quantity.toLocaleString(LOCALE)}
							</span>
						</li>
					))}
				</ul>
			</div>

			<div className="billing-scene__card">
				<div className="billing-scene__row">
					<span className="billing-scene__strong">Calls per day</span>
					<span className="billing-scene__muted billing-scene__small">
						Oct 1 to 7
					</span>
				</div>
				<div className="billing-scene__bars" aria-hidden="true">
					{bars.map((bar, index) => (
						<span
							key={bar.date}
							className="billing-scene__bar"
							data-today={index === today && tick < TICKS ? "" : undefined}
							style={cssVars({ "--h": bar.value / PEAK })}
						/>
					))}
				</div>
				<div className="billing-scene__bar-labels" aria-hidden="true">
					{DAILY.map((day) => (
						<span key={day.date}>{day.date.slice(4)}</span>
					))}
				</div>
			</div>

			<div className="billing-scene__card">
				<div className="billing-scene__row">
					<span className="billing-scene__muted">
						<AnimatedNumber value={calls} locales={LOCALE} />
						<span className="billing-scene__wide"> calls</span> ×{" "}
						<AnimatedNumber
							value={PRICE_PER_CALL}
							format={KES_CENTS}
							locales={LOCALE}
						/>
					</span>
					<span className="billing-scene__strong">
						<AnimatedNumber
							value={calls * PRICE_PER_CALL}
							format={KES}
							locales={LOCALE}
						/>
					</span>
				</div>
			</div>
		</div>
	);
}
