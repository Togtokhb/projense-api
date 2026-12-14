#!/usr/bin/env bash
# Bumps package.json to <VERSION>, commits, tags v<VERSION> and pushes both;
# the deploy job in ci.yml runs on `v*` tags. The app reports the package.json
# version, so the tagged commit must be the one that carries the bump.
set -euo pipefail

VERSION="${1:-}"
REMOTE="${GIT_REMOTE:-origin}"
BRANCH="main"

case "$VERSION" in
  ''|*[!0-9.]*)
    echo "usage: release.sh <VERSION>  (e.g. 1.0.1)" >&2
    exit 1
    ;;
esac

TAG="v${VERSION}"

if [ "$(git rev-parse --abbrev-ref HEAD)" != "$BRANCH" ]; then
  echo "release from $BRANCH only (currently on $(git rev-parse --abbrev-ref HEAD))" >&2
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "working tree is not clean; commit or stash your changes first" >&2
  exit 1
fi

if git rev-parse "$TAG" > /dev/null 2>&1; then
  echo "tag $TAG already exists locally" >&2
  exit 1
fi

if git ls-remote --exit-code "$REMOTE" "refs/tags/$TAG" > /dev/null 2>&1; then
  echo "tag $TAG already exists on $REMOTE" >&2
  exit 1
fi

git fetch --quiet "$REMOTE" "$BRANCH"
if ! git merge-base --is-ancestor "$REMOTE/$BRANCH" HEAD; then
  echo "$BRANCH is behind $REMOTE/$BRANCH; pull first" >&2
  exit 1
fi

echo "==> Bumping package.json to $VERSION and tagging $TAG"
yarn version --new-version "$VERSION" --message "chore: release v%s"

echo "==> Pushing $BRANCH and $TAG to $REMOTE"
if ! git push "$REMOTE" HEAD "$TAG"; then
  echo "push failed; the bump commit and tag $TAG exist locally only." >&2
  echo "retry: git push $REMOTE HEAD $TAG" >&2
  echo "undo:  git tag -d $TAG && git reset --hard HEAD~1" >&2
  exit 1
fi

echo "==> Released $TAG — GitHub Actions will deploy it"
