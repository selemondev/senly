/**
 * Refactor notes:
 * - Collapsed the timestamp helper to a single expression.
 * - Kept behavior unchanged.
 */
export const getCurrentUnixTimestamp = () => Math.floor(Date.now() / 1000);
