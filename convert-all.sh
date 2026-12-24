#!/usr/bin/env bash
# convert-all.sh — המרה מרוכזת של כל הסרטים שהדפדפן לא יודע לנגן ישירות.
#
# איך הסקריפט יודע מה נתמך? הוא בודק כל קובץ עם ffprobe (קודק וידאו
# וקודק אודיו בפועל, לא רק סיומת), באותם כללים בדיוק כמו הנגן
# (decideDirect ב-server.js):
#   .mp4/.m4v/.mov : נתמך רק h264 + aac/mp3/ללא אודיו
#   .webm          : נתמך רק vp8/vp9 + opus/vorbis/ללא אודיו
#   .ogv           : נתמך רק theora + vorbis/opus/ללא אודיו
#   כל השאר (hevc, av1, mkv, avi...) מומר ל-MP4 עם h264/aac.
# חריג מהיר: h264 + aac/mp3 במכולה אחרת (למשל mkv) לא צריך קידוד
# מחדש — רק אריזה מחדש (remux, -c copy) ל-MP4, עניין של שניות.
# שים לב ל-HEVC: הסקריפט לא יכול לדעת אם הדפדפן שלך תומך ב-HEVC,
# לכן הוא ממיר קבצי HEVC. לפני שממירים פרק HEVC ארוך, שווה לנסות
# בנגן את כפתור "נגן ישיר (HEVC)" — הרבה דפדפנים מנגנים בלי המרה.
#
# שימוש:
#   bash convert-all.sh [--dry-run] [--replace] [--fast] [תיקייה]
#   --dry-run  רק להדפיס החלטות, בלי להמיר
#   --replace  אחרי המרה מוצלחת: הקובץ המומר הופך ל-<שם>.mp4 והמקור נמחק
#              (ברירת מחדל: המקור נשמר, נוצר <שם>.converted.mp4 לידו)
#   --fast     המרה מהירה בהרבה (ultrafast, עד 854x480) במחיר איכות
#              נמוכה יותר וקובץ גדול יותר — טוב לפרקים ארוכים על CPU חלש
# ברירת מחדל: preset superfast, crf 23, עד 1280x720; אודיו AAC מועתק
# כמו שהוא בלי קידוד מחדש.
#   בלי תיקייה: סורק את ~/Videos ואת ~/clouddrive/Videos (אם קיימת)
set -uo pipefail

DRY_RUN=0
REPLACE=0
FAST=0
SCAN_DIR=""
# הגדרות המרה (ברירת מחדל מהירה; --fast מהיר עוד יותר)
PRESET="superfast"
CRF=23
MAX_W=1280
MAX_H=720

usage() {
  echo "שימוש: bash convert-all.sh [--dry-run] [--replace] [--fast] [תיקייה]"
  echo "  --dry-run  רק להדפיס מה נתמך ומה יומר, בלי להמיר"
  echo "  --replace  להחליף את המקור בקובץ המומר (<שם>.mp4) ולמחוק את המקור"
  echo "  --fast     המרה מהירה בהרבה: preset ultrafast, עד 854x480, crf 26."
  echo "             המחיר: איכות תמונה נמוכה יותר וקובץ גדול יותר."
  echo "             מתאים לפרקים ארוכים כשמחכים להמרה על CPU חלש."
  echo "  בלי --fast: preset superfast, עד 1280x720, crf 23 (איכות טובה יותר)."
  echo "  בשני המצבים אודיו AAC מועתק כמו שהוא, בלי קידוד מחדש."
  echo "  קבצי h264+aac/mp3 במכולה אחרת (למשל mkv) רק נארזים מחדש ל-MP4"
  echo "  בלי קידוד מחדש (remux) — שניות במקום דקות."
  echo "  HEVC מומר כאן, אבל אולי הדפדפן שלך מנגן אותו ישירות: נסה קודם"
  echo "  את כפתור 'נגן ישיר (HEVC)' בנגן לפני המרה ארוכה."
  echo "  בלי תיקייה: סורק ~/Videos ו-~/clouddrive/Videos"
}

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --replace) REPLACE=1 ;;
    --fast) FAST=1 ;;
    -h|--help) usage; exit 0 ;;
    --*) echo "❌ אפשרות לא מוכרת: $arg" >&2; usage >&2; exit 2 ;;
    *)
      if [ -n "$SCAN_DIR" ]; then
        echo "❌ אפשר לציין רק תיקייה אחת" >&2; usage >&2; exit 2
      fi
      SCAN_DIR="$arg"
      ;;
  esac
done

if [ "$FAST" -eq 1 ]; then
  PRESET="ultrafast"
  CRF=26
  MAX_W=854
  MAX_H=480
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="$HOME/.local/bin:$PATH"

have_tools() {
  command -v ffmpeg >/dev/null 2>&1 && command -v ffprobe >/dev/null 2>&1 \
    && ffmpeg -version >/dev/null 2>&1 && ffprobe -version >/dev/null 2>&1
}

if ! have_tools; then
  if [ -f "$SCRIPT_DIR/install-ffmpeg.sh" ]; then
    echo "FFmpeg חסר — מתקין בלי sudo לתוך ~/.local ..."
    bash "$SCRIPT_DIR/install-ffmpeg.sh" || true
  fi
fi
if ! have_tools; then
  echo "❌ לא נמצא FFmpeg/ffprobe (גם לא ב-~/.local/bin)." >&2
  echo "   הרץ קודם: bash \"$SCRIPT_DIR/install-ffmpeg.sh\"" >&2
  exit 1
fi

# --- תיקיות לסריקה ---
ROOTS=()
if [ -n "$SCAN_DIR" ]; then
  if [ ! -d "$SCAN_DIR" ]; then
    echo "❌ התיקייה לא קיימת: $SCAN_DIR" >&2
    exit 2
  fi
  ROOTS=("$SCAN_DIR")
else
  [ -d "$HOME/Videos" ] && ROOTS+=("$HOME/Videos")
  [ -d "$HOME/clouddrive/Videos" ] && ROOTS+=("$HOME/clouddrive/Videos")
  if [ "${#ROOTS[@]}" -eq 0 ]; then
    echo "❌ לא נמצאו תיקיות סרטים (~/Videos או ~/clouddrive/Videos)." >&2
    echo "   צור תיקייה ושם בה סרטים, או ציין תיקייה: bash convert-all.sh /path/to/videos" >&2
    exit 2
  fi
fi

echo "🎬 convert-all: סורק ${ROOTS[*]}"
[ "$DRY_RUN" -eq 1 ] && echo "👀 מצב --dry-run: מדפיס החלטות בלבד, לא ממיר כלום."
[ "$REPLACE" -eq 1 ] && echo "⚠️  מצב --replace: אחרי המרה מוצלחת המקור יימחק."
if [ "$FAST" -eq 1 ]; then
  echo "🚀 מצב --fast: ultrafast, עד ${MAX_W}x${MAX_H}, crf $CRF (מהיר, איכות נמוכה יותר)."
else
  echo "⚙️  הגדרות: preset $PRESET, עד ${MAX_W}x${MAX_H}, crf $CRF."
fi

# אותם כללים כמו decideDirect ב-server.js. $1=סיומת עם נקודה (קטנה),
# $2=קודק וידאו, $3=קודק אודיו (ריק = אין אודיו).
is_supported() {
  local ext="$1" v="$2" a="$3"
  case "$ext" in
    .mp4|.m4v|.mov)
      [ "$v" = "h264" ] && { [ -z "$a" ] || [ "$a" = "aac" ] || [ "$a" = "mp3" ]; } ;;
    .webm)
      { [ "$v" = "vp8" ] || [ "$v" = "vp9" ]; } && { [ -z "$a" ] || [ "$a" = "opus" ] || [ "$a" = "vorbis" ]; } ;;
    .ogv)
      [ "$v" = "theora" ] && { [ -z "$a" ] || [ "$a" = "vorbis" ] || [ "$a" = "opus" ]; } ;;
    *)
      return 1 ;;
  esac
}

# אריזה מחדש בלי קידוד: הווידאו/אודיו כבר מתאימים לדפדפן, רק המכולה לא.
is_remuxable() { # $1=ext $2=vcodec $3=acodec
  local ext="$1" v="$2" a="$3"
  [ "$v" = "h264" ] || return 1
  { [ -z "$a" ] || [ "$a" = "aac" ] || [ "$a" = "mp3" ]; } || return 1
  case "$ext" in
    .mp4|.m4v|.mov) return 1 ;; # כבר מכולה נתמכת (היה נתפס כנתמך)
    *) return 0 ;;
  esac
}

probe_codec() { # $1=file $2=stream selector (v:0 / a:0)
  ffprobe -v error -select_streams "$2" -show_entries stream=codec_name \
    -of csv=p=0 -- "$1" 2>/dev/null | head -1 | tr -d '[:space:]'
}

supported=0
converted=0
remuxed=0
skipped_existing=0
skipped_converted=0
failed=0

convert_one() { # $1=source $2=output $3=duration-or-empty $4=audio-codec-or-empty
  local src="$1" out="$2" duration="$3" acodec="${4:-}"
  # אודיו AAC כבר מתאים לדפדפן — מעתיקים כמו שהוא, בלי קידוד מחדש.
  local audio_args=(-c:a aac -b:a 128k -ac 2)
  if [ "$acodec" = "aac" ]; then
    audio_args=(-c:a copy)
  fi
  local tmp="${out%.mp4}.part.$$.mp4"
  local errlog
  errlog="$(mktemp)"
  local start=$SECONDS
  local last_pct=-1
  ffmpeg -hide_banner -nostdin -y -i "$src" \
    -map 0:v:0 -map 0:a:0? \
    -vf "scale='min($MAX_W,iw)':'min($MAX_H,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p" \
    -c:v libx264 -preset "$PRESET" -crf "$CRF" \
    "${audio_args[@]}" \
    -movflags +faststart \
    -progress pipe:1 -nostats \
    -f mp4 "$tmp" 2>"$errlog" | while IFS= read -r line; do
      case "$line" in
        out_time_ms=*)
          if [ -n "$duration" ]; then
            local ms="${line#out_time_ms=}"
            case "$ms" in ''|*[!0-9]*) ms=0 ;; esac
            local pct=$(( ms / 10000 / ${duration%.*} ))
            [ "$pct" -gt 99 ] && pct=99
            if [ "$pct" -ne "$last_pct" ]; then
              last_pct=$pct
              printf '\r   ⏳ %s%%' "$pct"
            fi
          fi
          ;;
      esac
    done
  local status=${PIPESTATUS[0]}
  printf '\r'
  if [ "$status" -eq 0 ] && [ -f "$tmp" ]; then
    mv -- "$tmp" "$out"
    rm -f "$errlog"
    echo "   ✔ הומר תוך $((SECONDS - start)) שניות → $(basename -- "$out")"
    return 0
  fi
  rm -f -- "$tmp"
  echo "   ❌ ההמרה נכשלה (ffmpeg יצא עם קוד $status):"
  tail -3 "$errlog" | sed 's/^/      /'
  rm -f "$errlog"
  return 1
}

remux_one() { # $1=source $2=output — אריזה מחדש בלי קידוד מחדש
  local src="$1" out="$2"
  local tmp="${out%.mp4}.part.$$.mp4"
  local errlog
  errlog="$(mktemp)"
  local start=$SECONDS
  if ffmpeg -hide_banner -nostdin -y -i "$src" \
      -map 0:v:0 -map 0:a:0? -c copy \
      -movflags +faststart -f mp4 "$tmp" 2>"$errlog"; then
    mv -- "$tmp" "$out"
    rm -f "$errlog"
    echo "   ✔ נארז מחדש תוך $((SECONDS - start)) שניות → $(basename -- "$out")"
    return 0
  fi
  local status=$?
  rm -f -- "$tmp"
  echo "   ❌ האריזה מחדש נכשלה (ffmpeg יצא עם קוד $status):"
  tail -3 "$errlog" | sed 's/^/      /'
  rm -f "$errlog"
  return 1
}

# איסוף קבצים (בטוח לשמות עם רווחים/אימוג'י/סוגריים)
FILES=()
for root in "${ROOTS[@]}"; do
  while IFS= read -r -d '' f; do
    FILES+=("$f")
  done < <(find "$root" -type f \( \
      -iname '*.mp4' -o -iname '*.m4v' -o -iname '*.mov' -o -iname '*.webm' \
      -o -iname '*.ogv' -o -iname '*.mkv' -o -iname '*.avi' -o -iname '*.wmv' \
      -o -iname '*.flv' -o -iname '*.ts' -o -iname '*.m2ts' -o -iname '*.mpg' \
      -o -iname '*.mpeg' \) -print0 | sort -z)
done

if [ "${#FILES[@]}" -eq 0 ]; then
  echo "לא נמצאו קבצי וידאו בתיקיות שנסרקו."
fi

for src in "${FILES[@]}"; do
  name="$(basename -- "$src")"
  dir="$(dirname -- "$src")"
  lower_name="$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]')"

  case "$lower_name" in
    *.converted.mp4)
      echo "⏭️  כבר קובץ מומר, מדלג: $name"
      skipped_converted=$((skipped_converted + 1))
      continue
      ;;
  esac

  ext=".${lower_name##*.}"
  base="${name%.*}"

  vcodec="$(probe_codec "$src" v:0)"
  if [ -z "$vcodec" ]; then
    echo "❌ ffprobe לא הצליח לקרוא, מדלג (לא מנחש): $name"
    failed=$((failed + 1))
    continue
  fi
  acodec="$(probe_codec "$src" a:0)"
  codecs="$vcodec/${acodec:-ללא-אודיו}"

  if is_supported "$ext" "$vcodec" "$acodec"; then
    echo "✔ נתמך, מדלג: $name ($codecs)"
    supported=$((supported + 1))
    continue
  fi

  if [ "$REPLACE" -eq 1 ]; then
    out="$dir/$base.mp4"
  else
    out="$dir/$base.converted.mp4"
  fi

  if [ -e "$out" ] && [ "$out" != "$src" ]; then
    echo "⏭️  כבר קיים קובץ מומר, מדלג: $name ($codecs) → $(basename -- "$out")"
    skipped_existing=$((skipped_existing + 1))
    continue
  fi

  if is_remuxable "$ext" "$vcodec" "$acodec"; then
    action=remux
  else
    action=convert
  fi

  if [ "$DRY_RUN" -eq 1 ]; then
    if [ "$action" = "remux" ]; then
      echo "📦 ייארז מחדש בלי המרה: $name ($codecs) → $(basename -- "$out")"
      remuxed=$((remuxed + 1))
    else
      echo "🔄 יומר: $name ($codecs) → $(basename -- "$out")"
      converted=$((converted + 1))
    fi
    continue
  fi

  if [ "$action" = "remux" ]; then
    echo "📦 אריזה מחדש בלי המרה: $name ($codecs) → $(basename -- "$out")"
    if remux_one "$src" "$out"; then
      remuxed=$((remuxed + 1))
      if [ "$REPLACE" -eq 1 ] && [ "$out" != "$src" ]; then
        rm -f -- "$src"
        echo "   🗑️  המקור נמחק (--replace): $name"
      fi
    else
      failed=$((failed + 1))
    fi
    continue
  fi

  echo "🔄 ממיר: $name ($codecs) → $(basename -- "$out")"
  duration="$(ffprobe -v error -show_entries format=duration -of csv=p=0 -- "$src" 2>/dev/null | head -1)"
  case "$duration" in ''|*[!0-9.]*) duration="" ;; esac
  if [ -n "$duration" ] && [ "${duration%.*}" -eq 0 ] 2>/dev/null; then
    duration=""
  fi

  if convert_one "$src" "$out" "$duration" "$acodec"; then
    converted=$((converted + 1))
    if [ "$REPLACE" -eq 1 ] && [ "$out" != "$src" ]; then
      rm -f -- "$src"
      echo "   🗑️  המקור נמחק (--replace): $name"
    fi
  else
    failed=$((failed + 1))
  fi
done

echo ""
echo "📊 סיכום:"
echo "   ✔ נתמכים (דולגו): $supported"
if [ "$DRY_RUN" -eq 1 ]; then
  echo "   📦 ייארזו מחדש בלי המרה: $remuxed"
  echo "   🔄 יומרו: $converted"
else
  echo "   📦 נארזו מחדש בלי המרה: $remuxed"
  echo "   🔄 הומרו: $converted"
fi
echo "   ⏭️  דולגו כי כבר קיים קובץ מומר: $skipped_existing"
echo "   ⏭️  דולגו כי הם עצמם קבצים מומרים: $skipped_converted"
echo "   ❌ נכשלו: $failed"

[ "$failed" -eq 0 ]
