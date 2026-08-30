/**
 * The version registry: Senly's own dated table-version layers and the
 * resolution logic that turns a version pin into a concrete table set. This is
 * a Senly-product concern (release management for the built-in schema), not a
 * facility plugin authors use.
 */
export * from "./versioning.js";
export * from "./versions/index.js";
