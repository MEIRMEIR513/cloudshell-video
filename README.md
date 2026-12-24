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
- **קובץ לא תואם** (למשל WebM עם AV1/Opus, MKV, AVI): לחץ **▶ נגן + המרה במקביל**. ההמרה ל־MP4 מקוטע (H.264/AAC, עד 720p) מתחילה מיד, והניגון מתחיל תוך שניות מהקובץ שעדיין נכתב, בזמן שההמרה ממשיכה ברקע עם פס התקדמות. בסיום הקובץ נשמר במטמון ב־`~/.cache/cloudshell-video`, ובפעם הבאה מתנגן מיד. אפשר גם **המרה בלבד** בלי ניגון.
  - בזמן ההמרה הקפיצה בציר הזמן מוגבלת (אפשר לצפות מההתחלה וקדימה ככל שההמרה התקדמה); אחרי שההמרה מסתיימת ונשמרת במטמון, יש קפיצה חופשית מלאה.
- כתוביות: קובץ־אח באותו שם עם סיומת `.vtt` או `.srt` (מומר אוטומטית).
- חיפוש, מיון (שם/תאריך/גודל), סרט הבא/קודם, מהירות ניגון, המשך מאותה נקודה.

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

Video player for Azure Cloud Shell: serves your video files to the browser through Web Preview (port 8099). Browser-compatible files stream directly with HTTP Range seeking; incompatible files (AV1 WebM, MKV, AVI…) transcode once with FFmpeg to a cached fragmented H.264/AAC MP4; playback starts within seconds from the growing file while conversion continues in the background, with full seeking once cached. Scans `~/clouddrive/Videos` and `~/Videos`. No sudo, no npm dependencies, Node 18+. Run `bash restart.sh` in Cloud Shell, then Web Preview → Configure → 8099 → Open and browse. Session recycles after ~20 min idle; rerun `restart.sh`.
