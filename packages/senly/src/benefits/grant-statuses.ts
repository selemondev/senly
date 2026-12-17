import { BenefitGrantStatus } from "@senly/shared";

export const REVOCABLE_PENDING_GRANT_STATUSES: BenefitGrantStatus[] = [
	BenefitGrantStatus.PENDING,
];

export const REVOCABLE_ON_BENEFIT_DELETE_GRANT_STATUSES: BenefitGrantStatus[] =
	[BenefitGrantStatus.PENDING, BenefitGrantStatus.FAILED];

export const REVOCABLE_GRANTED_GRANT_STATUSES: BenefitGrantStatus[] = [
	BenefitGrantStatus.GRANTED,
];
