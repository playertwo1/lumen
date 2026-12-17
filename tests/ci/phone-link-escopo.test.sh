#!/usr/bin/env bash
# Tests .github/scripts/phone-link-escopo.sh against throwaway git repositories.
# Run from anywhere: bash tests/ci/phone-link-escopo.test.sh
set -u

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SCRIPT="$ROOT/.github/scripts/phone-link-escopo.sh"
REAL_WORKFLOW="$ROOT/.github/workflows/phone-link.yml"
ZERO_SHA='0000000000000000000000000000000000000000'

unset GITHUB_OUTPUT
TMP=$(mktemp -d) || exit 1
trap 'rm -rf "$TMP"' EXIT
REPO="$TMP/repo"

pass=0
fail=0

git_q() { git -C "$REPO" "$@" > /dev/null 2>&1; }

write_fixtures() {
  mkdir -p "$REPO/.github/workflows" "$REPO/windows/src-tauri/src/phone_link" \
    "$REPO/android/app/src/main" "$REPO/docs"
  cp "$REAL_WORKFLOW" "$REPO/.github/workflows/phone-link.yml"
  cat > "$REPO/windows/package.json" <<'JSON'
{
  "name": "lumen",
  "version": "0.8.14",
  "dependencies": {
    "react": "18.2.0"
  }
}
JSON
  cat > "$REPO/windows/package-lock.json" <<'JSON'
{
  "name": "lumen",
  "version": "0.8.14",
  "lockfileVersion": 3,
  "packages": {
    "": {
      "name": "lumen",
      "version": "0.8.14"
    },
    "node_modules/react": {
      "version": "18.2.0",
      "resolved": "https://registry.npmjs.org/react/-/react-18.2.0.tgz",
      "integrity": "sha512-AAAA"
    }
  }
}
JSON
  echo "class Main" > "$REPO/android/app/src/main/Main.kt"
  echo "pub fn link() {}" > "$REPO/windows/src-tauri/src/phone_link/mod.rs"
  echo "# docs" > "$REPO/docs/ANDROID_LINK.md"
}

# Creates a fresh commit on top of the base commit, with the change applied by the given function.
commit_change() {
  local change="$1"
  git_q reset --hard "$BASE_SHA"
  git_q clean -fdq
  "$change"
  git_q add -A
  git_q commit -qm "case"
  git -C "$REPO" rev-parse HEAD
}

bump_version_both() {
  sed -i 's/"version": "0.8.14"/"version": "0.8.15"/' \
    "$REPO/windows/package.json" "$REPO/windows/package-lock.json"
}
change_version_only_package_json() {
  sed -i 's/"version": "0.8.14"/"version": "0.8.15"/' "$REPO/windows/package.json"
}
change_new_dependency() {
  sed -i 's/"react": "18.2.0"/"react": "18.2.0",\n    "zustand": "4.5.0"/' "$REPO/windows/package.json"
}
change_version_and_android() {
  bump_version_both
  echo "class Main // changed" >> "$REPO/android/app/src/main/Main.kt"
}
change_phone_link_rust_only() {
  echo "pub fn link2() {}" >> "$REPO/windows/src-tauri/src/phone_link/mod.rs"
}
change_version_and_lock_integrity() {
  bump_version_both
  sed -i 's/sha512-AAAA/sha512-BBBB/' "$REPO/windows/package-lock.json"
}
change_version_and_docs() {
  bump_version_both
  echo "more" >> "$REPO/docs/ANDROID_LINK.md"
}
change_unrelated_only() {
  echo "x" > "$REPO/unrelated.txt"
}

# expect NAME EXPECTED EVENT ENV... -- runs the script in the repo and compares rodar.
expect() {
  local name="$1" expected="$2"
  shift 2
  local out got
  out=$(cd "$REPO" && env "$@" bash "$SCRIPT" 2>/dev/null)
  got=$(printf '%s\n' "$out" | sed -n 's/^rodar=//p')
  if [ "$got" = "$expected" ]; then
    pass=$((pass + 1))
    echo "PASS  $name -> rodar=$got"
  else
    fail=$((fail + 1))
    echo "FAIL  $name -> expected rodar=$expected, got '${got:-<nothing>}'"
    printf '      output: %s\n' "$out"
  fi
}

write_fixtures
git init -q "$REPO"
git -C "$REPO" config user.email "test@example.invalid"
git -C "$REPO" config user.name "test"
git -C "$REPO" config core.autocrlf false
git_q add -A
git_q commit -qm "base"
BASE_SHA=$(git -C "$REPO" rev-parse HEAD)

HEAD_VERSION=$(commit_change bump_version_both)
expect "versao nos dois arquivos -> false" false EVENT_NAME=pull_request PR_BASE_SHA="$BASE_SHA" PR_HEAD_SHA="$HEAD_VERSION"

HEAD_DEP=$(commit_change change_new_dependency)
expect "dependencia nova no package.json -> true" true EVENT_NAME=pull_request PR_BASE_SHA="$BASE_SHA" PR_HEAD_SHA="$HEAD_DEP"

HEAD_AND=$(commit_change change_version_and_android)
expect "versao + android/app/src mudado -> true" true EVENT_NAME=pull_request PR_BASE_SHA="$BASE_SHA" PR_HEAD_SHA="$HEAD_AND"

HEAD_RUST=$(commit_change change_phone_link_rust_only)
expect "so windows/src-tauri/src/phone_link mudado -> true" true EVENT_NAME=pull_request PR_BASE_SHA="$BASE_SHA" PR_HEAD_SHA="$HEAD_RUST"

HEAD_INTEG=$(commit_change change_version_and_lock_integrity)
expect "versao + integrity do lock mudado -> true" true EVENT_NAME=pull_request PR_BASE_SHA="$BASE_SHA" PR_HEAD_SHA="$HEAD_INTEG"

HEAD_DOCS=$(commit_change change_version_and_docs)
expect "versao + docs/ANDROID_LINK.md mudado -> true" true EVENT_NAME=pull_request PR_BASE_SHA="$BASE_SHA" PR_HEAD_SHA="$HEAD_DOCS"

HEAD_ONLY_PKG=$(commit_change change_version_only_package_json)
expect "so a versao do package.json (lock intacto) -> false" false EVENT_NAME=pull_request PR_BASE_SHA="$BASE_SHA" PR_HEAD_SHA="$HEAD_ONLY_PKG"

HEAD_UNRELATED=$(commit_change change_unrelated_only)
expect "nenhum arquivo do filtro mudou -> true (fail-open)" true EVENT_NAME=pull_request PR_BASE_SHA="$BASE_SHA" PR_HEAD_SHA="$HEAD_UNRELATED"

expect "push com before invalido (so zeros) -> true" true EVENT_NAME=push PUSH_BEFORE="$ZERO_SHA" PUSH_SHA="$HEAD_VERSION"
expect "push com before inexistente no clone -> true" true EVENT_NAME=push PUSH_BEFORE=1234567890abcdef1234567890abcdef12345678 PUSH_SHA="$HEAD_VERSION"
expect "push com before vazio -> true" true EVENT_NAME=push PUSH_BEFORE= PUSH_SHA="$HEAD_VERSION"
expect "push so de versao (before valido) -> false" false EVENT_NAME=push PUSH_BEFORE="$BASE_SHA" PUSH_SHA="$HEAD_VERSION"
expect "push com dependencia nova (before valido) -> true" true EVENT_NAME=push PUSH_BEFORE="$BASE_SHA" PUSH_SHA="$HEAD_DEP"
expect "workflow_dispatch -> true" true EVENT_NAME=workflow_dispatch
expect "PR com base vazia -> true" true EVENT_NAME=pull_request PR_BASE_SHA= PR_HEAD_SHA="$HEAD_VERSION"
expect "PR com workflow ausente -> true" true WORKFLOW_FILE=/nonexistent/phone-link.yml EVENT_NAME=pull_request PR_BASE_SHA="$BASE_SHA" PR_HEAD_SHA="$HEAD_VERSION"

# GITHUB_OUTPUT receives the same line when set
OUTFILE="$TMP/github_output"
: > "$OUTFILE"
(cd "$REPO" && GITHUB_OUTPUT="$OUTFILE" EVENT_NAME=pull_request PR_BASE_SHA="$BASE_SHA" PR_HEAD_SHA="$HEAD_VERSION" bash "$SCRIPT" > /dev/null 2>&1)
if [ "$(cat "$OUTFILE")" = "rodar=false" ]; then
  pass=$((pass + 1)); echo "PASS  GITHUB_OUTPUT recebe rodar=false"
else
  fail=$((fail + 1)); echo "FAIL  GITHUB_OUTPUT: '$(cat "$OUTFILE")'"
fi

echo
echo "resultado: $pass passaram, $fail falharam"
[ "$fail" -eq 0 ]
