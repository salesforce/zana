# Dependency license policy

The **License scan** workflow (`.github/workflows/license-scan.yml`) checks every
production dependency's license on pull requests and on `main`. It runs
`node scripts/license-scan.mjs`, which reads `pnpm licenses list --prod --json`.

## What passes

A package passes when its license is a Category A (permissive) license in the
Salesforce Third-Party Products (3PP) open source license matrix v4.0: MIT, MIT-0,
BSD, Apache-2.0, ISC and the other Category A SPDX ids listed in
`scripts/license-allowlist.json`. Every other category (B, X and unlisted) needs an
entry in `scripts/license-exceptions.json`, tracked by issue #1035.

SPDX expressions are evaluated, not string-matched:

- `A OR B` passes when either side is allowed (`(BSD-3-Clause OR GPL-2.0)` passes).
- `A AND B` passes only when both are allowed.
- `WITH` clauses, `Unknown` and anything unparseable do not pass.

Development-only dependencies are not scanned.

## Grandfathered packages

Five dependency groups are outside the allowlist today and are listed in
`scripts/license-exceptions.json`. They are tracked by
[issue #1035](https://github.com/salesforce/zana/issues/1035) for replacement or an
explicit approval.

An exception matches only when the package name matches (a trailing `*` matches any
suffix, which covers per-platform binaries) **and** the reported license equals the
recorded one. If a grandfathered package changes license, the scan fails.

## Corrected license metadata

Some packages omit `license` in `package.json` but ship a license file with permissive
text (`khroma` ships MIT text and reports `Unknown`). `scripts/license-overrides.json`
records those with the package name, the exact version, the SPDX id and the evidence
you read. An override applies only when pnpm reports `Unknown` and every installed
version of the package has an entry, so a new version fails the scan until someone
checks its license file and adds a new entry. The corrected id must itself be on the
allowlist. Applied overrides are listed in the scan output.

Do not use an override to approve a non-permissive license; that needs an exception.

## When the scan fails

1. Prefer replacing the dependency with one under an allowed license.
2. If you must add it, add an entry to `scripts/license-exceptions.json` with the
   exact license string, link an issue in the PR, and get the license reviewed.
3. Remove an exception when its package is replaced or approved.

Run it locally with `pnpm install` then `node scripts/license-scan.mjs`.

## Scope

The scan checks licenses only. It does not check for known vulnerabilities (see the
Dependency review and CodeQL workflows) and does not establish that a package is
approved by Salesforce.
