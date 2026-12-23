# Scope of version 1.0

The requirements describe a 4-phase product: about 90 screens, 27 tables and 16 weeks to the first pilot for one
developer. That is too large to build at full depth in one go, so version 1.0 is a **minimized version**: the core
workflow, complete from end to end, instead of a thin layer of every feature.

> scan a tag → inspect offline → sync → report to the building → quote for what failed → approval in the portal → work order

`Done` means built and covered by an automated test or a driven browser check. `Partly` says what is missing.

## Technician app

| Requirement       | State  | Notes                                                                                             |
| ----------------- | ------ | ------------------------------------------------------------------------------------------------- |
| MOB-AUTH-01       | Partly | Email, password and 2FA code. Google and Apple sign-in need developer accounts.                   |
| MOB-AUTH-02, 03   | Partly | Built (biometric lock after 15 minutes, Keychain/Keystore, SQLCipher). Needs a check on a device. |
| MOB-AUTH-04       | Done   | Delete account from the app, plus a public web page.                                              |
| MOB-DAY-01, 02    | Done   | Route list with units due; directions open in the phone's maps app.                               |
| MOB-DAY-03, 04    | Done   | Check-in with time and GPS; the coming week is stored on the device.                              |
| MOB-INSP-01 to 06 | Done   | Camera scanning needs a check on a device; typing a code and picking from the list are tested.    |
| MOB-EQ-01, 03, 04 | Done   | Add, swap and move a unit.                                                                        |
| MOB-DEF-01, 02    | Done   | Deficiency with photo; fix on site with parts.                                                    |
| MOB-SIGN-01 to 03 | Done   | Both signatures offline; report built and emailed after sync, with the license number.            |
| MOB-SYNC-01 to 04 | Done   | Property-tested with several devices and dropped connections.                                     |
| MOB-PLAT-01       | Done   | 48-point targets, high-contrast theme.                                                            |

Deferred: voice notes (MOB-INSP-07), label OCR (MOB-EQ-02), quote line from the phone (MOB-DEF-03), push notifications
(MOB-NOT-01, 02), Bluetooth printing (MOB-PLAT-02), Sentry (MOB-PLAT-03), EAS Update (MOB-PLAT-04).

## Office web app

| Requirement        | State  | Notes                                                                                      |
| ------------------ | ------ | ------------------------------------------------------------------------------------------ |
| WEB-AUTH-01, 02    | Done   | Verified email, TOTP for Owner and Office, set-up checklist.                               |
| WEB-CUST-01 to 03  | Done   | CSV import with column mapping, dry run and an error report. `.xlsx` must be saved as CSV. |
| WEB-EQ-01 to 04    | Done   | Register, history, QR label sheets (Avery 5160 and 5163), bulk edit.                       |
| WEB-RULE-01, 02    | Done   | Copy, edit, assign per customer or site; every change is a new version.                    |
| WEB-SCHED-01 to 05 | Done   | Due list, visits, week calendar by technician, agreements, suggested route order.          |
| WEB-SCHED-06       | Partly | Email reminder the day before. No SMS.                                                     |
| WEB-REP-01 to 04   | Partly | Reports, resend, branding, compliance summary, CSV export. PDF per visit, not in bulk.     |
| WEB-QUOTE-01 to 03 | Done   |                                                                                            |
| WEB-TEAM-01, 02    | Done   | Invites, roles, deactivation, license expiry alert 30 days ahead.                          |
| WEB-SUB-01 to 03   | Partly | Built and tested against signed test events; needs your Stripe keys and price IDs.         |
| WEB-ADM-02         | Done   | Insert-only audit log.                                                                     |

Deferred: Google sign-in (WEB-AUTH-03), site map (WEB-CUST-04), internal admin panel and support access (WEB-ADM-01, 03).

## Customer portal

Done: magic-link sign-in (PORT-01), sites and unit status (PORT-02, 05), report downloads (PORT-03), service requests
without a photo (PORT-04), quote link by email with photos (QUO-01), approval of some or all lines with name, time and IP
(QUO-02), work orders (QUO-03), expiry with a reminder (QUO-04), decline with a reason (QUO-05).

Deferred: all of Payments (PAY-01 to 07). Stripe Connect needs a live platform account to build against.

## Choices that differ from the requirements document

| Document                    | Here                                     | Why                                                                                                                                             |
| --------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| WatermelonDB                | `expo-sqlite` with SQLCipher             | The document also requires an encrypted local database, which WatermelonDB does not provide. The sync protocol here is an operation log anyway. |
| react-native-vision-camera  | `expo-camera`                            | Scans continuously, needs no extra native set-up, and also runs in the browser, where the offline flow is tested.                               |
| `location` table            | Building, floor, room and spot on `unit` | "Latest edit wins per field" then covers a location with the same code as every other field.                                                    |
| Generated TypeScript client | Shared Zod schemas and types             | Both apps import the same input and sync types the server validates with. An OpenAPI file is still generated from them.                         |
| Photo time gap over 10 min  | Phone clock wrong by over 10 min         | Every offline record arrives late, so the literal rule would flag all of them. The clock is compared at the moment of sending.                  |
| Testcontainers              | A real PostgreSQL and Redis              | Same coverage, faster, and no Docker needed inside the tests.                                                                                   |
| TypeScript, newest          | 6.0                                      | The linter and Expo 58 do not support TypeScript 7 yet.                                                                                         |

Records are pushed even when a subscription is read-only. A late payment must never strand an inspection on a phone.

## Open questions from the requirements

Region, tag formats at pilot shops, next system type, online payments, product name and Spanish are still open. The app
uses the working name in `packages/core/src/enums.ts` (`APP_NAME`). Check the rule defaults against the NFPA 10 edition
your target authorities enforce before the first pilot.
