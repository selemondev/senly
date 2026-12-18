#!/usr/bin/env node
import { firstWelcome } from "./core/welcome";
import { main, runCli } from "./main";

await runCli(main, process.argv.slice(2), { welcome: firstWelcome });
