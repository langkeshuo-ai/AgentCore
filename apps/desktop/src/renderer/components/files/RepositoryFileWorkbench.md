# Repository file browsing

`/repos` renders `RepositoryManagementPage`. A repository-name button opens
`RepositoryFileWorkbench`; a separate labelled link opens GitHub.

`RepositoryFileWorkbench` creates a repository-scoped read-only source and mounts
the existing `FileWorkbench` using its optional `externalSource` parameter.
Omitting that parameter preserves the local workspace branch. With an external
source, folder invites and pending local-folder create/reveal consumption are
excluded; existing local-workspace behavior retains its original branch. The repository
host is keyed by repository identity, so pending reads and tabs are unmounted
when leaving a repository. File rows, filtering, sorting, resizable rail, tabs,
plain text, binary fallbacks and Markdown use the existing file components.

The repository host also exposes two tabs: “仓库项目文件” keeps the existing
`FileWorkbench`, and “推送情况” renders `RepositoryPushStatus`. The push view
shows the repository's last push time and a bounded list of recent commits from
`github:repository-commits`. It is read-only, uses the same `gh` account
permissions, and never runs Git writes. Missing bridge support is shown as an
explicit update message; commit read failures keep the existing retry action.

`githubRepositorySource.ts` implements `FileSource` through
`window.githubApi.readRepository`. It shares one root request and pins child
requests to the returned commit. Root failures clear the pending snapshot so the
existing retry button can re-read it. Transfer, editing, snapshots and watching
capabilities are false.

`github:repository-read` is declared in `github-contract.ts`, exposed in preload
and served by `github-service.ts`. `github-repository-reader.ts` validates the
repository, relative path and commit, then uses the existing fixed-argument `gh`
runner with explicit GET requests. Repository reads use the current gh account's
GitHub repository permissions; this bridge adds no credentials or extra account
scope. It is not a sandbox restricting reads to the currently displayed list.
The IPC uses the application's existing preload/main trust boundary. The reader never consumes a renderer URL,
changes credentials, clones a repository or writes workspace files. UTF-8 text
up to 1 MiB is decoded; binary, invalid UTF-8 and larger files use existing safe
fallbacks. A 1000-entry GitHub listing is explicitly marked as bounded.

Tests:
- `pages/__tests__/RepositoryManagementPage.filesParity.test.tsx`: real local
  baseline and repository-entry tree/text/Markdown/empty/error/binary/late reads.
- `services/sources/__tests__/githubRepositorySource.test.ts`: pinning, retry,
  read-only capabilities, old bridges and empty repositories.
- `main/__tests__/github-repository-reader.test.ts`: input/response validation,
  fixed GET arguments, UTF-8/base64 boundaries and bounded directory responses.

The tests use synthetic bridge/runner data. They do not establish live GitHub
interoperability, installed-runtime status or product visual acceptance.
