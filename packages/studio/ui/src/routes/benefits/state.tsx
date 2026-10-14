import type { ReactElement } from "react";

import type {
	BenefitFulfillmentStatus,
	BenefitGrantStatus,
	BenefitState,
	BenefitType,
} from "../../../../src/lanes/domain/contract";
import { StatusBadge } from "../../components/status-badge";
import type { StatusTone } from "../../lib/domain-format";

export const BENEFIT_STATE_LABELS: Record<BenefitState, string> = {
	active: "Active",
	inactive: "Inactive",
	deleted: "Deleted",
};

export const BENEFIT_STATE_TONES: Record<BenefitState, StatusTone> = {
	active: "positive",
	inactive: "neutral",
	deleted: "neutral",
};

/** The benefit list's unfiltered view: every benefit that is not deleted. */
export const ALL_LIVE_LABEL = "All live";

export const BENEFIT_GRANT_STATUS_LABELS: Record<BenefitGrantStatus, string> = {
	GRANTED: "Granted",
	PENDING: "Pending",
	FAILED: "Failed",
	REVOKED: "Revoked",
};

export const BENEFIT_GRANT_STATUS_TONES: Record<
	BenefitGrantStatus,
	StatusTone
> = {
	GRANTED: "positive",
	PENDING: "info",
	FAILED: "negative",
	REVOKED: "neutral",
};

export const BENEFIT_DELIVERY_LABELS: Record<BenefitFulfillmentStatus, string> =
	{
		DELIVERED: "Delivered",
		PENDING: "Pending",
		FAILED: "Failed",
	};

export const BENEFIT_DELIVERY_TONES: Record<
	BenefitFulfillmentStatus,
	StatusTone
> = {
	DELIVERED: "positive",
	PENDING: "info",
	FAILED: "negative",
};

export const BENEFIT_TYPE_LABELS: Record<BenefitType, string> = {
	CUSTOM: "Custom",
	CREDITS: "Credits",
	LICENSE_KEYS: "License keys",
	FEATURE_FLAG: "Feature flag",
	FILE_DOWNLOADS: "File downloads",
	DISCORD: "Discord role",
	GITHUB_REPOSITORY: "GitHub repository",
	SLACK_CONNECT: "Slack Connect",
};

export const benefitTypeLabel = (type: BenefitType): string =>
	BENEFIT_TYPE_LABELS[type];

export const BenefitStateBadge = ({
	state,
}: {
	state: BenefitState;
}): ReactElement => (
	<StatusBadge tone={BENEFIT_STATE_TONES[state]}>
		{BENEFIT_STATE_LABELS[state]}
	</StatusBadge>
);

export const BenefitGrantStatusBadge = ({
	status,
}: {
	status: BenefitGrantStatus;
}): ReactElement => (
	<StatusBadge tone={BENEFIT_GRANT_STATUS_TONES[status]}>
		{BENEFIT_GRANT_STATUS_LABELS[status]}
	</StatusBadge>
);

export const BenefitDeliveryBadge = ({
	status,
}: {
	status: BenefitFulfillmentStatus;
}): ReactElement => (
	<StatusBadge tone={BENEFIT_DELIVERY_TONES[status]}>
		{BENEFIT_DELIVERY_LABELS[status]}
	</StatusBadge>
);

export const BenefitTypeBadge = ({
	type,
}: {
	type: BenefitType;
}): ReactElement => (
	<StatusBadge tone="neutral">{BENEFIT_TYPE_LABELS[type]}</StatusBadge>
);
