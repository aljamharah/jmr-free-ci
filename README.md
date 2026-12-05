# JMR Free CI

A public, cost-free validation harness for the private Al-Jamhara repository.

## Important boundary

- The canonical application source remains in the private repository: `aljamharah/aljamharah`.
- This repository contains only public test infrastructure and deliberately non-sensitive API contract fixtures.
- It does **not** mirror the private application, copy private source files, contain credentials, or deploy the website.
- Passing these checks validates this public harness and its contract fixtures only. It does not claim that the private application integration tests have passed.

## Current checks

GitHub Actions runs Node.js built-in tests against the public contract fixture. No third-party packages, API keys, paid services, or secrets are required.

## Keeping the project unified

The private repository remains the single source of truth. Any future integration with private source must use a reviewed, read-only mechanism and must never publish private files or secrets into this repository.


## Trusted-owner validation of the canonical private source

The separate workflow `.github/workflows/private-source-validation.yml` runs on a trusted-owner push or dispatch on the default `main` branch. It checks out the private repository's canonical `main` into an ephemeral hosted runner and builds the sanitized indexes before running the offline source checks. Any Preview checks use the separate workflow inputs. The workflow does not copy the source into this public repository or upload it as an artifact.

### One-time, no-cost setup

1. Create a fine-grained personal access token at https://github.com/settings/personal-access-tokens/new.
2. Set resource owner to `aljamharah`.
3. Choose **Only select repositories** and select only `aljamharah/aljamharah`.
4. Grant **Contents: Read-only**. No write permission is needed.
5. In this public repository, open **Settings → Secrets and variables → Actions → New repository secret**.
6. Name it `JMR_PRIVATE_REPO_READ_TOKEN` and paste the token value. Never put the token in a file, issue, commit, or chat.
7. The workflow runs automatically on a trusted owner push to the harness `main`. The owner can also open **Actions → Validate private JMR source → Run workflow** for an offline manual rerun. It checks the current private `main` without deploying.

Security boundary: this privileged workflow has no `pull_request` or `pull_request_target` trigger. The push trigger is restricted to `main` and the job additionally requires `github.actor == 'aljamharah'`. The token is supplied only to the checkout action, credential persistence is disabled, the workflow is limited to the repository owner, and it has read-only repository permissions.

The public contract workflow remains separate and can continue validating the public test harness without any secret.
The private-main validation run is evidence for its checked-out revision. Use the separate PR gate when qualifying a change before a merge.

## Private pull request qualification

Use the existing **Private PR SHA-locked premerge gate** after reviewing the open, same-repository request into private `main`. Record the PR number and branch along with both full SHAs from GitHub. Give the workflow the reviewed base SHA as `expected_base_sha` and the head SHA as `expected_head_sha`. Only the owner can dispatch the gate from the harness `main`.

The gate checks the refs before checkout and after the tests, builds a disposable merge into the pinned base, and runs the library validator and the same foundation command used by Pages. It independently inventories both built `dist` trees using the pinned baseline tools. Logs contain pass/fail summaries and hashes; keep exact file differences and test failure details in the private review. It does not publish artifacts.

Keep strict parity for changes that should preserve public bytes. For an intended public change, build the pinned baseline and isolated merge locally and run `node scripts/premerge-dist.mjs review BASELINE_ROOT CANDIDATE_ROOT` from this harness. Review the paths and byte hashes privately, then set `require_dist_parity=false` and supply the reviewed `changeSha256` as `expected_dist_diff_sha256`. That mode fails when the measured change differs from the reviewed one.

The workflow summary binds the test to the exact base SHA, head SHA and isolated merge tree SHA (SHA-256 of those three lowercase IDs with a newline after each). Before requesting owner authorization to merge, recheck the PR's state, both remote refs, the related tests and any required protected Preview. A changed ref invalidates the run. The workflow provides advisory evidence; GitHub branch protection remains a separate control.

### Optional live semantic checks

The workflow dispatch form has an opt-in checkbox named `run_semantic_live_checks`. Leave it off for routine validation. When enabled, it sends two real model requests to the Preview endpoint: a Mutanabbi biography lookup and a Quran-sensitive question that mentions the poet. This consumes Workers AI request quota. Run it only when Preview has available model quota; a provider-side HTTP 429 means the semantic check could not be completed and is not a passed test. External web search remains controlled by the Preview environment and is not enabled by this workflow.
