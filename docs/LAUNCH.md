# Launch checklist

The software is built and tested. What is left needs your accounts, your decisions or a real phone.

## Decide

- [ ] Product name and domain. The working name TagRound is in `packages/core/src/enums.ts` (`APP_NAME`) and
      `apps/mobile/app.json`. Check that nobody holds it as a trademark.
- [ ] App identifiers. Replace `com.example.taground` in `apps/mobile/app.json`. They can never change after the first
      release.
- [ ] Rule defaults. Have a licensed technician compare `DEFAULT_RULE_SET` in `packages/core/src/rules.ts` and the
      checklists with the NFPA 10 edition your target authorities enforce.
- [ ] Prices in `packages/core/src/plans.ts`, and the same ones in Stripe.

## Legal

- [ ] A lawyer reviews `/terms` and `/privacy`. They are drafts. Add a data processing agreement.
- [ ] Professional liability insurance.
- [ ] Apple asks about encryption, because the app encrypts its local database with SQLCipher. Answer the question in App
      Store Connect yourself: it is a legal declaration.

## Server

- [ ] First start, email and billing as in [OPERATIONS.md](OPERATIONS.md).
- [ ] Send a real report to Gmail and Outlook and check that it does not land in spam.
- [ ] Pay with a Stripe test card, then change the plan and cancel, before you switch to the live keys.
- [ ] Hourly backups that leave the server, and one practised restore.
- [ ] Uptime monitor on both health addresses.
- [ ] External penetration test. The requirements ask for one before the public launch.

## Phone app

No real phone was available while this was built. The browser version is tested, and the iOS and Android code compiles. Check
this on an iPhone and a mid-range Android phone, in a preview build (`npx eas-cli build --profile preview`), before any
customer gets it:

- [ ] Scan QR codes, Code 128 and Code 39 in low light, on a curved bottle and through a dirty sleeve. From scan to open
      unit takes under 1 second.
- [ ] Airplane mode for a whole visit with photos and both signatures. Kill the app halfway. Then switch the signal on.
- [ ] Unlock with fingerprint or face after 15 minutes in the background, and after the fingerprint was changed.
- [ ] The app starts at all: a production build refuses to run without the encrypted database.
- [ ] VoiceOver or TalkBack, and the largest text size.
- [ ] 5,000 units: search answers in under 300 ms.
- [ ] Two or three pilot companies use it in basements and garages.

## Stores

- [ ] Apple Developer and Google Play accounts.
- [ ] Privacy details (Apple) and Data safety form (Google). `/privacy` lists what is stored.
- [ ] Privacy policy address: `https://your-domain/privacy`. Account deletion address: `https://your-domain/delete-account`.
- [ ] A company with sample sites for the reviewers. Give them a technician account, which needs no authenticator app. Print
      them a label or tell them to type the code.
