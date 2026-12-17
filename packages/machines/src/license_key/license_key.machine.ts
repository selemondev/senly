import { LicenseKeyStatus } from "@senly/shared";
import { setup } from "xstate";

const REVOKED = "the key is revoked through the API";

interface LicenseKeyMachineTypes {
	events?: LicenseKeyEvent;
}

const licenseKeyMachineTypes: LicenseKeyMachineTypes = {};

export const licenseKeyMachine = setup({
	types: licenseKeyMachineTypes,
	guards: {
		revokedByGrant: ({ event }) =>
			event.type === "GRANT_REGRANTED" && event.revokedByGrant,
	},
}).createMachine({
	id: "license_key",
	initial: LicenseKeyStatus.GRANTED,
	states: {
		[LicenseKeyStatus.GRANTED]: {
			on: {
				DISABLE: {
					target: LicenseKeyStatus.DISABLED,
					description: "the key is disabled through the API",
				},
				REVOKE: {
					target: LicenseKeyStatus.REVOKED,
					description: REVOKED,
				},
				GRANT_REVOKED: {
					target: LicenseKeyStatus.REVOKED,
					description: "its benefit grant is revoked",
				},
			},
		},
		[LicenseKeyStatus.DISABLED]: {
			on: {
				ENABLE: {
					target: LicenseKeyStatus.GRANTED,
					description: "the disabled key is enabled through the API",
				},
				REVOKE: {
					target: LicenseKeyStatus.REVOKED,
					description: REVOKED,
				},
			},
		},
		[LicenseKeyStatus.REVOKED]: {
			on: {
				GRANT_REGRANTED: {
					target: LicenseKeyStatus.GRANTED,
					guard: "revokedByGrant",
					description:
						"its revoked benefit grant is given again and the key was revoked with that grant",
				},
			},
		},
	},
});

export type LicenseKeyEvent =
	| { type: "DISABLE" }
	| { type: "ENABLE" }
	| { type: "REVOKE" }
	| { type: "GRANT_REVOKED" }
	| { type: "GRANT_REGRANTED"; revokedByGrant: boolean };
