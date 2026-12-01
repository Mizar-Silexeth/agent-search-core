# MCP Registry publication

`server.json` describes the npm stdio package for the MCP Registry.

## Preconditions

1. Publish `agent-search-core@0.3.1` to npm.
2. Verify `npx -y agent-search-core serve` starts the MCP stdio server.
3. Keep `server.json` version aligned with the npm package version.

## Validate

Validate `server.json` against the current official MCP Registry schema and publisher tooling before submission.

## Publish

Follow the official MCP Registry publisher instructions for the current release. The registry entry should point to:

- namespace: `io.github.Mizar-Silexeth`
- package: `agent-search-core`
- transport: `stdio`
- command: `npx -y agent-search-core serve`

Do not publish the registry entry before the npm package is available, otherwise clients will install a nonexistent version.
