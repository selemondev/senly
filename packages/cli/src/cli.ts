#!/usr/bin/env node
import { main, runCli } from "./main";

await runCli(main, process.argv.slice(2));
