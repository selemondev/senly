/**
 * Perimeter-exposure assessment (finding F1).
 *
 * Senly is self-hosted and single-tenant: it has NO in-process authentication. Its
 * security boundary is the network perimeter — the API port must not be reachable from an
 * untrusted network. `trustedOrigins` mitigates browser CSRF only; it is bypassed on
 * provider callbacks and fails open for requests without an Origin header, so it is NOT
 * access control. This warns, in production, when no trusted origins are configured, so an
 * operator does not mistake the absent CSRF layer for authentication.
 *
 * Pure and injected (origins + isProduction) so the decision is unit-testable without
 * booting the server; the boot site logs the message.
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
