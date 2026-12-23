#!/usr/bin/env bash
# Install a pinned Linux x86-64 verification tool into an explicit scratch directory.
set -euo pipefail

case "${1:-}" in
  actionlint)
    url=https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz
    digest=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
    member=actionlint
    ;;
  release)
    url=https://archive.mozilla.org/pub/firefox/releases/162.0.2/linux-x86_64/en-US/firefox-162.0.2.tar.xz
    digest=3d49013a713e8b3d17782bfc691fc1990f8a29b95c6548b6916b9c7a15106a31
    member=firefox
    ;;
  esr)
    url=https://archive.mozilla.org/pub/firefox/releases/153.9.0esr/linux-x86_64/en-US/firefox-153.9.0esr.tar.xz
    digest=59d3245692ab4522bac50a8fe06d55e5783f95fe0bae9416bc93b113d3d8bc99
    member=firefox
    ;;
  geckodriver)
    url=https://github.com/mozilla/geckodriver/releases/download/v0.37.1/geckodriver-v0.37.1-linux64.tar.gz
    digest=e815130ea95983e162ae91843b48d3a3ce991735635fce83a647afde21e09f7e
    member=geckodriver
    ;;
  *)
    printf 'Usage: %s {actionlint|release|esr|geckodriver} NEW_DIRECTORY\n' "$0" >&2
    exit 2
    ;;
esac

target=${2:?Provide a new destination directory}
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location --retry 2 \
  --connect-timeout 15 --max-time 120 --output "$archive" "$url"
printf '%s  %s\n' "$digest" "$archive" | sha256sum --check --status
mkdir -- "$target"
tar --extract --file "$archive" --directory "$target" --no-same-owner -- "$member"
if [[ $member == firefox ]]; then
  "$target/firefox/firefox" --version
else
  "$target/$member" --version
fi
