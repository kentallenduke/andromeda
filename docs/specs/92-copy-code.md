# 92. Copy code from notifications

User request 2026-11-28: "For emails and text messages from Phone Link/desktop apps, how feasible would it be to use
on-device AI or some method to put a chip in a notification that has the authentication code, just like on Android?"
Then: "Go ahead and write spec 91" (91 was taken by the taskbar icon motion spec, so this is 92).

Precedent: Android finds one-time codes in notifications (Android System Intelligence's text classifier, and since
Android 15 an OTP check in the platform that decides which notifications are "sensitive") and SystemUI shows a
**Copy** action. We do the same with rules, no model: a keyword that says "this is a code" plus one code-shaped token
covers the sign-in texts and emails people actually get. A wrong chip is worse than no chip, so every unclear case
gives no chip.

## Behavior

1. **Which notifications.** Every notification in `Main.messageTray` sources: desktop apps (freedesktop and
   `org.gtk.Notifications`: mail clients, browsers' web notifications, chat apps) and Phone Link's mirrored phone
   notifications (`org.gnome.Andromeda.Phone`, ids `<deviceId>|<remoteId>`). Skipped:
   - Andromeda's own notifications other than mirrored phone ones: Phone Link pairing (`|pair-request`, its
     "Verification key" isn't a sign-in code), calls (`|call`), Swoop Share, setup, guards, drive health, etc.;
   - Shell's own sources (no app) and window attention sources (`source.metaWindow`);
   - notifications with progress content (`notification.andromedaContent?.progress != null`), which update often;
   - any notification while the session is locked (the feature runs in `user` mode only, see 7).
2. **Finding the code.** Run `findCode(title, body)` (`lib/copyCode.js`, rules below) on the title and body. When it
   returns a code, the notification gets the chip; when it returns `null`, it gets none.
3. **The chip.** A notification action with label `Copy <code>` (for example "Copy 482913"), styled as the card's
   primary action (`action.andromedaPrimary = true`), accessible name "Copy code <code>"
   (`action.andromedaAccessibleName`). It goes **first**, before the app's own buttons. It shows wherever the
   card's actions show today (tray cards; banners once expanded, the current rule in `_syncCardActions`).
   - Shell 51 lays out at most three buttons. When the app already sent three, the chip gets its own row above them.
     Move `addOverflowButton` out of `features/lowSpaceAction.js` into `lib/notificationOverflow.js`, give it a
     `position: 'start' | 'end'` option, and use it from both features (low-space keeps `'end'`).
4. **Clicking the chip.**
   - Call `ignoreNextCopy(code)` from `features/clipboard.js` first (the code stays out of clipboard history and
     pins), then `St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, code)`.
   - Show the stock OSD on the monitor with the pointer: `edit-copy-symbolic` and "Code copied" (no level). Use
     whatever `Main.osdWindowManager` call `features/osd.js` already wraps for that (spec 04 styles it).
   - Then the notification closes the way any action closes it (stock: destroyed unless resident). Phone
     notifications are then dismissed on the phone too, like a swipe. That's what Android does after Copy.
   - **Clear after 60 s.** 60 s later, if the clipboard still holds exactly that code (`get_text` callback compares
     it), set it to an empty string. A newer copy is never touched. One pending clear at a time; a new copy replaces
     the timer. `disable()` removes the timer without clearing.
5. **Updates.** Apps replace notifications in place (new body, actions cleared and re-added; Phone Link re-posts
   the same id). On `notify::title`, `notify::body` and `action-removed` for our own action, queue one idle per
   notification (coalesced) that re-runs `findCode`: add the chip, change its label if the code changed, or remove
   it. Removing it uses `notification.removeAction(action)`. A notification's chip is never added twice.
6. **Privacy.** The code, title and body are never logged, sent anywhere or stored: no `console.*` with them, no
   journal lines, no settings. Detection runs in the Shell process on text it already has. Unit-test fixtures are
   made up.
7. **Modes and setting.** User session only (`['user']`). Key `notification-copy-code` (b, default true), row
   "Copy button for codes" with subtitle "Adds a button that copies sign-in codes from texts and emails" in
   Preferences > Notifications (the group that holds the other notification rows). Turning it off removes every
   chip; turning it on scans the notifications already in the tray. Locking disables the feature like any
   `user`-only feature (chips removed); unlocking re-scans.

## Finding the code (`lib/copyCode.js`, no `gi://` imports)

`findCode(title, body)` → string or `null`. Text is the title, a newline and the body, cut to 4096 characters,
NFKC-normalized, with zero-width characters removed. English only in this version (case-insensitive).

1. **Code words.** The text must contain one of: `code`, `passcode`, `verification`, `verify`, `OTP`, `one-time`,
   `one time`, `2FA`, `two-factor`, `two-step`, `2-step`, `PIN`, `security code`, `login`, `log in`, `sign-in`,
   `sign in`, `authentication`, `authenticate`, `confirmation`, `confirm`. Whole words only (`codes`, `coded` also
   match `code`; `barcode`, `zipcode`, `postcode`, `promo code`, `discount code`, `coupon code`, `gift card code`,
   `referral code` don't count as code words). No code word: `null`.
2. **Candidates.** Tokens bounded by start/end, whitespace or punctuation other than `-`:
   - 4–8 digits (`482913`);
   - digits in two or three groups of 3–4 split by one space or `-`, 6–10 digits in all (`482 913`, `482-913`);
     the code is the digits without separators;
   - 6–10 characters of `A–Z` and `0–9`, all uppercase, with at least two digits and at least one letter (`7KQ2M9`);
   - a known prefix `G-` (Google), `FB-` or `WA-` before digits: the code is the digits after the prefix.
3. **Not codes.** Drop a candidate when it is:
   - part of a longer number: next to `/`, `:`, `.` or `,` followed by a digit, `+` before it, or part of a run of
     digit groups with more than 10 digits in all (phone numbers, card numbers, tracking numbers);
   - money or quantity: a currency sign or code (`$ € £ ¥ ₹`, `USD`, `EUR`) right before or after it, or `%`, or a
     unit right after it (`GB MB KB TB km mi kg lb min hrs hours days`);
   - a date or time: a month name or day name within one word of it, `am`/`pm` right after it, or a 4-digit
     number from 1900 to 2099 that has no code word within five words;
   - a reference: within three words after `order`, `tracking`, `invoice`, `ref`, `reference`, `ticket`, `case`,
     `flight`, `seat`, `room`, `account`, `ending in`, `ends in`, `ext`, `extension`, `zip`, `#` (except that `#`
     directly before the same value as another candidate keeps it; Apple's texts end in `#<code>`);
   - a street number: followed by a word ending in `St`, `Ave`, `Rd`, `Blvd`, `Dr`, `Ln`, `Way`.
4. **Choosing.** Equal values count once. One candidate left: return it. Several distinct candidates: return the one
   that comes right after `code is`, `code:`, `passcode is`, `PIN is`, `PIN:`, or right before `is your` / `is the`
   (`482913 is your verification code`); otherwise the one with the fewest words between it and a code word, and
   if two are tied, `null`.
5. **Phone redaction.** Android 15 and later replace OTP notifications for notification-listener apps (KDE Connect
   on the phone) with "Sensitive notification content hidden". That text has no candidate, so it gives `null`; no
   special case is needed.

## Code

- `lib/copyCode.js`: `findCode(title, body)` and the word lists, pure.
- `lib/notificationOverflow.js`: the overflow row moved from `features/lowSpaceAction.js`, with `position`.
- `features/copyCode.js`: `CopyCodeFeature`. `enable()` connects `Main.messageTray` `source-added` and each
  source's `notification-added`, and walks the existing sources; notification signals use
  `connectObject(..., this)`. It keeps `Map(notification → {action, code})` and the idle and clear-timer ids.
  `disable()` removes our action from every notification still alive, disconnects everything and removes every
  GLib source. Register it in `extension.js` with modes `['user']` and the `notification-copy-code` key.
- `schemas/org.gnome.shell.extensions.andromeda.gschema.xml`: `notification-copy-code`. `prefsPages.js`: the row.
  Check with `glib-compile-schemas --strict --dry-run schemas/`.
- `tools/copy-code-test.js`, wired into `tools/run-unit-tests.sh`. At least these cases:
  - code: "482913 is your verification code" → 482913; "Your Google verification code is G-482913" → 482913;
    "Use 4829 as Microsoft account security code" → 4829; "Your Apple Account code is: 482913. Don't share it.
    @apple.com #482913" → 482913; "Your login code: 482 913" → 482913; "Your code is 7KQ2M9" → 7KQ2M9; title "Amazon"
    + body "123-456 is your one-time password" → 123456; "Your PIN is 0420" → 0420;
  - `null`: "Your order #48291375 has shipped"; "Your code is ready, meeting at 12:30"; "Verify your account: call
    +1 555 123 4567"; "Payment of $4,829.00 confirmed"; "Flight UA 4829 confirmed"; "Card ending in 4829 was used to
    log in"; "Sensitive notification content hidden"; "Use promo code SAVE20NOW"; "Code review at 2026-11-28"; "Your
    codes 482913 and 551204" (tie); "Meet at 4829 Main St to confirm".
- `features/lowSpaceAction.js`: import the moved helper; behavior unchanged.
- `tools/probe/coverage.json`: map the new files to a probe step that sends a freedesktop notification (summary
  "Example", body "482913 is your verification code") through the probe's session bus, checks that its message
  shows a first button labeled "Copy 482913", activates it, and checks the clipboard holds `482913` and that
  `getClipboardEntries()` doesn't list it. A second notification with body "Your order #48291375 has shipped" must
  show no such button.

## Out of scope

- Reading SMS from the phone. Spec 60 dropped Messages/SMS (2026-11-14), and it wouldn't get around redaction
  anyway: on Android 17 (`android-17.0.0_r1`, flag `redact_otp_sms_api`), `RECEIVE_SENSITIVE_NOTIFICATIONS`
  (signature|preinstalled|knownSigner|role) also gates SMS-permission apps from reading OTP messages
  (`AppOpsManager.OP_READ_OTP_SMS`). A redacted phone code can only be read on the phone.
- On-device AI and languages other than English. Add word lists per language later if wanted.
- Autofill or typing the code into the focused app.

## Rev 1 (2026-11-28): phone test results, hidden codes, web email

User: "revise spec 92 and keep the exception on. Do the same for email web apps on the desktop."

**What we measured** (user's Pixel 11 Pro, Android 17, build DP11.261030.003, KDE Connect 1.37.3):
- A code text in Google Messages gets Android's sensitive-content flag (`dumpsys notification`
  `SensitiveContent=true`), and KDE Connect's `RECEIVE_SENSITIVE_NOTIFICATIONS` app op was `ignore`: the
  phone sends Phone Link "Sensitive notification content hidden" instead of the text.
- After `adb shell appops set org.kde.kdeconnect_tp RECEIVE_SENSITIVE_NOTIFICATIONS allow`, the same kind of text
  arrived whole ("Your Example verification code is 482313. Don't share it.", with Messages' own Mark as read,
  Remind 1 hr and Reply buttons). The user keeps that exception on.
- Android 17 grants the permission only to role holders: `COMPANION_DEVICE_COMPUTER` and `..._APP_STREAMING`
  (system only), `..._WATCH` and `..._GLASSES` (any app, through companion pairing as that kind of device), `HOME`,
  `SYSTEM_UI` and notification intelligence (`PermissionController/res/xml/roles.xml`, android-17.0.0_r1). None of
  them fits Phone Link honestly, and ADB can't be a setup step (user: "forcing users to enter ADB debugging is not a
  feasible option if I plan on shipping this"). So phone codes work only where the phone sends the text.

**Changes to Behavior:**

1. **Phone texts stay a source.** No phone-specific detection: when the text arrives (Android 14 and older, or the
   exception), `findCode` sees it like any other notification. The three-button case in the user's screenshot is
   the overflow row from Behavior 3: "Copy 482313" sits on its own row above Mark as read / Remind 1 hr / Reply.
2. **A hidden code says so.** In `features/phone/notifications.js`, where the phone card's body is set (spec 39 I-3),
   a body that is exactly "Sensitive notification content hidden" (trimmed, case-insensitive; the phone's English
   string, other phone languages show as sent) is shown as "Code hidden by your phone. Open it on your phone."
   The title (the sender) is unchanged. No chip, no other change.
3. **Web email and other browser notifications.** Gmail, Outlook, Proton, Yahoo and any other site, in a browser
   tab or as an installed web app (Brave, Chrome, Chromium, Edge, Firefox; native or Flatpak), reach the Shell as
   ordinary freedesktop or portal notifications and are covered by Behavior 1 with no per-site code. Before
   `findCode` runs, `lib/copyCode.js` `notificationText(title, body)` cleans the text:
   - remove markup tags (`<b>`, `<i>`, `<u>`, `<a …>`, `<img …>`) and decode `&amp; &lt; &gt; &quot; &apos;` and
     numeric entities;
   - drop a line that is only a site name or URL (Chromium puts the site's origin on its own line, e.g.
     `mail.google.com`), so the site's name never counts as words near a code;
   - keep the subject and the preview (snippet) lines: web email codes are usually in one of them.
   A code that's only deeper in the email body than the site's preview isn't in the notification; nothing can find
   it, and that's accepted.
   The measured shape of a Brave + Gmail notification goes below once the user's test lands.

**Code and tests:**
- `lib/copyCode.js`: `notificationText(title, body)`; `findCode` calls it.
- `tools/copy-code-test.js` adds: a Chromium-shaped body ("mail.google.com\nAndromeda test code\nYour Example
  verification code is 482913.") → 482913; markup and entities (`<b>482913</b> is your code`, `Your code&#58; 482913`)
  → 482913; a site line with digits (`mail2.example.com`) doesn't count as a candidate; the phone placeholder → `null`.
- The phone card test in the existing phone notification tests covers the "Code hidden by your phone" body.
- `README.md`, Phone Link section: one short paragraph for people who want phone codes on Android 15 or later:
  their phone hides sign-in codes from KDE Connect; they can allow it with the `adb … appops set … allow` command
  above (USB debugging needed once), which lets KDE Connect, and so this computer, read those codes. `ignore` instead
  of `allow` undoes it. Never mention it in setup or in the Shell UI.

## Rev 2 (2026-11-29): lowercase codes after an explicit introducer

User: "The code detection … that finds the code in an email from phone link notifications isn't working … the walmart
notification that has the return code on it. There should be a chip in there that says 'Copy [code]'."

**What we measured.** A Walmart.com return email reached the Shell through Phone Link (Gmail on the phone) with
its whole text. The code sat on its own line as `Return Code: ` followed by eight lowercase letters and digits
(shape `0000aaaa`), below an `Order number:` line, a price and a date. `findCode` returned `null`: the code word
and the `Code:` introducer matched, but Behavior 2 only takes letter-and-digit codes in uppercase. The same body
with the code uppercased gave the code.

**Changes to Behavior:**

1. **Case-sensitive codes.** Step 2 gains a candidate kind: 6–10 characters of `A–Z`, `a–z` and `0–9`, with at
   least one letter and at least two digits, that has at least one lowercase letter. It counts **only** when it
   comes right after an explicit introducer from step 4 (`code is`, `code:`, `passcode is`, `PIN is`, `PIN:`,
   `security code is`, `security code:`; any words before the code word are allowed, so `Return Code:` and `Your
   login code is` both qualify) or right before `is your` / `is the`. Anywhere else, it isn't a candidate at all
   (it doesn't make a tie and doesn't change which other candidate wins). All-uppercase letter-and-digit codes
   keep the Rev 0 rule unchanged.
2. **Copy as written.** The chip label and the copied text keep the code's case (`Copy 0919aegp`; never
   uppercased). Such codes are often case-sensitive.
3. Step 3 (not codes) and step 4 (choosing) apply to these candidates as to any other. A promo, discount,
   coupon, gift card or referral code never introduces one (`Promo code: save20now` → `null`).
4. **Promo codes are never candidates** (any kind, uppercase and digits too). Drop a candidate, before choosing,
   when a promo phrase (the step 1 list: `promo code`, `discount code`, `coupon code`, `gift card code`,
   `referral code`, also with `codes`) comes right before it with only `:`, `is` or spaces between, or when it is
   followed by `is your` / `is the` and the next code word after it, counting promo phrases, is a promo phrase.
   So `save20now is your promo code. Confirm at checkout.` → `null`, and `SAVE20NOW is your promo code. Your
   sign-in code is 482913.` → 482913 (the promo code no longer ties with the real one).
5. **Quotes.** A candidate in matching quotes (`"…"`, `'…'`, `“…”`, `‘…’`) is read as if the quotes weren't
   there for the introducer, `is your` / `is the` and promo checks; the copied value never includes them. So
   `Your login code is "a7Bq92"` → `a7Bq92` and `Promo code: "SAVE20NOW". Confirm at checkout.` → `null`.
6. **Long numbers start and end at a token edge.** The step 3 "run of digit groups with more than 10 digits" never
   starts or ends inside a token that has letters: `Return Code: ab12345678 123 items available` → `ab12345678`
   (and the same with `AB12345678`).

**Code and tests:**
- `lib/copyCode.js` only; `features/copyCode.js` needs no change. Keep it pure and in the file's idiom.
- `tools/copy-code-test.js` adds (all text made up; never paste a real email into the repo):
  - code: a Walmart-shaped return body (title "Walmart.com"; body lines "Drop off your return in-store by Tue,
    Dec 29", "Return Initiated: [Example Jeans]", a line of `U+200C` + space pairs, "Order number:
    2000000-12345678", "Show the return barcode on your phone.", "Return Code: 4821kqzm", "1 item to return",
    "Paypal", "$19.99") → `4821kqzm`; "Your login code is a7Bq92" → `a7Bq92`; "x9k2m4 is your verification code"
    → `x9k2m4`; "Your code: 7KQ2M9" still → `7KQ2M9`;
  - `null`: "Use code a1b2c3 at checkout" (no introducer); "Promo code: save20now"; "Your code is ready, file
    report2026v1 attached" (not right after the introducer); "Verify with mp3player42" (no introducer).
  - with the existing cases: "Your code is 482913, ref ab12cd34" still → 482913 (the lowercase token has no
    introducer, so no tie).
  - promo (item 4): "save20now is your promo code. Confirm at checkout." → `null`; "Promo code: save20now is your
    discount code. Confirm at checkout." → `null`; "save20now is your promo code. Your sign-in code is 482913." →
    482913; "SAVE20NOW is your promo code. Your sign-in code is 482913." → 482913; "Promo code: SAVE20NOW. Your
    sign-in code is 482913." → 482913; title "Your sign-in code is 482913" + body "Promo code: save20now is your
    discount code." → 482913.
  - quotes and long numbers (items 5–6): `Your login code is "a7Bq92"` → a7Bq92; `Your code is “a7Bq92”.` → a7Bq92;
    `Promo code: "SAVE20NOW". Confirm at checkout.` → `null`; `Your code is "482913"` still → 482913; `Return Code:
    ab12345678 123 items available` → ab12345678; `Return Code: AB12345678 123 items available` → AB12345678.

## Rev 3 (2026-12-31): copy codes automatically, and better phone steps

User, about GitHub issue #16 and Velquo's auto-copy: "the automatic copying and better phone instructions would be nice to have". This
lifts the feature freeze for exactly this.

1. **Key** `notification-auto-copy-code` (b, default false), row `Copy codes automatically` under `Copy button for codes`,
   insensitive while that one is off. Off by default because it replaces what the user copied last.
2. **When.** A notification arrives, or changes, with a code `findCode` accepts. It copies exactly as the button does: out of clipboard
   history, the "Code copied" message, and cleared after 60 s. The notification and its button stay.
3. **Never:**
   - codes already in the tray when the feature starts, as after unlocking;
   - phone notifications with low urgency. The daemon gives that to the older ones a phone sends again when it reconnects (spec 60, 1B notes);
   - the same code again within 10 minutes (`RecentCodes` in `lib/copyCode.js`).
4. **Known limits.** Phone Link's Silent switch also sets low urgency, so nothing is copied by itself while it's on. A phone app whose
   notifications are silent on the phone isn't copied either. What was on the clipboard before isn't put back.
5. **docs/install.md** has the phone steps one by one. The OnePlus, Oppo and Realme setting, and turning USB debugging off afterwards, come
   from Velquo's guide (github.com/vsnthdev/Velquo, docs/sensitive-notifications.md) and weren't tested here.

## Rev 4 (2027-01-01): app-read texts, Indian bank texts, and the phone's own Copy button

GitHub issue #18. jitunayak got a card with a "Copy OTP" button that "didn't copy to the clipboard", and no button at all for
`<#> 4046  is your One Time Password (OTP) for Lenskart. OTP is valid for 15 mins. kYp4fg8LQfy`.

**Causes.**
- `<#>` starts a text that an Android app reads by itself (SMS Retriever). Step 3 read its `#` as a reference mark and dropped the code.
  The code then also didn't count as one for notification history (spec 165).
- Our button always names the code ("Copy 4046"). "Copy OTP" is most likely the phone app's own button: KDE Connect mirrors those, and a press
  runs on the phone, so the code is copied there and never here. Google Messages has the same kind of button, `Copy "4046"`.
- Trying more texts found wrong codes: "OTP for txn of INR 5000 … is 482913" gave 5000, and "OTP to login to A/c XX1234 is 482913" gave XX1234.

**Changes to Behavior:**

1. **App-read texts.** `<#>` and `[#]` are removed before the code is looked for. In a text that had one, the app's 11-character signature
   (letters, digits, `+`, `/`) at the very end is removed too.
2. **Money.** `INR`, `GBP`, `Rs` and `Rs.` count like `USD`, before and after a number.
3. **Masked accounts.** Two or more `X` followed only by digits (`XX1234`) is never a code.
4. **The phone's own Copy button copies here.** On a mirrored phone notification, pressing an action whose label is `Copy`, `Copy OTP`,
   `Copy code` or similar copies the code found in the text. A label that holds the code itself (`Copy "4046"`, `Copy OTP 4046`) copies that,
   also when the text has none. A 9 or 10 digit number in a label is a phone number, unless the text has it as its code.
   It copies exactly as our button does, then the card goes away as after any button. The press isn't sent to the phone: a phone that shares
   its clipboard would send the code back as ordinary text, into clipboard history and past the 60 s clear.
   With no code to copy (`Copy link`, or a hidden text), the press goes to the phone as before.
5. Our button still shows next to the phone's own.
6. **Sender numbers.** US companies text from a 5 or 6 digit number, and it's the notification's title. A title that is only such a number
   is never a code. Before, "Login from a new device" from 72000 gave "Copy 72000". A notification whose title is only the code gets no button,
   but still counts as one with a code for notification history.
7. **`ending in`** covers only the number right after it, so "card ending in 1234 is 482913" gives 482913.

**Known limit.** With "Copy button for codes" off, the phone's own button works on the phone only.
"OTP for order 77331 is 482913" still gets no button: step 3 drops both numbers for the word "order".
