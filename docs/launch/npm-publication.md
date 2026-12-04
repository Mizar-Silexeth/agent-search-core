# npm publication checklist

Package: `agent-search-core`
Version: `0.3.4`

## Preconditions

- [ ] `npm whoami` succeeds.
- [ ] Package name remains available or is owned by the publisher.
- [ ] `npm run check:versions` passes.
- [ ] `npm run build`, `npm test`, and `npm run typecheck` pass.
- [ ] `npm publish --dry-run` shows the expected bin and files.

## Publish locally

```bash
npm login
npm run check:versions
npm run build
npm test
npm run typecheck
npm publish --access public
```

## Publish from GitHub Actions

Add a repository secret named `NPM_TOKEN`, then publish a GitHub release. The `publish-npm` workflow will run build, tests, typecheck, and `npm publish --access public`.

## Post-publish verification

```bash
npm view agent-search-core version
npx -y agent-search-core@0.3.4 --help
npx -y agent-search-core@0.3.4 mcp
```

The MCP command must complete an `initialize` handshake and report `serverInfo.version = 0.3.4`.

## Current status

- Local dry-run: PASS
- Version consistency: PASS
- Actual npm publication: BLOCKED (`ENEEDAUTH`; no `NPM_TOKEN` configured)
