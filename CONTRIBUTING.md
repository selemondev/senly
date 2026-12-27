# Contributing to Senly

Thank you for your interest in contributing to Senly.

Senly is an open-source, programmable billing framework maintained
as an ecosystem of interoperable packages. Contributions to its
implementation, developer experience, documentation, reliability,
and security are welcome.

Before contributing, please read our [Code of Conduct](CODE_OF_CONDUCT.md)
and familiarize yourself with the relevant package and its documentation.

## Ways to Contribute

Contributions are not limited to writing code.

- Fix bugs and improve implementation correctness.
- Improve performance and resource efficiency.
- Identify security and reliability concerns.
- Expand test coverage and introduce regression tests.
- Improve accessibility and interface behavior.
- Improve documentation, examples, and technical explanations.
- Investigate unexpected behavior and reproduce reported issues.
- Improve developer tooling and framework integrations.
- Participate in technical discussions and code reviews.

Every contribution should have a clear purpose and preserve the
architectural integrity of the project.

## Reporting Issues

Search [existing issues](https://github.com/selemondev/senly/issues)
before submitting a new report.

### Bug Reports

Include enough information for maintainers and contributors
to reproduce and understand the reported behavior.

A useful bug report includes:

- Affected package and version.
- Relevant runtime, framework, and database versions.
- A minimal reproduction or reproducible test case.
- Expected behavior.
- Actual behavior.
- Relevant error codes, logs, and supporting information.

Use synthetic data when reporting billing or payment-related issues.

Remove credentials, customer information, payment details,
and other sensitive information from reproduction examples.

### Feature Proposals

For substantial changes, open a discussion or issue before
beginning implementation.

Describe:

- The problem being addressed.
- The motivation and intended use case.
- The proposed behavior.
- Existing alternatives and their limitations.
- Potential effects on the surrounding ecosystem.

New functionality should fit the responsibilities of the
affected package and the overall architecture of Senly.

An accepted proposal does not necessarily imply that its
initial implementation approach will be accepted.

### Security Vulnerabilities

Do not report security vulnerabilities through public issues,
discussions, or pull requests.

Follow the [Security Policy](SECURITY.md) to report
vulnerabilities privately.

## Development Environment

### Requirements

| Tool    | Version                    |
| ------- | -------------------------- |
| Node.js | 24 or later                |
| Bun     | 1.5.0                      |
| Git     | A supported recent version |

Individual packages may require additional infrastructure,
including PostgreSQL, MySQL, Redis, or Docker.

Refer to the relevant package documentation for its
development and testing requirements.

### Set Up the Project

Fork the [Senly repository](https://github.com/selemondev/senly/fork)
and clone your fork.

```sh
git clone https://github.com/YOUR_USERNAME/senly.git
cd senly
```

Add the upstream repository.

```sh
git remote add upstream https://github.com/selemondev/senly.git
```

Create a branch from the current development branch.

```sh
git fetch upstream
git switch -c your-branch-name upstream/dev
```

Install workspace dependencies from the repository root.

```sh
bun install --frozen-lockfile
```

<details>
<summary>Using npm, pnpm, or Yarn to invoke Bun</summary>

```sh
# npm
npx bun@1.5.0 install --frozen-lockfile

# pnpm
pnpm dlx bun@1.5.0 install --frozen-lockfile

# Yarn
yarn dlx bun@1.5.0 install --frozen-lockfile
```

</details>

Bun is the workspace package manager. Preserve the repository's
lockfile and dependency resolution conventions when making changes.

## Repository Structure

Senly is organized as a monorepo containing independently
maintained packages, applications, and development tooling.

```text
senly/
├── apps/
│   ├── docs/
│   └── ui-playground/
├── packages/
│   ├── billing-core/
│   ├── cli/
│   ├── email/
│   ├── errors/
│   ├── ingestion/
│   ├── logger/
│   ├── machines/
│   ├── mcp/
│   ├── nuxt/
│   ├── react/
│   ├── redis/
│   ├── sandbox/
│   ├── schema/
│   ├── senly/
│   ├── shared/
│   ├── std-env/
│   ├── studio/
│   ├── svelte/
│   ├── telemetry/
│   ├── ui/
│   ├── vue/
│   └── webhooks/
└── tools/
```

Each package has its own responsibilities, public contracts,
implementation details, and testing requirements.

Read the package README and relevant documentation before
modifying its implementation.

## Development Commands

Run these commands from the repository root.

| Command                  | Description                                 |
| ------------------------ | ------------------------------------------- |
| **`bun run build`**      | Build packages and documentation.           |
| **`bun run dev`**        | Start workspace development tasks.          |
| **`bun run docs`**       | Start the documentation development server. |
| **`bun run check`**      | Run workspace type checks.                  |
| **`bun run check:fast`** | Run incremental TypeScript checks.          |
| **`bun run lint`**       | Run linting and package metadata checks.    |
| **`bun run fmt`**        | Format the source code.                     |
| **`bun run fmt:check`**  | Check source formatting.                    |
| **`bun run test`**       | Run the workspace test suite.               |
| **`bun run test:e2e`**   | Run end-to-end tests.                       |

For package-specific development, consult the corresponding
`package.json` and package documentation.

## Engineering Principles

### Correctness First

Senly operates within financial and application trust boundaries.

Correctness takes precedence over implementation convenience,
premature optimization, and unnecessary abstraction.

Changes should account for expected behavior, invalid inputs,
boundary conditions, and failure scenarios.

### Explicit Contracts

Public APIs, resource definitions, state transitions,
configuration options, and error semantics form contracts
between packages and their consumers.

Avoid introducing undocumented behavior or silently changing
the meaning of existing contracts.

### Package Boundaries

Respect the responsibilities of independently developed packages.

Shared functionality should reside in the appropriate foundational
package rather than being duplicated across integrations.

Avoid introducing unnecessary dependencies, circular dependencies,
or coupling between unrelated subsystems.

### Composability

Prefer focused, reusable implementations that can participate
in different application architectures.

Senly provides infrastructure for building billing systems.
Implementations should avoid unnecessarily prescribing the
business model or application architecture built on top of it.

### Infrastructure Ownership

Preserve the developer's ability to control application data,
configuration, credentials, deployment infrastructure, and
supported extension mechanisms.

### Maintainability

Code should communicate its purpose and remain understandable
to contributors who were not involved in its original implementation.

Document non-obvious decisions, invariants, assumptions,
and trade-offs where they are relevant.

## Code Contributions

Follow the conventions established by the package you are modifying.

- Keep changes focused on the problem being addressed.
- Use descriptive names and explicit types where appropriate.
- Prefer existing abstractions over duplicate implementations.
- Preserve established error handling and logging conventions.
- Avoid unnecessary dependencies and unrelated refactoring.
- Do not suppress type or lint errors merely to pass validation.
- Remove obsolete code when replacing an implementation.
- Document changes that affect public behavior.
- Preserve compatibility with supported runtimes and integrations.

Comments should explain decisions, invariants, or constraints
that are not apparent from the implementation itself.

## Financial Correctness

Changes affecting money, payments, billing, subscriptions,
invoices, credits, or usage accounting require particular care.

Contributors should preserve the relevant financial invariants,
including:

- Integer-based monetary representation.
- Currency isolation and explicit monetary units.
- Valid financial resource state transitions.
- Accurate pricing, proration, and rounding behavior.
- Idempotent handling of retried operations.
- Consistent accounting across related billing resources.
- Correct behavior during partial failures and concurrent operations.

Do not assume that successful execution implies
financial correctness.

Changes should account for retries, duplicated events,
out-of-order events, interrupted execution, and other
relevant failure conditions.

Use the existing monetary utilities, resource contracts,
and state machines where applicable.

## Database and Schema Changes

Senly supports PostgreSQL and MySQL through its schema
and database infrastructure.

When modifying persistent data models:

- Use the established schema definition mechanisms.
- Preserve existing data and financial invariants.
- Consider the semantics and restrictions of both supported dialects.
- Review generated SQL and migration plans.
- Account for existing records and deployed schemas.
- Avoid destructive or incompatible changes without explicit justification.
- Add tests for affected constraints and migration behavior.

Schema changes should be reflected in their corresponding
TypeScript contracts and documentation.

Changes that affect existing deployments must explain
their migration and compatibility implications.

## Payment Integrations

Payment integrations communicate with external financial networks
that operate independently of the application.

Changes should account for:

- Asynchronous payment confirmation.
- Duplicate and missing callbacks.
- Delayed and out-of-order notifications.
- Provider errors and temporary unavailability.
- Transaction identity and reconciliation.
- Currency and asset representation.
- Applicable settlement and finality requirements.
- Credential handling and provider trust boundaries.

Use Senly Sandbox and controlled test environments
wherever possible.

Never initiate real financial transactions as part of
automated development tests.

## Security and Privacy

Security-sensitive changes require careful consideration
of application, infrastructure, and financial trust boundaries.

Contributors must not:

- Commit credentials, private keys, tokens, or secrets.
- Include real customer or payment information in fixtures.
- Introduce unauthorized data collection.
- Bypass authorization or verification mechanisms.
- Disable security controls to simplify implementation.
- Expose privileged operations to untrusted clients.
- Introduce unsafe defaults without explicit justification.

Review the implications of changes involving authentication,
authorization, cryptography, webhooks, network destinations,
payment operations, and sensitive data.

Follow the [Security Policy](SECURITY.md) when reporting
security vulnerabilities.

## Testing

Tests are part of the implementation, not an optional
follow-up to it.

Every behavioral change should include appropriate test
coverage. Bug fixes should include a regression test
where reasonably possible.

### Testing Expectations

Depending on the affected package, consider:

| Test category        | Purpose                                                    |
| -------------------- | ---------------------------------------------------------- |
| Unit tests           | Validate isolated logic and domain rules.                  |
| Integration tests    | Validate interactions between packages and infrastructure. |
| Property-based tests | Exercise invariants across generated inputs.               |
| Regression tests     | Prevent previously identified failures from recurring.     |
| End-to-end tests     | Validate complete application and billing workflows.       |
| Failure-path tests   | Exercise retries, interruptions, and error conditions.     |
| Concurrency tests    | Validate behavior under competing operations.              |
| Compatibility tests  | Validate supported frameworks, runtimes, and databases.    |
| Packaging tests      | Verify behavior of distributed package artifacts.          |

Not every change requires every category of testing.
Choose tests according to the behavior and risk involved.

### Test Quality

Tests should:

- Validate observable behavior rather than incidental
  implementation details.
- Be reproducible and appropriately isolated.
- Include relevant boundary and failure conditions.
- Avoid unnecessary reliance on external services.
- Use controlled clocks and deterministic inputs where appropriate.
- Avoid hiding unexpected failures through excessive mocking.
- Remain understandable and maintainable.

Run the relevant tests, type checks, and lint checks before
submitting a pull request.

```sh
bun run check
bun run lint
bun run fmt:check
bun run test
```

If a check cannot be completed, explain the limitation
in the pull request.

## UI Contributions

Senly's interface ecosystem maintains a shared visual
and interaction standard across React, Vue, and Svelte.

Changes to interface primitives and billing components
should preserve consistency across supported frameworks.

Consider:

- Semantic elements and accessible names.
- Keyboard navigation and focus management.
- Hover, focus, selected, disabled, loading, and invalid states.
- Light and dark appearance.
- Responsive layout and information hierarchy.
- Shared design tokens and typography.
- Overlay and portal behavior.
- Reduced-motion preferences.
- Rendering performance and unnecessary reactivity.
- Consistency with corresponding framework implementations.

Use the existing Senly UI primitives and design tokens
rather than introducing competing visual conventions.

Review components in the UI playground where applicable.

## Documentation

Documentation is part of Senly's public contract.

Changes to public APIs, configuration, behavior, or integration
requirements should include corresponding documentation updates.

Documentation should communicate:

- What the functionality does.
- Why it exists.
- How it should be used.
- Its configuration and operational requirements.
- Its guarantees, limitations, and failure behavior.
- Relevant security and compatibility considerations.

Examples should use actual public APIs and supported
configuration patterns.

Avoid documenting hypothetical functionality as implemented behavior.

Preview documentation changes locally:

```sh
bun run docs
```

Verify code examples, internal links, formatting,
and referenced package entry points.

Relevant documentation is located in:

[`apps/docs/content/docs`](apps/docs/content/docs)

## Architectural Decisions

Significant architectural changes should explain their
motivation and consequences.

A useful architectural explanation addresses:

- The problem being solved.
- Existing constraints and invariants.
- Alternatives considered.
- The chosen implementation and its rationale.
- Trade-offs and limitations.
- Compatibility implications.
- Relevant testing and verification.

Preserving the reasoning behind an implementation is
as important as preserving the implementation itself.

Future contributors should be able to understand why
a decision was made without depending exclusively on
the knowledge of its original author.

## AI-Assisted Contributions

Contributors may use AI-assisted development tools.

The contributor remains responsible for the correctness,
security, maintainability, and licensing of submitted work,
regardless of how it was produced.

AI-assisted contributions are subject to the same
engineering and review standards as other contributions.

Contributors should:

- Understand the implementation they submit.
- Verify APIs and behavior against the actual source.
- Review generated code for unnecessary complexity.
- Validate relevant assumptions and edge cases.
- Execute appropriate tests and checks.
- Verify generated documentation against the implementation.
- Avoid submitting fabricated test results or review findings.
- Avoid introducing credentials or sensitive information
  into external AI services.

The use of AI does not replace technical understanding,
independent verification, or contributor accountability.

## Backward Compatibility

Senly's public packages are consumed by independently
developed applications and frameworks.

Changes to public contracts should consider their impact
on existing integrations.

This includes:

- Public exports and package entry points.
- TypeScript types and resource contracts.
- API request and response structures.
- Configuration options and defaults.
- Error codes and lifecycle semantics.
- Database schemas and migrations.
- Webhook events and signature formats.
- Component properties and interaction behavior.

Potential breaking changes should be identified explicitly,
with their motivation, affected consumers, and migration
implications documented.

Preserve versioned API behavior where applicable.

## Commit Conventions

Senly follows the
[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/)
specification.

```text
<type>(<scope>): <description>
```

Examples:

```text
fix(checkout): preserve the selected currency
fix(ingestion): handle conflicting checkpoint updates
feat(schema): support additional constraint definitions
perf(metering): reduce redundant database queries
docs(webhooks): clarify signature verification requirements
test(subscriptions): cover renewal failure scenarios
refactor(ui): consolidate shared interaction behavior
chore(deps): update workspace dependencies
```

Commit messages should describe the purpose of the change
rather than merely listing modified files.

## Pull Requests

Open pull requests against the `dev` branch.

Before submitting:

1. Synchronize your branch with the upstream development branch.
2. Keep the pull request focused on a coherent change.
3. Review the complete diff.
4. Run the relevant tests and validation commands.
5. Update affected documentation.
6. Identify compatibility and migration implications.
7. Remove temporary debugging code and unrelated changes.

Use a Conventional Commits title that accurately
describes the contribution.

### Pull Request Description

Include the following information where applicable:

```markdown
## Summary

Describe what changed and why.

## Implementation

Explain the relevant technical decisions and affected packages.

## Testing

Describe the tests and validation performed.

## Compatibility

Identify breaking changes, migration requirements,
or changes to existing behavior.

## Related Issues

Link relevant issues or discussions.
```

For interface changes, include screenshots or recordings
when they help reviewers understand the resulting behavior.

For performance changes, include reproducible measurements
and describe the conditions under which they were obtained.

For correctness changes, explain the invariant or failure
condition being addressed.

## Code Review

Pull requests are reviewed according to their technical
correctness, architectural consistency, security, reliability,
maintainability, and relevance to the project.

Reviewers may request:

- Additional tests or reproduction cases.
- Implementation simplification.
- Documentation improvements.
- Compatibility analysis.
- Security or correctness verification.
- Changes to package boundaries or abstractions.

Passing automated checks does not guarantee acceptance.

Maintain a constructive approach to technical discussion.
Review feedback should address the implementation and its
consequences rather than the individual contributor.

Maintainers may decline contributions that introduce unnecessary
complexity, compromise established guarantees, or fall outside
the responsibilities of the project.

## Licensing

Senly is distributed under the [MIT License](LICENSE).

By submitting a contribution, you agree that your contribution
may be distributed under the project's license.

Only submit code, documentation, and other materials that
you have the right to contribute.

Respect third-party licenses, attribution requirements,
and intellectual property rights.

## Community

- [Documentation](https://senly.dev/docs)
- [GitHub Discussions](https://github.com/selemondev/senly/discussions)
- [GitHub Issues](https://github.com/selemondev/senly/issues)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security Policy](SECURITY.md)

---

Senly is built on the belief that infrastructure should remain
open, programmable, understandable, and extensible.

Contributions should strengthen not only the software itself,
but also the knowledge required to understand, maintain,
and build upon it.
