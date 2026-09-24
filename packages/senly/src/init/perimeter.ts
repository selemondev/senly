/**
 * Senly has no in-process authentication; its security boundary is the network
 * perimeter. `trustedOrigins` only mitigates browser CSRF, so production warns when
 * none are configured lest the absent CSRF layer be mistaken for access control.
 */
export const PERIMETER_WARNING =
	"No trustedOrigins configured. The billing API has NO in-process authentication — its " +
	"security boundary is the network perimeter. Ensure the API port is not reachable from " +
	"untrusted networks. trustedOrigins only mitigates browser CSRF and is not access control.";

export interface PerimeterAssessment {
	warn: boolean;
	message?: string;
}

export const assessPerimeterExposure = (
	trustedOrigins: readonly string[],
	isProduction: boolean,
): PerimeterAssessment =>
	isProduction && trustedOrigins.length === 0
		? { warn: true, message: PERIMETER_WARNING }
		: { warn: false };
