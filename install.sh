#!/bin/sh

set -eu

idea2go_confirm() {
  printf '%s' "$1 [y/N] "
  if ! IFS= read -r idea2go_answer; then
    return 1
  fi

  case "$idea2go_answer" in
    y|Y|yes|YES|Yes) return 0 ;;
    *) return 1 ;;
  esac
}

if [ "$#" -eq 0 ] && { [ ! -t 0 ] || [ ! -t 1 ] || [ "${TERM:-}" = dumb ]; }; then
  printf '%s\n' \
    "Example with arguments / Пример запуска с аргументами:" \
    "" \
    './install.sh \' \
    '  --target /path/to/target-project \' \
    '  --locale en \' \
    '  --agent codex \' \
    '  --web-search true' \
    ""
  if ! idea2go_confirm "Continue with interactive installation? / Перейти в интерактивный режим установки?"; then
    printf '%s\n' "Interactive installation cancelled. / Интерактивная установка отменена."
    exit 0
  fi
fi

idea2go_min_bun_version="1.4.0"
idea2go_script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

if [ ! -f "$idea2go_script_dir/install.mjs" ]; then
  printf '%s\n' "IDEA2GO-INSTALL-006" "" "Cannot find install.mjs next to install.sh." >&2
  exit 1
fi

idea2go_os=$(uname -s 2>/dev/null || true)
case "$idea2go_os" in
  Darwin|Linux)
    ;;
  *)
    printf '%s\n' "IDEA2GO-INSTALL-006" "" "install.sh supports macOS and Linux only." >&2
    exit 1
    ;;
esac

idea2go_find_bun() {
  if command -v bun >/dev/null 2>&1; then
    command -v bun
    return 0
  fi

  if [ -n "${BUN_INSTALL:-}" ] && [ -x "$BUN_INSTALL/bin/bun" ]; then
    printf '%s\n' "$BUN_INSTALL/bin/bun"
    return 0
  fi

  if [ -n "${HOME:-}" ] && [ -x "$HOME/.bun/bin/bun" ]; then
    printf '%s\n' "$HOME/.bun/bin/bun"
    return 0
  fi

  return 1
}

idea2go_bun_version_supported() {
  idea2go_version=$1
  idea2go_major=${idea2go_version%%.*}
  idea2go_remainder=${idea2go_version#*.}
  idea2go_minor=${idea2go_remainder%%.*}

  case "$idea2go_major" in
    ''|*[!0-9]*) return 1 ;;
  esac
  case "$idea2go_minor" in
    ''|*[!0-9]*) return 1 ;;
  esac

  [ "$idea2go_major" -gt 1 ] || {
    [ "$idea2go_major" -eq 1 ] && [ "$idea2go_minor" -ge 4 ]
  }
}

idea2go_install_bun() {
  if ! command -v curl >/dev/null 2>&1; then
    printf '%s\n' "IDEA2GO-INSTALL-006" "" "curl is required to install Bun." >&2
    exit 1
  fi
  if ! command -v bash >/dev/null 2>&1; then
    printf '%s\n' "IDEA2GO-INSTALL-006" "" "bash is required to install Bun." >&2
    exit 1
  fi
  if [ "$idea2go_os" = "Linux" ] && ! command -v unzip >/dev/null 2>&1; then
    printf '%s\n' "IDEA2GO-INSTALL-006" "" "unzip is required to install Bun on Linux." >&2
    exit 1
  fi

  idea2go_bun_installer=$(mktemp "${TMPDIR:-/tmp}/idea2go-bun-install.XXXXXX")
  trap 'rm -f "$idea2go_bun_installer"' 0 1 2 15
  printf '%s\n' "Downloading the official Bun installer from https://bun.com/install ..."
  curl -fsSL https://bun.com/install -o "$idea2go_bun_installer"
  bash "$idea2go_bun_installer"
  rm -f "$idea2go_bun_installer"
  trap - 0 1 2 15
}

printf '%s\n' \
  "Environment:" \
  "- OS: $idea2go_os"

if idea2go_bun_bin=$(idea2go_find_bun); then
  if ! idea2go_bun_version=$("$idea2go_bun_bin" --version 2>&1); then
    printf '%s\n' "IDEA2GO-INSTALL-006" "" "Bun was found but could not be executed: $idea2go_bun_bin" >&2
    exit 1
  fi

  printf '%s\n' "- Bun: $idea2go_bun_bin ($idea2go_bun_version)"

  if ! idea2go_bun_version_supported "$idea2go_bun_version"; then
    printf '%s\n' "Bun $idea2go_min_bun_version or newer is required; found $idea2go_bun_version."
    if ! idea2go_confirm "Upgrade Bun now?"; then
      printf '%s\n' "Bun upgrade cancelled."
      exit 1
    fi
    "$idea2go_bun_bin" upgrade
  fi
else
  printf '%s\n' "- Bun: not found"
  if ! idea2go_confirm "Bun is required. Install it now?"; then
    printf '%s\n' "Bun installation cancelled."
    exit 1
  fi
  idea2go_install_bun
fi

if ! idea2go_bun_bin=$(idea2go_find_bun); then
  printf '%s\n' "IDEA2GO-INSTALL-006" "" "Bun was installed but its executable could not be located." >&2
  exit 1
fi

if ! idea2go_bun_version=$("$idea2go_bun_bin" --version 2>&1); then
  printf '%s\n' "IDEA2GO-INSTALL-006" "" "Bun could not be executed: $idea2go_bun_bin" >&2
  exit 1
fi
if ! idea2go_bun_version_supported "$idea2go_bun_version"; then
  printf '%s\n' "IDEA2GO-INSTALL-006" "" "Bun $idea2go_min_bun_version or newer is required; found $idea2go_bun_version." >&2
  exit 1
fi

printf '%s\n' "Using Bun: $idea2go_bun_bin ($idea2go_bun_version)"
exec "$idea2go_bun_bin" "$idea2go_script_dir/install.mjs" "$@"
