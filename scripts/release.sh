#!/usr/bin/env bash
# Release buche: bump the version, commit, tag, push.
#
#   scripts/release.sh major|minor|patch
#
# The version is package.json's (and package-lock.json's). The tag (vX.Y.Z) is what starts
# .github/workflows/release.yml, which tests, packages and publishes the app (with the tag's
# version). Starts from the higher of package.json's version and the latest tag. Run from main,
# clean and up to date with origin; the tests run first.

set -euo pipefail

usage() {
    echo "usage: $0 major|minor|patch" >&2
    exit 2
}
die() {
    echo "release: $*" >&2
    exit 1
}

[ $# -eq 1 ] || usage
part=$1
case $part in major | minor | patch) ;; *) usage ;; esac

cd "$(dirname "$0")/.."

# ── Where we are: main, clean, the same as origin/main ──
branch=$(git symbolic-ref --short -q HEAD || true)
[ "$branch" = main ] || die "not on main (on ${branch:-a detached HEAD})"
[ -z "$(git status --porcelain)" ] || die "the working tree has changes: commit or stash them first"
git fetch -q origin main --tags
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || die "main is not the same as origin/main: pull or push first"

# ── The new version ──
pkg=$(node -p 'require("./package.json").version')
latest=$(git tag --list 'v[0-9]*' --sort=-v:refname | head -n1)
latest=${latest#v}
# (The higher of the two: package.json's may be behind the tags, or ahead of them.)
current=$(printf '%s\n' "$pkg" ${latest:+"$latest"} | sort -t. -k1,1n -k2,2n -k3,3n | tail -n1)
[[ $current =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || die "can't read the version (package.json: '$pkg', latest tag: '${latest:-none}')"
major=${BASH_REMATCH[1]} minor=${BASH_REMATCH[2]} patch=${BASH_REMATCH[3]}
case $part in
    major) next="$((major + 1)).0.0" ;;
    minor) next="$major.$((minor + 1)).0" ;;
    patch) next="$major.$minor.$((patch + 1))" ;;
esac
tag="v$next"
git rev-parse -q --verify "refs/tags/$tag" >/dev/null && die "the tag $tag exists already"

echo "buche: $current -> $next (package.json: $pkg, latest tag: ${latest:-none})"
echo "This runs the tests, commits the bump on main, tags it $tag, and pushes both to origin (which publishes the release)."
read -r -p "Go ahead? [y/N] " answer
case $answer in y | Y | yes) ;; *) die "cancelled" ;; esac

# ── Test, bump, commit, tag, push ──
# (The tests are TypeScript, run by Node as is: older Node needs the flag, newer accepts it.)
NODE_OPTIONS="${NODE_OPTIONS:-} --experimental-strip-types --disable-warning=ExperimentalWarning" npm test
# (package.json and package-lock.json; no commit or tag of its own.)
npm version "$next" --no-git-tag-version --allow-same-version >/dev/null

git add package.json package-lock.json
git commit -q -m "Release $tag"
git tag -a "$tag" -m "buche $next"
# (Both or neither.)
git push --atomic origin main "$tag"

echo "Released $tag: https://github.com/buche-term/buche/actions"
