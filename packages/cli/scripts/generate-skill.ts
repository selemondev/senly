import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { applySkillCommands, renderSkillCommands } from "../src/core/skill";
import { describeAll } from "../src/framework/describe";
import { main } from "../src/main";

const path = fileURLToPath(
	new URL("../skills/senly/SKILL.md", import.meta.url),
);

const next = applySkillCommands(
	await readFile(path, "utf8"),
	renderSkillCommands(await describeAll(main)),
);
await writeFile(path, next);
