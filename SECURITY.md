# Security policy

## Reporting a vulnerability

Please do not open a public issue for sensitive security reports. Use GitHub's private vulnerability reporting for this repository, or contact the maintainer privately through the repository profile.

Include:

- affected version and commit;
- minimal reproduction;
- expected and actual behavior;
- potential impact;
- whether the issue involves SSRF, citation integrity, local file exposure, or supply-chain risk.

## Security model

- Network providers block private, loopback, link-local, multicast, and metadata addresses by default.
- Redirects and browser subresources are revalidated.
- Local knowledge roots are operator-controlled and redacted by default.
- Citation quotes and offsets are validated against source content.
- The public demo uses synthetic fixtures only and must not be used to expose local files.
