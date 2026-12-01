# Publication checklist

This document records the public-release audit for `agent-search-core`. It is a checklist, not a claim that a release has already been published.

## 1. Public hygiene

| Check | Status | Notes |
|---|---|---|
| Repository license present | PASS | `LICENSE` is MIT; `package.json` declares `MIT`. |
| Runtime dependencies | PASS | Zero runtime dependencies. Development-only dependencies are not part of the runtime package. |
| Local absolute paths in `README.md` / `docs/**` | PASS | Workstation-specific absolute paths were removed or converted to repository-relative paths. |
| Repository-wide local paths | REVIEW | `deploy/cloudflared.sh` still has a workstation-specific default binary path. It falls back to `PATH`, but should be parameterized before public release; this file was outside the docs-only edit scope. |
| Internal prompt paths | PASS | Prompt acceptance commands now say “Run from the repository root” instead of embedding a workstation path. |
| Session/call/evidence identifiers | PASS | No identifier values remain in public qrels metadata. Field names may appear in sanitation instructions, but no values are published. |
| Credentials/private keys | PASS | No real API keys, tokens, passwords, private-key blocks, or bearer credentials were found. Examples use environment variables or empty placeholders. |
| Personal contact data | PASS | A live publisher email in verification notes was replaced with `publisher@example.invalid`; remaining `example.com` addresses are fixtures. |
| Qrels provenance | PASS | Historical queries retain sanitized provenance (`id`, timestamp, evidence strength, source basis) without local paths or session/call identifiers. |
| Historical search results | PASS | `topResults` are unscored candidates only; they are not relevance labels. |
| Generated artifacts | REVIEW | `dist/` is gitignored and must be rebuilt before packaging. Source maps or generated output should be rescanned before release. |

## 2. License

- Project license: MIT.
- Copyright holder: Mizar Silexeth.
- Runtime package: no bundled third-party runtime code.
- Prior-art and license decisions are documented in [`docs/research/prior-art.md`](research/prior-art.md) and [`docs/research/cross-line-license-review.md`](research/cross-line-license-review.md).
- Development dependencies are not shipped as runtime code; their licenses remain governed by their respective packages.

## 3. Release assets

| Asset | Contents | Release requirement |
|---|---|---|
| GitHub source archive | `src/`, `tests/`, `scripts/`, `eval/`, `docs/`, `README.md`, `LICENSE`, optional adapter files | Include only reviewed files; do not add local logs, session data, or machine-specific configuration. |
| npm tarball | `dist/`, `README.md`, `LICENSE` per `package.json.files` | Run `npm run build`, then `npm pack --dry-run`; inspect the tarball file list before publishing. |
| DSH bundle adapter | `dsh-adapter/` when populated | Review manifest and patch separately; it is not included in the npm `files` list. |
| Evaluation evidence | `eval/qrels.json`, sanitized history, targeted smoke runs | Publish as reproducibility evidence, not as a claim of full live coverage. |
| Changelog/tag | Recommended `v0.2.0` source tag | Create only after owner approval; no tag or commit was created by this audit. |

Current `package.json` has `"private": true`. This intentionally blocks accidental npm publication. Changing it is a release-owner decision and was not done here.

## 4. Verification performed for this audit

Verified at 2026-12-01 12:28:58 +0800:

```text
npm run build       PASS
npm test            213/213 PASS
npm run typecheck   PASS
```

The first `npm test` run used a stale `dist/` and reported four CLI failures. Rebuilding generated output with the documented `npm run build` step resolved all four; the fresh full suite then passed 212/212. No source, test, or package changes were made for this documentation audit.

Additional recommended checks before tagging:

```bash
npm run build
npm pack --dry-run
node scripts/eval-v2.mjs --self-test
node scripts/eval-v2.mjs --replay eval/runs/knowledge-smoke.json
node scripts/eval-v2.mjs --replay eval/runs/npm-smoke.json
node scripts/eval-v2.mjs --replay eval/runs/security-smoke.json
```

## 5. Known risks and limits

1. **Domain-level qrels remain noisy.** The 138-case set is suitable for regression and relative comparison, not absolute SOTA claims.
2. **Fixed docs/site evaluation configuration.** Default metrics cover the configured SearXNG docs and Wikipedia roots, not arbitrary sites.
3. **No full 138-case live ablation.** Targeted live smoke and replay are available; a full live run may encounter upstream rate limits.
4. **Upstream APIs can change.** GitHub, npm, arXiv, Crossref, security, RSS, docs, and site providers depend on external schemas and availability.
5. **Local knowledge deployment is operator-controlled.** Roots must be trusted; returned local paths are redacted by default.
6. **Release assets are not yet published.** This document does not authorize npm publication, repository visibility changes, tagging, or pushing.
7. **Deployment script portability.** `deploy/cloudflared.sh` still contains a workstation-specific default binary path. It has a `PATH` fallback, but the default should be removed or made portable before release.

## 6. Release-owner checklist

- [ ] Review `git diff` for README/docs only.
- [ ] Run `npm test` and `npm run typecheck`.
- [ ] Run `npm run build` and inspect `dist/` for machine-specific paths.
- [ ] Run `npm pack --dry-run` and inspect packaged files.
- [ ] Confirm qrels/history metadata remains sanitized after any regeneration.
- [ ] Parameterize the workstation-specific default in `deploy/cloudflared.sh`.
- [ ] Decide whether to set `private: false` for npm; do not do so implicitly.
- [ ] Tag `v0.2.0` only after approval.
- [ ] Enable repository secret scanning and review public visibility settings.
