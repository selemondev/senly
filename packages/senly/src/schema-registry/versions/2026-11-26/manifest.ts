import { defineTableVersionManifest } from "../../versioning.js";

export default defineTableVersionManifest({
	version: "2026-11-26",
	changed: ["events"],
	added: ["event_object_sequences", "vat_bad_debt_reliefs"],
});
