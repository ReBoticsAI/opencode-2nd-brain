# Contributing

Thanks for helping improve Second Brain for OpenCode.

## Development setup

See [docs/development.md](docs/development.md) for requirements, local commands, the integration test database, and release steps.

In short:

```bash
npm install
npm run typecheck
npm run test:unit
# full integration suite (needs Docker):
npm run test:db:up
# set BRAIN_TEST_DATABASE_URL=postgres://brain:brain@127.0.0.1:5547/brain_test
npm test
npm run test:db:down
```

## Guidelines

- Keep changes TypeScript strict/ESM compatible (`node --check gui/init.ts` for GUI changes; `npm run typecheck`).
- Do not commit personal configs, credentials, database dumps, or machine-specific paths. Tests must use temp dirs and `BRAIN_TEST_DATABASE_URL`.
- Add focused tests for new setup/backup/config/provider behavior; database-touching behavior belongs in `test/core.test.ts`.
- Keep the Desktop GUI optional: server plugin, CLI, skills, and agents must remain fully functional without `gui/`.
- Document new CLI flags, config keys, RPC methods, and environment variables in `README.md` and `docs/`.
- Respect the privacy-off Council default and secret-redaction behavior; new model calls must go through the existing telemetry/redaction helpers.
- Use clear commit messages and keep pull requests scoped.

## Reporting issues

Include your OS, Node version, Docker version, `brain doctor` output (redact connection strings/secrets), and steps to reproduce. For security issues, follow [SECURITY.md](SECURITY.md).
