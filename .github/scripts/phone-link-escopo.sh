#!/usr/bin/env bash
# Decides whether the heavy jobs of .github/workflows/phone-link.yml run for this event.
# Prints rodar=true or rodar=false, and appends the same line to $GITHUB_OUTPUT when that is set.
#
# rodar=false only when every changed file that matches the workflow's pull_request.paths filter is
# windows/package.json and/or windows/package-lock.json, and the only changed lines in them are
# "version": "..." lines (a release version bump). Anything else prints rodar=true (fail-open).
#
# The filter is read from the workflow file itself, so it cannot drift from the real trigger.
#
# Inputs, passed by the workflow through env: (never interpolated into run:)
#   EVENT_NAME   github.event_name
#   PR_BASE_SHA  github.event.pull_request.base.sha
#   PR_HEAD_SHA  github.event.pull_request.head.sha
#   PUSH_BEFORE  github.event.before
#   PUSH_SHA     github.sha
#   WORKFLOW_FILE optional, default .github/workflows/phone-link.yml (relative to the repo root)

WORKFLOW_FILE="${WORKFLOW_FILE:-.github/workflows/phone-link.yml}"
VERSION_LINE_RE='^[+-][[:space:]]*"version"[[:space:]]*:[[:space:]]*"[^"]*"[[:space:]]*,?[[:space:]]*$'

emit() {
  echo "rodar=$1"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "rodar=$1" >> "$GITHUB_OUTPUT"
  fi
}

# Prints the pull_request.paths entries of the workflow, one per line.
extract_patterns() {
  local in_pr=0 in_paths=0 line item
  [ -f "$WORKFLOW_FILE" ] || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    case "$line" in
      [!\ #]*) in_pr=0; in_paths=0; continue ;;
      "  pull_request:"*) in_pr=1; in_paths=0; continue ;;
      "  "[!\ ]*) in_pr=0; in_paths=0; continue ;;
    esac
    [ "$in_pr" = 1 ] || continue
    case "$line" in
      "    paths:"*) in_paths=1; continue ;;
      "    "[!\ ]*) in_paths=0; continue ;;
    esac
    [ "$in_paths" = 1 ] || continue
    case "$line" in
      *"- '"*"'"*) item=${line#*"- '"}; item=${item%%"'"*} ;;
      *'- "'*'"'*) item=${line#*'- "'}; item=${item%%'"'*} ;;
      *) continue ;;
    esac
    [ -n "$item" ] && printf '%s\n' "$item"
  done < "$WORKFLOW_FILE"
  return 0
}

# Returns 0 only when the base..head change is a pure version-field bump; 1 otherwise, including any error.
can_skip() {
  local base="$1" head="$2" tmp patterns pattern f line
  local matched=0 version_lines=0 other_lines=0 in_hunk=0
  local -a patterns_list=()

  patterns=$(extract_patterns) || return 1
  [ -n "$patterns" ] || return 1
  while IFS= read -r pattern; do
    patterns_list+=("$pattern")
  done <<< "$patterns"

  git cat-file -e "$base^{commit}" 2>/dev/null || return 1
  git cat-file -e "$head^{commit}" 2>/dev/null || return 1

  tmp=$(mktemp -d) || return 1
  git diff --no-renames --name-only -z "$base" "$head" > "$tmp/names" || { rm -rf "$tmp"; return 1; }

  while IFS= read -r -d '' f; do
    local hit=0
    for pattern in "${patterns_list[@]}"; do
      # shellcheck disable=SC2254  # the pattern is a glob on purpose
      case "$f" in $pattern) hit=1; break ;; esac
    done
    [ "$hit" = 1 ] || continue
    matched=$((matched + 1))
    case "$f" in
      windows/package.json|windows/package-lock.json) ;;
      *) rm -rf "$tmp"; return 1 ;;
    esac
    git diff --no-renames --no-ext-diff --no-color -U0 "$base" "$head" -- "$f" > "$tmp/file.diff" \
      || { rm -rf "$tmp"; return 1; }
    in_hunk=0
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in
        "diff "*) in_hunk=0 ;;
        "@@"*) in_hunk=1 ;;
        [+-]*)
          [ "$in_hunk" = 1 ] || continue
          if [[ $line =~ $VERSION_LINE_RE ]]; then
            version_lines=$((version_lines + 1))
          else
            other_lines=$((other_lines + 1))
          fi
          ;;
      esac
    done < "$tmp/file.diff"
  done < "$tmp/names"

  rm -rf "$tmp"
  [ "$matched" -gt 0 ] && [ "$version_lines" -gt 0 ] && [ "$other_lines" -eq 0 ]
}

main() {
  local base head
  case "${EVENT_NAME:-}" in
    pull_request)
      base="${PR_BASE_SHA:-}"
      head="${PR_HEAD_SHA:-}"
      ;;
    push)
      base="${PUSH_BEFORE:-}"
      head="${PUSH_SHA:-}"
      # A new branch or a force push can report an all-zero or missing "before": run everything.
      if [ -z "${base//0/}" ]; then
        emit true
        return 0
      fi
      ;;
    *)
      emit true
      return 0
      ;;
  esac

  if [ -n "$base" ] && [ -n "$head" ] && can_skip "$base" "$head"; then
    emit false
  else
    emit true
  fi
}

main
