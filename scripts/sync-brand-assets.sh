#!/bin/sh
# Copies the brand assets from ../devotion-assets (the master copy) into brand-assets/,
# which the /assets admin page serves. SVGs only for the icons (PNGs and other formats
# are rendered on request), plus the GitHub images.
set -e
cd "$(dirname "$0")/.."
SRC=../devotion-assets
rm -rf brand-assets
for dir in "$SRC"/*/; do
  name=$(basename "$dir")
  if [ "$name" = github ]; then
    mkdir -p brand-assets/github && cp "$dir"*.png brand-assets/github/
  else
    for sub in icons variations; do
      [ -d "$dir$sub" ] && mkdir -p "brand-assets/$name/$sub" && cp "$dir$sub"/*.svg "brand-assets/$name/$sub/"
    done
  fi
done
echo "brand-assets/ updated from $SRC"
