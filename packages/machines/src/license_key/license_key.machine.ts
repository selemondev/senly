import { LicenseKeyStatus } from "@senly/shared";
import { setup } from "xstate";

export const licenseKeyMachine = setup({
	types: {} as { events: LicenseKeyEvent },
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
				DISABLE: LicenseKeyStatus.DISABLED,
				REVOKE: LicenseKeyStatus.REVOKED,
				GRANT_REVOKED: LicenseKeyStatus.REVOKED,
			},
		},
		[LicenseKeyStatus.DISABLED]: {
			on: {
				ENABLE: LicenseKeyStatus.GRANTED,
				REVOKE: LicenseKeyStatus.REVOKED,
			},
		},
		[LicenseKeyStatus.REVOKED]: {
			on: {
				GRANT_REGRANTED: {
					target: LicenseKeyStatus.GRANTED,
					guard: "revokedByGrant",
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
