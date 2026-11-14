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
		REVOCATION_REQUIRED: "Removal needed",
	};

export const BENEFIT_DELIVERY_TONES: Record<
	BenefitFulfillmentStatus,
	StatusTone
> = {
	DELIVERED: "positive",
	PENDING: "info",
	FAILED: "negative",
	REVOCATION_REQUIRED: "warning",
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
	LIMIT: "Limit",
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

const LICENSE_KEY_STATUS: Record<string, { label: string; tone: StatusTone }> =
	{
		GRANTED: { label: "Granted", tone: "positive" },
		REVOKED: { label: "Revoked", tone: "neutral" },
		DISABLED: { label: "Disabled", tone: "neutral" },
	};

export const LicenseKeyStatusBadge = ({
	status,
}: {
	status: string;
}): ReactElement => {
	const known = LICENSE_KEY_STATUS[status];
	return (
		<StatusBadge tone={known?.tone ?? "neutral"}>
			{known?.label ?? status}
		</StatusBadge>
	);
};
