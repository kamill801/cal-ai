# Trust First Nutrition beta landing

## Scope and reference

Standalone Korean introduction and Android beta application flow, built from the
current Kongbi assets and product capabilities. Reference implementation inspected:
`/Users/dd/Documents/ChatGPT/ai-agents/apps/web/src/LandingPage.tsx`, its site-surface
routing, intake contract and repository. Reused the journey, not the other product's
claims, screenshots, Google Group, email provider, credentials or policies.

Flow: introduction -> FAQ and Play guide -> consent -> application -> operator
enrollment and invitation email -> Google Play opt-in -> Play Store installation.
No automatic email, direct download, payment, Play opt-in, app account creation,
health-photo collection, analytics SDK or marketing consent occurs here.

## Routes and compatibility

- `/` and `/beta`: standalone landing by default.
- `WEB_APP_ENABLED=false` (default): `/app`, `/app/*`, `/index.html` and
  `/auth/callback` redirect to `/`; the landing does not link to the web app.
- `WEB_APP_ENABLED=true` restores the original Expo shell at `/`, `/app` and its
  OAuth callback. `/beta` continues to show the landing.
- `/?action=delete-account`: redirects to the public deletion instructions while
  web is hidden; when restored, redirects to `/app?action=delete-account`.
- Existing privacy, terms, support, deletion, `/v1`, uploads and internal routes remain.
- `/beta-assets/*`: first-party Kongbi and meal assets, CSS and JavaScript.
- `GET /recruitment/config`: public intake state and optional verified Play opt-in
  link; no DB access and no applicant data.
- `POST /recruitment/applications`: anonymous same-origin, JSON-only application.

Request:

```json
{
  "email": "tester@example.invalid",
  "platform": "android",
  "adult_confirmed": true,
  "privacy_consent": true,
  "policy_version": "2026-11-29.1",
  "website": ""
}
```

Success is HTTP 202 with `accepted: true` and `delivery: "play_invitation"` only.
This is an application receipt, not proof of Play access, email delivery or opt-in.
Repeat submissions to the same policy do not renew consent or expiry. An applicant
who explicitly submits under the new notice replaces the old APK-only consent and
gets a new receipt time. At capacity, all addresses receive the same rejection.
Email ownership is not verified.

## Data and safeguards

Separate `beta_recruitment_applications` and aggregate `beta_recruitment_admission`
tables use the existing SQLite/Postgres selection. No app user or health tables are
modified. Stored: normalized email (aliases preserved), affirmative adult/privacy
consent, version, ID, creation and expiry times. Android is fixed by this endpoint.
No names, bodies, photos, passwords, raw IP or user agents are stored by this feature.
Hosting/network providers may independently retain operational logs.

Limits: 4096-byte request body, strict fields, same-origin validation, honeypot,
database-serialized 100 submissions/hour and 1000 active unique applications.
Origin checks/honeypots are abuse friction, not proof of humanity or email ownership.
Admission is global, so abusive traffic can temporarily exhaust the intake budget;
public-scale deployment may require an approved edge challenge/rate-limit service.

No public applicant-list endpoint exists. Responses never echo email, DSN or secret.
The opt-in link is public, but Play controls access using the track's tester list.
No admin entry point was added to the landing.

### Owner-only application list

The separate `cal-ai-admin` dashboard now loads
`GET /internal/admin/beta-applications?limit=50&offset=0` using the existing admin
JWT and owner allowlist. It shows email, current consent's application time in Asia/Seoul,
and the count of all retained, unexpired unique applications, newest first.
This is independent of app registration and the current page; it is not a lifetime
counter. The list excludes applications at or past their 30-day expiry even if
the next cleanup has not run. A read neither purges applications nor renews consent.

The API returns `id`, `email`, `created_at`, `play_invite_eligible` plus `generated_at`, `total`,
`limit` and `offset`. It uses no-store responses, bounded pagination (1-100 rows),
and the existing access audit without email values. No public listing, CSV export,
new permission, environment variable, or migration is required. The dashboard
supports manual/30-second refresh, empty/error/retry states, and clears applicant
PII on logout or an authorization denial. API/admin deployments are separate.

## Activation and current release

APK intake was approved and opened on 2026-11-19. See
`RELEASE-2026-11-19.md` for that historical deployment. It does not authorize
uploading APK-era applicant emails to Google Play.

All intake and beta-retention flags default OFF. Production/Vercel intake additionally
requires a PostgreSQL `DATABASE_URL`; an ephemeral SQLite fallback cannot accept it.
Before public opening, approve the
updated notice (including Play enrollment and manual invite), confirm the active
closed release and its working opt-in link, and verify Neon and the existing schedule.

```dotenv
BETA_RECRUITMENT_ENABLED=true
BETA_RECRUITMENT_RETENTION_ENABLED=true
BETA_RECRUITMENT_POLICY_APPROVED_VERSION=2026-11-29.1
BETA_RECRUITMENT_RETENTION_DAYS=30
BETA_RECRUITMENT_PUBLIC_ORIGIN=https://cal-ai-api.vercel.app
BETA_PLAY_CLOSED_TEST_URL=
```

Production also has a server-only sensitive `CRON_SECRET`, generated and registered
with explicit user approval. Do not copy it into the mobile app, docs, chat or Git.
The existing daily schedule is enabled and linked to the landing release; its
authenticated handler returned 200. This does not prove a future scheduled run or
that 30 days have elapsed. Monitor successful runs and errors before assuming
expiry cleanup has completed. No general photo/account erasure flag was enabled.

Fill `BETA_PLAY_CLOSED_TEST_URL` only with the confirmed web opt-in URL from this
app's closed track. There is no APK fallback. Pausing intake can keep the live
opt-in link available to already-enrolled testers; clearing the URL hides it.

Operator workflow:

1. Use only current, unexpired applicants marked "동의" for Play invitations.
   Ask APK-era applicants to submit the updated form themselves. Do not copy the
   full historical list or bulk-import it over existing Play testers.
2. Add the approved email to the closed track list and send the official opt-in
   URL after Play registration. Do not claim automatic email delivery. Keep the
   Play list only for the test and honor requests for removal.
3. The tester opens the URL with the same Google account, opts in, installs from
   Play, follows the landing checklist, and keeps participation active. Read
   participation counts in Play Console, not from the landing's applicant count.

Korean invite text (do not send before enrollment):

> Trust First Nutrition Android 베타에 신청해 주셔서 감사합니다.
> 신청하신 Google 계정을 테스터로 등록했습니다. Android에서 같은 계정으로
> 아래 Google Play 참여 링크를 열고 '테스터 되기'를 누른 뒤 Play 스토어에서
> 설치해 주세요.
> 참여 링크: [Play Console에서 확인한 이 트랙의 실제 참여 URL]
> 테스트 순서와 도움이 필요할 때의 안내:
> https://cal-ai-api.vercel.app/#test-guide

Beta expiry cleanup is added to the **existing** authenticated
`/internal/cleanup-images` schedule, independently gated by
`BETA_RECRUITMENT_RETENTION_ENABLED`. It deletes expired beta applications only;
the original image/account flags and schedule are unchanged. POST also purges
expired beta records. Cleanup failure returns a sanitized 503 for monitoring.
30 days means expiry followed by the next successful cleanup, not simultaneous
erasure of provider logs/backups. Pause new intake without stopping retention by
setting only `BETA_RECRUITMENT_ENABLED=false`.

Never enable image/account erasure flags to activate beta-application retention.
Do not send real applicants to a preview with an ephemeral SQLite database.

## Build and local preview

```sh
EXPO_PUBLIC_API_BASE_URL=/ npm --workspace apps/mobile run export:web:vercel
```

The export script preserves the original Expo export in `apps/mobile/dist-web-preview`
and copies its shell into the private generated Python bundle directory
`services/api/app/web/preserved-app/index.html`. It publishes landing HTML as
`public/index.html` and keeps the Expo asset files for restoration. Vercel routes
web entries through the server flag **before** filesystem matching; unknown paths
do not fall through to the Expo shell. This is a reversible public-surface switch,
not an authentication boundary: non-secret frontend assets remain public.

### Restore or roll back

Set the non-secret `WEB_APP_ENABLED=true` on the existing `cal-ai-api` Production
environment and redeploy this commit to restore the web app. Set it back to `false`
and redeploy to return to landing-only. No source deletion or migration is needed;
native API routes and the separate admin project are unaffected.

Pre-landing production rollback candidate: `dpl_FiWHNS52GA2M9eaF4pryLEoa34W3`
(`cal-ai-c6c1sxq25-upglow.vercel.app`). Verify the current alias before any rollback.

For a local-only fixture, set a temporary `CAL_AI_API_DATA_PATH`, unset `DATABASE_URL`,
set the intake gates above and use `BETA_RECRUITMENT_PUBLIC_ORIGIN=http://localhost:8024`.
Use the expected opt-in URL only as a local fixture; do not open it or assert
official participation during QA.
Then run `PYTHONPATH=services/api python -m uvicorn preview:app --app-dir apps/landing
--host 127.0.0.1 --port 8024`. Do not use real addresses in fixtures.

Tests:

```sh
python -m pytest services/api/tests/test_recruitment.py services/api/tests/test_landing_pages.py
node --test apps/landing/scripts/landing.test.mjs
node apps/landing/scripts/browser-qa.mjs
```

Browser QA uses local synthetic addresses only; set `PLAYWRIGHT_MODULE` to an
already installed Playwright module when it is not locally available. It uses the
installed Chrome by default, adds no dependencies, and never writes production.

## Release gates

- Local fixture evidence is not real Neon or production signup proof.
- Existing authenticated app and Android behavior are unchanged, not newly certified.
- Body-photo AI remains explicitly described as not operational real-photo analysis.
- The old APK intake and 30-day retention were previously approved. This does not
  approve the revised Play-list notice or an email provider. No mail is sent by this
  implementation.

Deployment configuration reference checked against Vercel's official
[vercel.json function configuration](https://vercel.com/docs/project-configuration/vercel-json#functions).
Cron authentication and promotion behavior were checked against
[Vercel's cron management documentation](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs).
