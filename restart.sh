#!/usr/bin/env bash
# One-command bootstrap for Azure Cloud Shell:
#   bash restart.sh
# Clones/updates this repo into $HOME/cloudshell-video, installs FFmpeg
# without sudo if needed, creates the video folders, (re)starts the
# server in the background on port 8099, and prints Web Preview steps.
# Cloud Shell recycles the container after ~20 min of inactivity —
# just rerun this script to revive everything. Files in $HOME and
# ~/clouddrive persist; the running server does not.
set -euo pipefail

REPO_URL="https://github.com/MEIRMEIR513/cloudshell-video.git"
WORKDIR="$HOME/cloudshell-video"
PORT="${PORT:-8099}"
export PATH="$HOME/.local/bin:$PATH"

echo "== CloudShell Video =="

# 1) Clone or update the repo (only if this script is not already in it).
if [ -f "$WORKDIR/server.js" ] && [ -d "$WORKDIR/.git" ]; then
  cd "$WORKDIR"
  REMOTE="$(git remote get-url origin 2>/dev/null || true)"
  case "$REMOTE" in
    https://github.com/MEIRMEIR513/cloudshell-video|https://github.com/MEIRMEIR513/cloudshell-video.git|git@github.com:MEIRMEIR513/cloudshell-video.git)
      git pull --ff-only origin main || echo "(git pull failed, continuing with local copy)"
      ;;
    *)
      echo "ERROR: $WORKDIR is a different Git repository ($REMOTE). Stopping."
      exit 1
      ;;
  esac
elif [ -f "$(dirname "$0")/server.js" ]; then
  cd "$(dirname "$0")"
  WORKDIR="$(pwd)"
else
  git clone "$REPO_URL" "$WORKDIR"
  cd "$WORKDIR"
fi
echo "Project: $WORKDIR"

# 2) FFmpeg without sudo (needed for probing/transcoding).
if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  bash install-ffmpeg.sh
fi

# 3) Video folders. clouddrive = Azure Files share, persists and is
#    visible in the Storage browser; $HOME/Videos also persists.
mkdir -p "$HOME/Videos"
if [ -d "$HOME/clouddrive" ]; then
  mkdir -p "$HOME/clouddrive/Videos"
fi

# 4) Stop any old server on our port, start fresh in the background.
#    Token auth is OFF here because Web Preview is already behind your
#    Azure login. To re-enable: REQUIRE_TOKEN=1 bash restart.sh
#    (the server then prints a ?token= URL in the log).
if command -v fuser >/dev/null 2>&1; then
  fuser -k "$PORT/tcp" 2>/dev/null || true
fi
pkill -f '[n]ode server.js' 2>/dev/null || true
sleep 1

LOG="$WORKDIR/server.log"
echo "Starting server on port $PORT (log: $LOG)..."
REQUIRE_TOKEN="${REQUIRE_TOKEN:-0}" PORT="$PORT" nohup node server.js >"$LOG" 2>&1 &
SERVER_PID=$!

for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    break
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "ERROR: server failed to start. Last log lines:"
    tail -20 "$LOG" || true
    exit 1
  fi
  sleep 1
done

cat <<EOF

✔ השרת רץ על פורט $PORT

לפתיחת הנגן בדפדפן:
  1. בסרגל הכלים של Cloud Shell לחץ על Web Preview (אייקון החלון)
  2. בחר Configure, הזן פורט $PORT
  3. לחץ Open and browse

איפה שמים סרטים:
  • כפתור ההעלאה (Upload) בסרגל Cloud Shell מעלה ל-\$HOME — העבר ל-\$HOME/Videos
  • או דרך Storage browser לתיקיית clouddrive/Videos (נשמר באחסון Azure)
  השרת סורק את שתי התיקיות ומסמן מאיפה כל סרט.

שים לב: Cloud Shell מתנתק אחרי כ-20 דקות חוסר פעילות והשרת נעצר.
הקבצים נשארים — פשוט הרץ שוב:  bash ~/cloudshell-video/restart.sh
EOF
