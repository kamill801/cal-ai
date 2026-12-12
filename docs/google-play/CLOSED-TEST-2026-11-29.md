# Trust First Nutrition: Alpha closed test preparation

## Release scope

- Existing ARCHE Labs Personal developer account, app `com.trustfirstnutrition.app`.
- [Exact Alpha closed track](https://play.google.com/console/u/1/developers/7707482448795132061/app/4975788258134910868/tracks/4698947758446710548);
  Korea targeted and the previously approved public support email saved for feedback.
  No public Play release, no conversion to an organization, no tester email import.
- Production-signed AAB built from the released app source at `f135872` using the
  existing EAS Android credential, no auto-submit. [EAS artifact](https://expo.dev/accounts/arche-trustfirstnutrition/projects/trust-first-nutrition/builds/8e2e9068-8e64-4dda-bbff-e66f9f5afb62),
  version `0.1.4`, code `7`, SHA-256
  `413e27ca021e5f3e7e873d4ac3a4f4bc16045f781e6cfd310b167d239570ae79`.
  ZIP CRC and detached CMS signature checks passed. This is not proof of Play
  signing, delivery, or Android installation.
- Play accepted the bundle, reporting version code 7, minimum SDK 24 and target
  SDK 36. Saved the Korean release notes and re-opened Alpha to verify that the
  `0.1.4 (7) | Android Closed Beta` draft persisted. The track is inactive.
- Console showed 9/11 setup items, no opt-ins, and a disabled opt-in link.
  Do not paste the disabled URL into production settings or distribute it.
- Read-only [release preview](https://play.google.com/console/u/1/developers/7707482448795132061/app/4975788258134910868/tracks/4698947758446710548/releases/1/review)
  blocked saving on app setup and full description. Korean full description is
  already present in the [store listing draft](https://play.google.com/console/u/1/developers/7707482448795132061/app/4975788258134910868/store-listings/default/edit);
  the listing still lacks current Android screenshots. No tester assigned and
  no deobfuscation mapping attached were warnings. Nothing was sent for review.

## Landing verification

Local API: 761 passed, 47 skipped (including opt-in real PostgreSQL checks).
Admin type check and six landing unit checks passed. Isolated Chromium verified
both the guide and application flow at four mobile/desktop viewports. No real
application, invitation, email or Play opt-in was made. The production landing
still serves the APK-era flow; the new Play instructions are local only.

## Before submission

1. Finish the Korean store listing with authentic screenshots from the current
   Android release, using synthetic account data and no visible notifications or
   credentials. Do not substitute a website capture, concept image, or old palette.
2. Finish the [Data safety worksheet](DATA-SAFETY-2026-11-17.md) against the
   current bundle and verified production providers. Reconcile third-party
   processor terms/settings (including actual photo and diagnostic handling),
   runtime behavior with analytics off, and consent, retention, and deletion
   states. Do not declare a service-provider exception or time to deletion based
   only on code defaults. Preserve the existing Personal-account eligibility
   support inquiry; private testing is not proof of a policy exemption.
3. Use only explicitly participating Google Play accounts in the tester list.
   The public support and reviewer accounts are not default testers. Old direct-APK
   applications do not authorize Play-list use. Do not include private account
   details or images in a test report or the store listing.
4. After Google completes closed-track review, copy the active opt-in link from
   Alpha and verify both participation and installation as an enrolled tester in
   Korea. Treat approval, active distribution, opt-in, installation, and genuine
   use as separate signals.
5. Only then switch the landing to the Play guide and open intake with the new
   approved notice. See [activation runbook](../beta-landing/README.md).

### Data safety worksheet delta (not submitted)

Reviewed the source shipped in `f135872`. All six entries below have evidence
of collection beyond ephemeral processing. "Shared" is not yet classified.

| Data | Requiredness supported by the code | Purpose |
| --- | --- | --- |
| Photos | Optional | App functionality; revisit personalization if body-photo coaching is active |
| Health | Required for first plan | App functionality, personalization |
| Fitness | Required for first plan | App functionality, personalization |
| App interactions | Optional first-party telemetry, with analytics consent | Analytics |
| Other user-generated content | Optional edited meal name | App functionality |
| Diagnostics | Optional first-party error codes, with analytics consent | Analytics |

Also reconcile the persistent app-session identifier with Google's separate
"Device or other IDs" classification, and cross-check provider-side access and
error logs with analytics disabled. Hosting deletion pages returned HTTP 200;
that only verifies reachability, not behavior or retention fulfillment.

Google references: [closed testing and opt-in](https://support.google.com/googleplay/android-developer/answer/9845334?hl=en),
[Personal account testing requirement](https://support.google.com/googleplay/android-developer/answer/14151465?hl=en),
[Data safety](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en).
