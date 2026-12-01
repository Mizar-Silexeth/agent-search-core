# Release and distribution checklist

## Repository hygiene

- [x] MIT license and public release
- [x] CI workflow
- [x] README demo screenshots
- [x] CONTRIBUTING, SECURITY, CODE_OF_CONDUCT
- [x] Issue forms and PR template
- [x] Enable GitHub Discussions
- [x] Add repository topics and demo homepage
- [ ] Pin a stable demo URL or document quick-tunnel rotation

## Package distribution

- [x] GitHub release with npm tarball and source archive
- [x] `agent-search` npm bin with symlink execution test
- [x] MCP Registry `server.json` manifest
- [x] Usage examples and MCP client snippet
- [x] npm publish workflow
- [ ] Add `NPM_TOKEN` repository secret and publish `agent-search-core@0.3.1` through the release workflow, or authenticate locally with `npm login`.
- [ ] Verify npm install and CLI/MCP entry points from the published tarball
- [ ] Add npm badge and `npx` quick start after publication

## Community launch

- [ ] Review and post Show HN copy
- [ ] Post to relevant subreddits
- [ ] Post X/LinkedIn launch thread
- [ ] Submit to relevant awesome lists
- [ ] Share in MCP and local-agent communities

## Feedback loop

- [ ] Track stars, forks, clones, npm installs, demo requests, and external issues
- [ ] Ask early adopters for reproduction cases and benchmark queries
- [ ] Publish a weekly changelog and roadmap update
- [ ] Turn repeated questions into docs and examples
