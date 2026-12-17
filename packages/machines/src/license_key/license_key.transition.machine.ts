import { LicenseKeyStatus } from "@senly/shared";

import type { IllegalTransition } from "../lifecycle";
import { defineLifecycle } from "../lifecycle";
import type { LicenseKeyEvent } from "./license_key.machine";
import { licenseKeyMachine } from "./license_key.machine";

const invalidChange = (
	from: LicenseKeyStatus,
	to: LicenseKeyStatus,
): IllegalTransition => ({
	message: `Cannot change license key status from ${from} to ${to}`,
	code: "LICENSE_KEY_INVALID_STATUS_TRANSITION",
	status: 400,
});

export const licenseKeyLifecycle = defineLifecycle<
	LicenseKeyStatus,
	LicenseKeyEvent
>({
	machine: licenseKeyMachine,
	name: "license key",
	subject: "a license key",
	errors: {
		[`DISABLE:${LicenseKeyStatus.DISABLED}`]: invalidChange(
			LicenseKeyStatus.DISABLED,
			LicenseKeyStatus.DISABLED,
		),
		[`DISABLE:${LicenseKeyStatus.REVOKED}`]: invalidChange(
			LicenseKeyStatus.REVOKED,
			LicenseKeyStatus.DISABLED,
		),
		[`ENABLE:${LicenseKeyStatus.GRANTED}`]: invalidChange(
			LicenseKeyStatus.GRANTED,
			LicenseKeyStatus.GRANTED,
		),
		[`ENABLE:${LicenseKeyStatus.REVOKED}`]: invalidChange(
			LicenseKeyStatus.REVOKED,
			LicenseKeyStatus.GRANTED,
		),
		[`REVOKE:${LicenseKeyStatus.REVOKED}`]: invalidChange(
			LicenseKeyStatus.REVOKED,
			LicenseKeyStatus.REVOKED,
		),
	},
});

export const transitionLicenseKey = licenseKeyLifecycle.transition;

export const canTransitionLicenseKey = licenseKeyLifecycle.can;
