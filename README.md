# CloudShell Video 🎬

נגן סרטים שרץ **בתוך Azure Cloud Shell** ומזרים את קובץ הווידאו עצמו לדפדפן שלך (HTML5), דרך Web Preview.

## התקנה בפקודה אחת (Cloud Shell)

```bash
git clone https://github.com/MEIRMEIR513/cloudshell-video.git ~/cloudshell-video
bash ~/cloudshell-video/restart.sh
```

הסקריפט מוריד/מעדכן את הריפו, מתקין FFmpeg **בלי sudo** אם חסר (לתוך `~/.local`), יוצר תיקיות סרטים, מפעיל את השרת ברקע על פורט **8099**, ומדפיס הוראות.

## פתיחת הנגן — Web Preview

1. בסרגל הכלים של Cloud Shell לחץ על **Web Preview**
2. בחר **Configure** והזן פורט **8099** (שים לב: פורט 8080 חסום ב־Web Preview)
3. לחץ **Open and browse**

הגישה עוברת דרך הפרוקסי המאומת של Azure — רק מי שמחובר לחשבון שלך יכול לפתוח.

## איפה שמים סרטים, ומה נשמר

Cloud Shell הוא קונטיינר זמני: הוא מתאפס אחרי כ־**20 דקות חוסר פעילות**, והשרת נעצר. קבצים נשמרים רק ב־`$HOME` (דיסק של 5GB) וב־`~/clouddrive` (שיתוף Azure Files). השרת סורק את שתי התיקיות ומסמן מאיפה כל סרט:

| תיקייה | איך מעלים | נשמר? |
|---|---|---|
| `~/Videos` | כפתור **Upload** בסרגל Cloud Shell (מעלה ל־`$HOME`, משם מעבירים ל־`Videos`) | כן, בתוך 5GB של `$HOME` |
| `~/clouddrive/Videos` | דרך **Storage browser** בפורטל Azure, או גרירה לשיתוף | כן, באחסון Azure Files |

אחרי ניתוק: פשוט הרץ שוב `bash ~/cloudshell-video/restart.sh`.

## איך הניגון עובד

- **קובץ תואם דפדפן** (למשל MP4 עם H.264+AAC, WebM עם VP9+Opus): מוזרם ישירות עם HTTP Range — קפיצה חופשית בציר הזמן.
- **HEVC / AV1 — אולי בכלל לא צריך המרה!** השרת מסמן HEVC כ"דורש המרה" כי לא כל דפדפן תומך בו, אבל הרבה כן: Edge ו־Safari בדרך כלל, ו־Chrome ב־Windows עם הרחבת ה־HEVC של מערכת ההפעלה / פענוח חומרה. בראש הנגן מופיעה שורה **"תמיכת הדפדפן הזה: HEVC — נתמך ✔ / אולי נתמך / לא ידוע"** (בדיקת `canPlayType`). אם כתוב "נתמך", ליד כל קובץ HEVC (ב־MP4/MOV עם AAC) יופיע כפתור בולט **▶ נגן ישיר (HEVC)** — ניגון מיידי בלי שום המרה, עם קפיצה חופשית וכתוביות. גם אם כתוב "אולי" או "לא ידוע" יופיע כפתור קטן **נסה ניגון ישיר**, כי הבדיקה לא תמיד אמינה ולנסות לא עולה כלום; אם הדפדפן לא יודע לפענח, תופיע הודעה ברורה ואפשר לעבור להמרה. אותו דבר ל־AV1 ב־MP4/WebM.
- **קובץ לא תואם** (למשל WebM עם AV1/Opus, MKV, AVI): לחץ **▶ נגן + המרה במקביל**. ההמרה ל־MP4 מקוטע (H.264/AAC, עד 720p) מתחילה מיד, והניגון מתחיל תוך שניות מהקובץ שעדיין נכתב, בזמן שההמרה ממשיכה ברקע עם פס התקדמות. בסיום הקובץ נשמר במטמון ב־`~/.cache/cloudshell-video`, ובפעם הבאה מתנגן מיד. אפשר גם **המרה בלבד** בלי ניגון.
  - בזמן ההמרה הקפיצה בציר הזמן מוגבלת (אפשר לצפות מההתחלה וקדימה ככל שההמרה התקדמה); אחרי שההמרה מסתיימת ונשמרת במטמון, יש קפיצה חופשית מלאה.
- כתוביות: קובץ־אח באותו שם עם סיומת `.vtt` או `.srt` (מומר אוטומטית).
- חיפוש, מיון (שם/תאריך/גודל), סרט הבא/קודם, מהירות ניגון, המשך מאותה נקודה.

## המרה מרוכזת מראש — convert-all.sh

אם מעדיפים להמיר הכול מראש ופשוט לנגן קבצים נתמכים ישירות (בלי המרה תוך כדי ניגון):

```bash
bash ~/cloudshell-video/convert-all.sh --dry-run   # קודם לראות החלטות בלי להמיר
bash ~/cloudshell-video/convert-all.sh             # להמיר באמת
bash ~/cloudshell-video/convert-all.sh --fast      # המרה מהירה בהרבה (ראו למטה)
```

איך הסקריפט יודע מה נתמך? הוא בודק כל קובץ עם **ffprobe** — קודק הווידאו והאודיו בפועל, לא רק הסיומת — באותם כללים בדיוק כמו הנגן:

| מכולה | נתמך בדפדפן רק אם |
|---|---|
| `.mp4` / `.m4v` / `.mov` | וידאו H.264 ואודיו AAC/MP3/ללא אודיו |
| `.webm` | וידאו VP8/VP9 ואודיו Opus/Vorbis/ללא אודיו |
| `.ogv` | וידאו Theora ואודיו Vorbis/Opus/ללא אודיו |
| כל השאר (HEVC, AV1, MKV, AVI...) | מומר (אבל ראו הערת HEVC למטה) |

- **אריזה מחדש בלי המרה (remux):** קובץ שהווידאו/אודיו שלו כבר מתאימים לדפדפן אבל המכולה לא — למשל MKV עם H.264+AAC — לא מקודד מחדש, אלא רק נארז מחדש ל־MP4 עם `-c copy`. זה לוקח שניות במקום דקות, בלי שום אובדן איכות. בפלט זה מסומן 📦 ונספר בנפרד בסיכום.
- **HEVC:** הסקריפט לא יכול לדעת אם הדפדפן שלך תומך ב־HEVC, לכן הוא ממיר קבצי HEVC כמו כל קובץ לא נתמך. לפני שממירים פרק HEVC ארוך (זה איטי ב־Cloud Shell), נסה קודם בנגן את **▶ נגן ישיר (HEVC)** / **נסה ניגון ישיר** — אם זה עובד, חסכת את כל ההמרה.
- סורק רקורסיבית את `~/Videos` ואת `~/clouddrive/Videos` (אם קיימת), או תיקייה שמציינים כארגומנט.
- קובץ לא נתמך מומר ל־MP4 עם H.264/AAC (עד 720p, בלי הגדלה, preset `superfast`, crf 23) בשם `<שם>.converted.mp4` ליד המקור; המקור נשמר. קובץ שכבר הומר מדולג, ולא דורסים קבצים קיימים.
- אודיו שכבר ב־AAC מועתק כמו שהוא בלי קידוד מחדש — חוסך זמן ושומר על האיכות המקורית. אודיו אחר מקודד ל־AAC 128k סטריאו.
- `--fast`: המרה מהירה בהרבה — preset `ultrafast`, עד 854x480, crf 26. המחיר: איכות תמונה נמוכה יותר וקובץ גדול יותר. מתאים לפרקים ארוכים כשמחכים להמרה על CPU חלש (למשל Cloud Shell).
- `--replace`: אחרי המרה מוצלחת הקובץ המומר הופך ל־`<שם>.mp4` והמקור נמחק (אם המקור כבר `.mp4`, הוא מוחלף במקום).
- לכל קובץ מודפסת החלטה בעברית עם הקודקים שנמצאו, ובסוף סיכום: נתמכים / נארזו מחדש / הומרו / דולגו / נכשלו.
- אם FFmpeg חסר, הסקריפט מריץ את `install-ffmpeg.sh` (בלי sudo).

## אבטחה

- ב־`restart.sh` אימות הטוקן כבוי כברירת מחדל, כי Web Preview כבר מאחורי ההתחברות שלך ל־Azure. להפעלה: `REQUIRE_TOKEN=1 bash restart.sh` (הכתובת עם הטוקן תופיע ב־`server.log`).
- בהרצה ישירה (`./start.sh`) האימות **דלוק** כברירת מחדל עם טוקן אקראי.
- השרת מאזין על `0.0.0.0` כי פרוקסי ה־Web Preview צריך את זה; בקונטיינר של Cloud Shell אין חשיפה ישירה לאינטרנט מלבד הפרוקסי המאומת.
- הגנת path-traversal: רק קבצי וידאו מתוך תיקיות הסרטים.

## משתני סביבה

| משתנה | ברירת מחדל | תיאור |
|---|---|---|
| `PORT` | `8099` | פורט (חייב להיות בטווח של Web Preview, לא 8080) |
| `VIDEO_DIR` | — | תיקיית סרטים יחידה במקום הסריקה הכפולה |
| `CACHE_DIR` | `~/.cache/cloudshell-video` | מטמון המרות |
| `REQUIRE_TOKEN` | דלוק | `0` לכיבוי אימות טוקן |
| `TOKEN` | אקראי | טוקן קבוע |

## English summary

Video player for Azure Cloud Shell: serves your video files to the browser through Web Preview (port 8099). Browser-compatible files stream directly with HTTP Range seeking; HEVC/AV1 files get a direct-play button when the browser claims support (canPlayType check shown in the UI; Edge/Safari/Chrome+OS HEVC extension often decode HEVC with no conversion at all), plus a try-anyway button since detection is unreliable. Other incompatible files (AV1 WebM, MKV, AVI…) transcode once with FFmpeg to a cached fragmented H.264/AAC MP4; playback starts within seconds from the growing file while conversion continues in the background, with full seeking once cached. Scans `~/clouddrive/Videos` and `~/Videos`. No sudo, no npm dependencies, Node 18+. Run `bash restart.sh` in Cloud Shell, then Web Preview → Configure → 8099 → Open and browse. Session recycles after ~20 min idle; rerun `restart.sh`. `convert-all.sh` batch-converts unsupported files (ffprobe codec check), remuxing H.264+AAC/MP3 in other containers (e.g. MKV) with `-c copy` in seconds instead of re-encoding.
