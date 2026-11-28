const LOOK_ALIKE_END = 4;

export const isLookAlikeAddress = (
	destinationBody: string,
	payerBody: string,
): boolean =>
	destinationBody !== payerBody &&
	destinationBody.slice(0, LOOK_ALIKE_END) ===
		payerBody.slice(0, LOOK_ALIKE_END) &&
	destinationBody.slice(-LOOK_ALIKE_END) === payerBody.slice(-LOOK_ALIKE_END);
