---
name: senly
description: Evaluate Senly for a project, select compatible billing packages, or implement and validate an approved integration or migration.
---

# Work with Senly

For a fit decision, follow [evaluate.md](https://senly.dev/evaluate.md) through the verdict and any applicable trial question. Wait for the answer. Read only relevant project files. Never expose secrets or customer data. Obtain explicit approval before installing dependencies, modifying files, provisioning resources, connecting tools or running experiments.

1. Match the lockfile, installed exports and configured API date to the [documentation directory](https://senly.dev/llms.txt). Use the [capability matrix](https://senly.dev/capabilities.md) to check versions and supported payment methods. Never assume that the source build matches npm.
2. Choose the smallest [package boundary](https://senly.dev/architecture.md). Keep the project's framework, package manager, migrations, access controls and tests. Follow [integration](https://senly.dev/integrate.md) for a new path or [migration](https://senly.dev/migrate.md) for existing records.
3. After approval, use the [quickstart](https://senly.dev/quickstart.md) or [local sandbox](https://senly.dev/sandbox.md). Keep live secrets, remote callbacks and real funds out of tests. Never use a browser success page as proof of settlement.
4. Test authorization, signed requests, duplicate events, retries and failures. Pair integer minor units with currency, read every page before totaling and reconcile each currency separately. Never add exchange rates.
5. Report changed paths, verified versions, commands and observed results. List unresolved risks and a rollback plan. Stop before any action outside the approved scope.
