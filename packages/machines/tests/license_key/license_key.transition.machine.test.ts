import { ApiError } from "@senly/errors";
import { LicenseKeyStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	canTransitionLicenseKey,
	licenseKeyLifecycle,
	transitionLicenseKey,
} from "../../src/license_key/license_key.transition.machine.js";

describe("licenseKeyLifecycle", () => {
	it("disables, enables and revokes keys", () => {
		expect(
			transitionLicenseKey(LicenseKeyStatus.GRANTED, { type: "DISABLE" }),
		).toBe(LicenseKeyStatus.DISABLED);
		expect(
			transitionLicenseKey(LicenseKeyStatus.DISABLED, { type: "ENABLE" }),
		).toBe(LicenseKeyStatus.GRANTED);
		expect(licenseKeyLifecycle.sources({ type: "REVOKE" })).toEqual([
			LicenseKeyStatus.GRANTED,
			LicenseKeyStatus.DISABLED,
		]);
	});

	it("revokes a granted key with its grant and restores it only when the grant revoked it", () => {
		expect(licenseKeyLifecycle.sources({ type: "GRANT_REVOKED" })).toEqual([
			LicenseKeyStatus.GRANTED,
		]);
		expect(
			licenseKeyLifecycle.sources({
				type: "GRANT_REGRANTED",
				revokedByGrant: true,
			}),
		).toEqual([LicenseKeyStatus.REVOKED]);
		expect(
			canTransitionLicenseKey(LicenseKeyStatus.REVOKED, {
				type: "GRANT_REGRANTED",
				revokedByGrant: false,
			}),
		).toBe(false);
	});

	it("refuses an illegal change with LICENSE_KEY_INVALID_STATUS_TRANSITION 400", () => {
		try {
			transitionLicenseKey(LicenseKeyStatus.REVOKED, { type: "DISABLE" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			expect(error).toMatchObject({
				message: "Cannot change license key status from REVOKED to DISABLED",
				errorCode: "LICENSE_KEY_INVALID_STATUS_TRANSITION",
				statusCode: 400,
			});
		}
	});
});
