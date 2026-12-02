# Vendored libraries

Served from this site so the page's Content-Security-Policy can stay "own files only". Both files are byte-for-byte copies of the published npm packages (tarball integrity checked against the registry's `sha512` before copying). Do not edit them; to upgrade, replace the file from the new tarball and update this table.

| File | Package | Version | Source | Licence | SHA-256 |
|---|---|---|---|---|---|
| `marked.esm.js` | `marked` | 18.2.1 | `https://registry.npmjs.org/marked/-/marked-18.2.1.tgz` → `package/lib/marked.esm.js` | MIT | `5371fea86fd0656b4fc7bea7c94c663109d82789b69433eeee78d42895aa44de` |
| `purify.es.mjs` | `dompurify` | 3.4.18 | `https://registry.npmjs.org/dompurify/-/dompurify-3.4.18.tgz` → `package/dist/purify.es.mjs` | MPL-2.0 OR Apache-2.0 | `1a06b721ad8b46d6174b21f22ea70290aaf3e5a81d65af3b7178113953f7c9b1` |

Check: `shasum -a 256 docs/day-of-action/vendor/*.js docs/day-of-action/vendor/*.mjs`

The trailing `sourceMappingURL` comments point at `.map` files that are not vendored; browsers only request them with developer tools open.
