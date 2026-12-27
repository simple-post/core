#!/usr/bin/env bash
# Install ffmpeg and ffprobe for media inspection tests on a CI runner.
# May run in the background while Yarn installs, but it holds the apt lock:
# wait for it to finish before starting another apt command.
set -euo pipefail

if command -v ffmpeg >/dev/null && command -v ffprobe >/dev/null; then
  ffmpeg -version
  ffprobe -version
  exit 0
fi

packages="$RUNNER_TEMP/media-packages"
apt=(sudo apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30)

mkdir -p "$packages/partial"
"${apt[@]}" update
"${apt[@]}" -o Dir::Cache::archives="$packages" -o Binary::apt-get::APT::Keep-Downloaded-Packages=true \
  install -y --no-install-recommends ffmpeg
