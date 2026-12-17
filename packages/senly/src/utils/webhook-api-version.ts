import { ApiError } from "@senly/errors";

import { API_VERSIONS, isValidVersion } from "./version";

export const assertWebhookApiVersion = (version: string) => {
	if (!isValidVersion(version)) {
		throw new ApiError(
			`'${version}' is not an API version Senly ships. Available versions: ${Object.keys(API_VERSIONS).join(", ")}.`,
			"INVALID_API_VERSION",
			400,
			{ param: "api_version", location: "body" },
		);
	}
};
