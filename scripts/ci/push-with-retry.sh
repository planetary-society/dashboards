#!/usr/bin/env bash
# Push HEAD to the current branch, rebasing onto it and retrying when another
# workflow pushed first (CLAUDE.md: every workflow that pushes must retry).
#
#   bash scripts/ci/push-with-retry.sh [REMOTE]
#
# REMOTE defaults to origin. It may be a URL holding a token, so it is never
# echoed. The rebase always fetches from origin: the repo is public, so that
# fetch needs no credentials. Needs GITHUB_REF_NAME (set by Actions) and a
# committer identity for the rebase.
set -eo pipefail

remote="${1:-origin}"
for attempt in 1 2 3; do
  git push "$remote" "HEAD:${GITHUB_REF_NAME}" && exit 0
  [[ $attempt -lt 3 ]] || break
  echo "Push rejected (attempt ${attempt}/3); rebasing onto ${GITHUB_REF_NAME}"
  git pull --rebase --autostash origin "${GITHUB_REF_NAME}"
done
echo "::error::Push still rejected after 3 attempts"
exit 1
