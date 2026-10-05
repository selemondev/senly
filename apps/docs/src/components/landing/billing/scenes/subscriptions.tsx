"use client";

import { AnimatedNumber } from "@senly/react";

import { cssVars, KES, LOCALE, useSceneStep } from "./scene-kit";

const MONTHS = ["Oct", "Nov", "Dec", "Jan", "Feb"] as const;
const DEC = 2;

type Event = {
	id: string;
	date: string;
	text: string;
	tone: "success" | "warning";
};

const EVENTS: readonly Event[] = [
	{ id: "oct", date: "Oct 1", text: "Renewed and paid", tone: "success" },
	{ id: "nov", date: "Nov 1", text: "Renewed and paid", tone: "success" },
	{
		id: "dec-fail",
		date: "Dec 1",
		text: "Payment failed, retrying",
		tone: "warning",
	},
	{ id: "dec", date: "Dec 3", text: "Retry succeeded", tone: "success" },
	{ id: "jan", date: "Jan 1", text: "Renewed and paid", tone: "success" },
];

/** Months paid at each step; step 2 is December's failed attempt before the retry lands. */
const PAID_MONTHS = [1, 2, 2, 3, 4] as const;
const DURATIONS = [1400, 1400, 1700, 1500, 2600] as const;
const PRICE = 2500;

type MonthState = "paid" | "retry" | "next" | "upcoming";

const STATUS_LABEL: Record<MonthState, string> = {
	paid: "Paid",
	retry: "Retrying",
	next: "Next",
	upcoming: "",
};

function CheckIcon() {
	return (
		<svg viewBox="0 0 8 8" fill="none" aria-hidden="true">
			<path
				d="M1.5 4.2 3.2 5.8 6.5 2.3"
				stroke="currentColor"
				strokeWidth="1.4"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

/** A monthly plan renewing on its own: each renewal is invoiced and paid, and a failed payment is retried. */
export function SubscriptionsScene({ active }: { active: boolean }) {
	const step = useSceneStep(active, DURATIONS);
	const paidMonths = PAID_MONTHS[step]!;
	const retrying = step === DEC;

	const states = MONTHS.map((_, index): MonthState => {
		if (index < paidMonths) return "paid";
		if (index === paidMonths) return retrying ? "retry" : "next";
		return "upcoming";
	});
	const reached = retrying ? paidMonths : paidMonths - 1;
	const events = EVENTS.slice(0, step + 1)
		.reverse()
		.slice(0, 3);

	return (
		<div className="billing-scene" data-scene="subscriptions">
			<div className="billing-scene__card">
				<div className="billing-scene__row">
					<span className="billing-scene__stack">
						<span className="billing-scene__strong">Acme Pro</span>
						<span className="billing-scene__muted">
							<AnimatedNumber value={PRICE} format={KES} locales={LOCALE} /> per
							month
						</span>
					</span>
					<span
						className="billing-scene__stack"
						style={{ alignItems: "flex-end" }}
					>
						<span className="billing-scene__muted billing-scene__small">
							Billed to date
						</span>
						<span className="billing-scene__big">
							<AnimatedNumber
								value={paidMonths * PRICE}
								format={KES}
								locales={LOCALE}
							/>
						</span>
					</span>
				</div>
			</div>

			<div className="billing-scene__card">
				<div className="billing-scene__row">
					<span className="billing-scene__strong">Renewals</span>
					<span className="billing-scene__muted billing-scene__small">
						{retrying
							? "Retrying Dec 1"
							: `Next on ${MONTHS[Math.min(paidMonths, MONTHS.length - 1)]} 1`}
					</span>
				</div>
				<div
					className="billing-scene__timeline"
					style={cssVars({ "--fill": reached / (MONTHS.length - 1) })}
				>
					<span className="billing-scene__track" aria-hidden="true" />
					<span className="billing-scene__track-fill" aria-hidden="true" />
					<ol className="billing-scene__months">
						{MONTHS.map((month, index) => {
							const state = states[index]!;
							return (
								<li
									key={month}
									className="billing-scene__month"
									data-state={state}
								>
									<span className="billing-scene__dot">
										{state === "paid" ? <CheckIcon /> : null}
										{state === "retry" ? (
											<span
												style={{ fontSize: 9, fontWeight: 700, lineHeight: 1 }}
											>
												!
											</span>
										) : null}
									</span>
									<span className="billing-scene__small">{month}</span>
									<span className="billing-scene__month-status">
										{STATUS_LABEL[state]}
									</span>
								</li>
							);
						})}
					</ol>
				</div>
			</div>

			<div className="billing-scene__card">
				<span className="billing-scene__strong">Activity</span>
				<ul className="billing-scene__stack" style={{ gap: "0.25rem" }}>
					{events.map((event) => (
						<li
							key={event.id}
							className="billing-scene__event billing-scene__enter"
						>
							<span className="billing-scene__tick" data-tone={event.tone} />
							<span className="billing-scene__muted billing-scene__small">
								{event.date}
							</span>
							<span className="billing-scene__muted">{event.text}</span>
							<span className="billing-scene__strong billing-scene__small">
								{event.tone === "warning" ? "Open" : "KES 2,500"}
							</span>
						</li>
					))}
				</ul>
			</div>
		</div>
	);
}
