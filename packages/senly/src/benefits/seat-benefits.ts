import { BenefitType } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";

export type SeatBenefitSeat = {
	seatId: string;
	customerId: string;
	benefits: ReadonlyArray<{ id: string; type: string; active: boolean }>;
};

export type SeatBenefitGrant = {
	id: string;
	seatId: string;
	customerId: string;
	benefitId: string;
};

export type SeatBenefitPlan = {
	grant: { seatId: string; customerId: string; benefitIds: string[] }[];
	revoke: string[];
};

const scopeKey = (seatId: string, customerId: string, benefitId: string) =>
	`${stripPrefix(seatId)}:${stripPrefix(customerId)}:${stripPrefix(benefitId)}`;

export const planSeatBenefits = (input: {
	entitled: boolean;
	seats: ReadonlyArray<SeatBenefitSeat>;
	granted: ReadonlyArray<SeatBenefitGrant>;
}): SeatBenefitPlan => {
	const seats = input.entitled ? input.seats : [];
	const kept = new Set<string>();
	for (const seat of seats) {
		for (const benefit of seat.benefits) {
			if (benefit.type !== BenefitType.CREDITS) {
				kept.add(scopeKey(seat.seatId, seat.customerId, benefit.id));
			}
		}
	}

	const live = new Set<string>();
	const revoke: string[] = [];
	for (const grant of input.granted) {
		const key = scopeKey(grant.seatId, grant.customerId, grant.benefitId);
		if (kept.has(key)) live.add(key);
		else revoke.push(grant.id);
	}

	const grant: SeatBenefitPlan["grant"] = [];
	for (const seat of seats) {
		const benefitIds = [
			...new Set(
				seat.benefits
					.filter(
						(benefit) =>
							benefit.active &&
							benefit.type !== BenefitType.CREDITS &&
							!live.has(scopeKey(seat.seatId, seat.customerId, benefit.id)),
					)
					.map((benefit) => benefit.id),
			),
		];
		if (benefitIds.length > 0) {
			grant.push({
				seatId: seat.seatId,
				customerId: seat.customerId,
				benefitIds,
			});
		}
	}

	return { grant, revoke };
};
