#!/bin/sh
# Runs the inso build that matches this machine.
#
# inso ships as two thin binaries instead of one universal Mach-O: @yao-pkg/pkg locates
# its payload by byte offset, so lipo-merging the two builds breaks payload lookup.
set -eu

# The Homebrew cask links /opt/homebrew/bin/inso into the Caskroom, so resolve our own
# path through symlinks before looking for the binaries next to us.
self=$0
while [ -L "$self" ]; do
  link=$(readlink "$self")
  case $link in
    /*) self=$link ;;
    *) self=$(dirname -- "$self")/$link ;;
  esac
done
dir=$(CDPATH='' cd -- "$(dirname -- "$self")" && pwd -P)

# Rosetta reports x86_64, so an escaped x86_64 invocation resolves to the x64 build too.
case $(uname -m) in
  arm64) preferred=inso-arm64; fallback=inso-x64 ;;
  *) preferred=inso-x64; fallback=inso-arm64 ;;
esac

if [ -f "$dir/$preferred" ]; then
  binary=$dir/$preferred
elif [ -f "$dir/$fallback" ]; then
  binary=$dir/$fallback
else
  echo "inso: neither $preferred nor $fallback found next to $0; extract the whole archive" >&2
  exit 1
fi

if [ ! -x "$binary" ]; then
  chmod +x "$binary" 2>/dev/null || {
    echo "inso: $binary is not executable" >&2
    exit 1
  }
fi

exec "$binary" "$@"
