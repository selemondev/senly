import { defineTableVersionManifest } from "../../versioning.js";
import { currencyTables } from "./tables";

export default defineTableVersionManifest({
	version: "2026-12-27",
	changed: Object.values(currencyTables).map((table) => table.name),
	added: ["currencies"],
});
