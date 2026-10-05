"use client";

import { AnimatedNumber } from "@senly/react";

import { KES, LOCALE, useSceneStep } from "./scene-kit";

const SLOTS = 8;
const SEAT_PRICE = 500;
/** Seats at each step; the odd steps are the "Add seat" press before the next slot fills. */
const SEATS = [3, 3, 4, 4, 5] as const;
const DURATIONS = [1400, 320, 1500, 320, 2900] as const;

/** Mid-cycle adds charge for the days left until the Dec 1 renewal (KES 500 over 30 days). */
const ADDED = [
	{ seat: 4, date: "Nov 9", prorated: 367 },
	{ seat: 5, date: "Nov 14", prorated: 283 },
] as const;

/** Per-seat billing: adding a seat fills the next slot, charges the rest of the month and raises the total. */
export function SeatsScene({ active }: { active: boolean }) {
	const step = useSceneStep(active, DURATIONS);
	const seats = SEATS[step]!;
	const pressing = step % 2 === 1;
	const added = ADDED.filter((entry) => entry.seat <= seats);

	return (
		<div className="billing-scene" data-scene="seats">
			<div className="billing-scene__card">
				<div className="billing-scene__row">
					<span className="billing-scene__stack">
						<span className="billing-scene__strong">Northwind Labs</span>
						<span className="billing-scene__muted billing-scene__small">
							Team plan,{" "}
							<AnimatedNumber
								value={SEAT_PRICE}
								format={KES}
								locales={LOCALE}
							/>{" "}
							per seat
						</span>
					</span>
					<span
						className="billing-scene__button"
						data-primary=""
						data-pressed={pressing ? "" : undefined}
					>
						+ Add seat
					</span>
				</div>
				<ul
					className="billing-scene__seats"
					aria-label={`${seats} of ${SLOTS} seats in use`}
				>
					{Array.from({ length: SLOTS }, (_, index) => {
						const filled = index < seats;
						return (
							<li
								key={`${index}-${filled}`}
								className="billing-scene__seat"
								data-filled={filled ? "" : undefined}
								data-new={filled && index >= 3 ? "" : undefined}
							>
								{filled ? `Seat ${index + 1}` : "Open"}
							</li>
						);
					})}
				</ul>
			</div>

			<div className="billing-scene__card">
				<div className="billing-scene__row">
					<span className="billing-scene__strong">Added this cycle</span>
					<span className="billing-scene__muted billing-scene__small">
						Prorated to Dec 1
					</span>
				</div>
				<ul
					className="billing-scene__stack"
					style={{ gap: "0.375rem", minHeight: "2.625rem" }}
				>
					{added.length === 0 ? (
						<li className="billing-scene__muted">No changes yet</li>
					) : (
						added.map((entry) => (
							<li
								key={entry.seat}
								className="billing-scene__row billing-scene__enter"
							>
								<span className="billing-scene__muted">
									Seat {entry.seat} added {entry.date}
								</span>
								<span>
									<AnimatedNumber
										value={entry.prorated}
										format={KES}
										locales={LOCALE}
									/>
								</span>
							</li>
						))
					)}
				</ul>
			</div>

			<div className="billing-scene__card">
				<div className="billing-scene__row">
					<span className="billing-scene__muted">
						<AnimatedNumber value={seats} locales={LOCALE} /> seats ×{" "}
						<AnimatedNumber value={SEAT_PRICE} format={KES} locales={LOCALE} />
					</span>
					<span className="billing-scene__strong">
						<AnimatedNumber
							value={seats * SEAT_PRICE}
							format={KES}
							locales={LOCALE}
						/>
						<span className="billing-scene__muted billing-scene__wide">
							{" "}
							/ month
						</span>
					</span>
				</div>
			</div>
		</div>
	);
}
