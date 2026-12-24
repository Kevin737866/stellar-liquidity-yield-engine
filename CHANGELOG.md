# Changelog

This project follows the SDK release policy in
[docs/SDK_RELEASE_AND_SEMVER.md](docs/SDK_RELEASE_AND_SEMVER.md). The format is
based on Keep a Changelog.

## Unreleased

- Added a shared pagination iterator for contract query results
  (`paginateContractQuery`, `collectPages`, `collectItems`, `paginateArray` in
  `sdk/src/utils/paginate.ts`), supporting both offset and cursor paging, with
  explicit `complete` / `stoppedBy` reporting, `maxPages` / `maxItems` bounds,
  `AbortSignal` support, and a `PaginationError` when a source stops advancing.
  Wired into `RebalancerClient.iterateHistory()` / `getAllHistoryPage()` /
  `getAllHistory()` and `GovernanceSDK.iterateProposalPages()` /
  `getAllProposalsPage()`; existing `getHistoryPage()`, `getHistoryCount()`,
  `getProposalPage()` and `paginateProposals()` are unchanged. See
  [docs/CONTRACT_QUERY_PAGINATION.md](docs/CONTRACT_QUERY_PAGINATION.md).
- Documented the SDK semantic-versioning and release policy.
- Added local release validation and package dry-run commands.
