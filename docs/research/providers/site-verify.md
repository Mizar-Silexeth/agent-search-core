{
  "verdict": "PASS",
  "summary": "Independent local verification passed. The site provider exercises the real sitemap -> page fetch -> extraction -> evidence path, enforces the allowlist before each redirect hop, isolates timeout/abort/HTTP failures, and returns stable evidence with exact citations. Live behavior against arbitrary external sites remains UNVER.",
  "checks": [
    {
      "id": "normal-path",
      "result": "PASS",
      "evidence": "tests/providers/site.test.mjs:51-102 starts a real local HTTP server, serves a sitemap and HTML page, observes a page hit, extracts visible text, excludes script/style/nav noise, and returns evidence. The docs.example.com fixture at lines 104-139 also returns https://docs.example.com/guide/install through the full provider path."
    },
    {
      "id": "empty-result",
      "result": "PASS",
      "evidence": "tests/providers/site.test.mjs:141-160 verifies a valid empty items array plus site_no_results when discovered pages do not match the query."
    },
    {
      "id": "failure-isolation",
      "result": "PASS",
      "evidence": "The suite covers sitemap timeout (289-300), external abort (302-316), and upstream HTTP 503 (343-354). Independent supplemental probes additionally proved that a slow page and an HTTP 503 page do not suppress a valid concurrent page, page-fetch abort becomes site_page_aborted, and a pre-aborted search performs zero network requests."
    },
    {
      "id": "malformed-and-boundary-formats",
      "result": "PASS",
      "evidence": "The suite covers malformed sitemap XML (318-328), response byte limits (330-341), sitemap indexes, namespaces, CDATA, URL-prefix filtering, robots.txt discovery, in-scope redirects, and blocked redirects (162-287). A supplemental probe confirmed unclosed/malformed HTML is tolerated and still yields source-derived evidence."
    },
    {
      "id": "stable-id-and-required-evidence",
      "result": "PASS",
      "evidence": "tests/providers/site.test.mjs:45-49 and 74-101 require id/provider/kind/title/url/snippet/score/citations/metadata, compare id with stableId('site', url), repeat the search to confirm id stability, and verify citation quote/start/end against content."
    },
    {
      "id": "no-fabricated-citations-dates-authors",
      "result": "PASS",
      "evidence": "src/providers/site/index.ts:153-190 builds citations only from extracted content slices and does not set publishedAt or author. Sitemap lastmod is passed through only as metadata.lastmod (181-185, 282-283), not promoted to a publication date. Supplemental assertions confirmed author/publishedAt are absent and citation offsets exactly reproduce the quote."
    },
    {
      "id": "dependency-and-license-gate",
      "result": "PASS",
      "evidence": "package.json and package-lock.json contain no runtime dependencies; only devDependencies @types/node (MIT), typescript (Apache-2.0), and undici-types (MIT) are present. All imports in src/providers/site are relative project imports; the provider uses Node's built-in fetch. docs/research/providers/site.md records reimplementation decisions and no copied AGPL/GPL/custom-licensed code."
    },
    {
      "id": "write-scope",
      "result": "PASS",
      "evidence": "No provider source, test, architecture, prior-art, or shared file was edited. The only authoring write is docs/research/providers/site-verify.md. The mandated npm run build regenerated dist/ as its normal build output; no out-of-scope manual file write was performed."
    }
  ],
  "failures": [],
  "residualRisks": [
    "Live external-site behavior is UNVER; acceptance uses local mock servers and deterministic fixtures only.",
    "The XML and HTML extractors intentionally support a bounded subset rather than every XML/HTML5 dialect.",
    "Hostname allowlisting does not prevent DNS rebinding when an operator explicitly trusts a hostname.",
    "Same-origin sitemap/robots discovery may fetch outside a narrow page URL prefix; page evidence and page redirects remain restricted to the page allowlist."
  ],
  "commandEvidence": [
    {
      "command": "npm run build",
      "exitCode": 0,
      "output": "> agent-search-core@0.0.1 build\n> tsc -p tsconfig.json"
    },
    {
      "command": "node --test tests/providers/site.test.mjs",
      "exitCode": 0,
      "output": "13 tests, 13 pass, 0 fail, 0 cancelled, 0 skipped; duration_ms 272.006958. Key passing tests include normal sitemap/page extraction, docs.example.com evidence with zero evil.example fetches, empty result, sitemap index/CDATA/scope filtering, robots.txt discovery, redirect allowlisting, timeout, abort, malformed XML, response cap, HTTP error isolation, and context config."
    },
    {
      "command": "npm run typecheck",
      "exitCode": 0,
      "output": "> agent-search-core@0.0.1 typecheck\n> tsc -p tsconfig.json --noEmit"
    },
    {
      "command": "node --input-type=module <independent supplemental probe>",
      "exitCode": 0,
      "output": "PASS page timeout/HTTP error isolation; valid page survives; no fabricated author/date; citation offsets exact\nPASS page-fetch abort is isolated as site_page_aborted\nPASS pre-aborted search performs no network request\nPASS malformed/unclosed HTML is tolerated without fabricated evidence"
    }
  ],
  "reviewerNotes": [
    "The implementation report was not trusted as evidence; all three required commands were rerun against a fresh build.",
    "An initial supplemental probe script failed before provider execution because the probe closure referenced base before initialization. The corrected probe passed; this was a reviewer harness error, not a product failure."
  ]
}
