#!/usr/bin/env bash
# Install FFmpeg + ffprobe into $HOME/.local WITHOUT sudo (Azure Cloud Shell
# has no sudo). Idempotent: does nothing if both tools already work.
set -euo pipefail

BIN_DIR="$HOME/.local/bin"
OPT_DIR="$HOME/.local/opt"
mkdir -p "$BIN_DIR" "$OPT_DIR"
export PATH="$BIN_DIR:$PATH"

have_tools() {
  command -v ffmpeg >/dev/null 2>&1 && command -v ffprobe >/dev/null 2>&1 \
    && ffmpeg -version >/dev/null 2>&1 && ffprobe -version >/dev/null 2>&1
}

if have_tools; then
  echo "FFmpeg already available: $(command -v ffmpeg)"
  ffmpeg -version | head -1
  exit 0
fi

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64)
    # Static build (includes libx264) from the well-known johnvansickle.com
    # builds. No root needed: just unpack under $HOME.
    URL="https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz"
    ;;
  aarch64|arm64)
    URL="https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-arm64-static.tar.xz"
    ;;
  *)
    echo "ERROR: unsupported architecture '$ARCH'." >&2
    echo "Download a static FFmpeg build for your architecture and put" >&2
    echo "ffmpeg + ffprobe in $BIN_DIR, then rerun." >&2
    exit 1
    ;;
esac

TMP_TAR="$OPT_DIR/ffmpeg-static.tar.xz"
echo "Downloading static FFmpeg ($ARCH)..."
if command -v curl >/dev/null 2>&1; then
  curl -fL --retry 3 -o "$TMP_TAR" "$URL"
elif command -v wget >/dev/null 2>&1; then
  wget -O "$TMP_TAR" "$URL"
else
  echo "ERROR: neither curl nor wget found." >&2
  exit 1
fi

echo "Extracting to $OPT_DIR ..."
tar -xJf "$TMP_TAR" -C "$OPT_DIR"
rm -f "$TMP_TAR"

# The tarball unpacks to ffmpeg-<version>-<arch>-static/
EXTRACTED="$(find "$OPT_DIR" -maxdepth 1 -type d -name 'ffmpeg-*-static' | sort | tail -1)"
if [ -z "$EXTRACTED" ] || [ ! -x "$EXTRACTED/ffmpeg" ] || [ ! -x "$EXTRACTED/ffprobe" ]; then
  echo "ERROR: extraction did not produce ffmpeg/ffprobe under $OPT_DIR" >&2
  exit 1
fi

ln -sf "$EXTRACTED/ffmpeg" "$BIN_DIR/ffmpeg"
ln -sf "$EXTRACTED/ffprobe" "$BIN_DIR/ffprobe"

if have_tools; then
  echo "FFmpeg installed (no sudo): $BIN_DIR/ffmpeg"
  ffmpeg -version | head -1
else
  echo "ERROR: ffmpeg/ffprobe still not working after install." >&2
  exit 1
fi
