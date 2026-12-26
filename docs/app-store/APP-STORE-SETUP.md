# 말차 App Store 등록 준비 (2026-12-16, 2026-12-19 갱신)

## 결정
- Apple Developer Program은 **지인 명의의 개인 계정**으로 가입했다(2026-12-19 가입 완료). 대표자가 당분간 사업자를 낼 수 없어서다.
  - App Store의 판매자 이름은 그 지인의 실명으로 표시된다.
  - 계정 소유자(지인)가 비밀번호·인증 코드·계약 동의·개인정보 입력을 직접 한다.
  - 나중에 대표자 명의 계정으로 앱을 옮길 수 있다. 다만 Apple 로그인 사용자는 팀이 바뀌면 식별자가 달라지므로 이전 절차가 필요하다.
- 번들 ID는 Android 패키지와 같은 `com.trustfirstnutrition.app`을 쓴다.
- 판매 국가는 처음에 한국만 연다. EU에서 판매하면 판매자 정보(주소·전화·이메일)를 공개해야 한다.
- **첫 iOS 버전은 무료로 낸다**(2026-12-16 결정). 구독은 다음 업데이트에서 넣는다.
  - 그래서 iOS에서는 홈의 "플랜·결제" 링크와 분석 화면의 "Pro 알아보기" 버튼을 숨긴다(`proPlanOffered()`).
  - 결제를 열기 전에는 모든 사용자가 사진 분석을 하루 5회까지 쓴다. 한도 안내에서도 Pro를 언급하지 않는다.
  - App Store 심사는 iOS 앱 안에서 다른 결제 수단을 안내하는 것을 허용하지 않는다.

## 코드에 이미 들어간 것
- `app.json` `ios`:
  - 번들 ID와 `buildNumber`. 빌드할 때마다 올린다.
  - Apple 로그인(`usesAppleSignIn`).
  - 암호화 신고(`usesNonExemptEncryption: false`, 표준 HTTPS만 사용).
  - 기본 언어 한국어.
- Apple 로그인:
  - iOS에서만 "Apple로 계속하기" 버튼이 카카오 버튼 아래에 나온다.
  - Supabase `signInWithIdToken`으로 세션을 만든다. Apple에는 일회용 nonce의 해시를 보내고, Supabase에는 원본 nonce를 보낸다.
  - 처음 로그인할 때만 Apple이 이름을 주므로, 그때 계정에 저장한다.
- `plugins/with-fmt-xcode26.cjs`: Xcode 26.4 이상에서 fmt 라이브러리가 컴파일되지 않는 문제를 고친다.
- `eas.json`:
  - `production` iOS는 Expo SDK에 맞춘 빌드 이미지 `sdk-54`(Xcode 26.0)를 쓴다. `latest`는 Xcode 27.1로 바뀌어 2026-12-21 첫 빌드가 실패했다. Expo SDK를 올릴 때 함께 바꾼다.
  - `development` iOS는 시뮬레이터용이다.
- 스토어 사전 점검(`check-store-build.mjs`)이 iOS production 빌드에서도 돈다. 번들 ID, 빌드 번호, Apple 로그인, 암호화 신고가 빠지면 빌드를 막는다.

## 대표자가 할 일 (순서대로)
1. ~~Apple Developer Program 가입~~ (2026-12-19 완료, ₩129,000 결제).
   - 계정 소유자가 App Store Connect → 사용자 및 액세스에서 대표자 Apple ID를 **관리자(Admin)**로 초대하면, 이후 작업은 대표자 계정으로 할 수 있다.
2. **Identifiers**: Certificates, Identifiers & Profiles에서 `com.trustfirstnutrition.app`을 등록하고 **Sign in with Apple**을 켠다. EAS 첫 빌드가 대신 등록해 줄 수도 있다.
   - 한국 개발자는 서버 알림 주소가 필수다(2026-01-01부터): `https://cal-ai-api.vercel.app/webhooks/apple-sign-in`. 서버 변경을 운영에 배포한 뒤 넣는다.
   - 같은 화면의 Keys에서 Sign in with Apple 키(.p8)를 만든다. 서버의 연결 해지에 쓴다(아래 환경 변수).
3. **Supabase에 Apple 로그인 켜기**:
   - Authentication → Providers → Apple을 켠다.
   - Client IDs에 `com.trustfirstnutrition.app`을 넣는다.
   - 앱 안 네이티브 로그인만 쓰므로 Services ID와 비밀 키는 필요 없다.
   - 운영 설정 변경이므로 이 작업으로 따로 승인받는다.
4. ~~App Store Connect 앱 만들기~~ (2026-12-21 완료, 이름 `말차`, Apple ID `6850271441`):
   - 이름(말차가 이미 쓰이고 있으면 부제를 붙인 이름), 기본 언어 한국어, 번들 ID, SKU를 정한다.
   - 만든 뒤 나오는 Apple ID(숫자)를 `eas.json`의 `submit.production.ios.ascAppId`에 넣는다.
5. **계약·세금·은행**: 유료 앱 계약에 동의하고, 은행 계좌와 세금 정보를 입력한다. 구독 판매와 샌드박스 결제 테스트에 필요하다.
6. **빌드와 TestFlight**: 아래 두 명령으로 빌드하고 TestFlight에 올린 뒤, 본인 아이폰에서 카카오 로그인, Apple 로그인, 이메일 로그인, 사진 분석을 확인한다.
   ```bash
   eas build -p ios --profile production
   ```
   ```bash
   eas submit -p ios
   ```
7. **심사 제출 정보**:
   - 스크린샷: 6.9인치 아이폰. 아이패드는 지원하지 않으므로 필요 없다.
   - 설명, 키워드, 지원 URL과 개인정보처리방침 URL(`/support`, `/privacy`).
   - 앱 개인정보(수집 항목), 연령 등급 설문.
   - 심사용 계정: 심사 메모에 이메일 로그인용 테스트 계정을 적는다. 그 계정의 사용자 ID를 `ANALYSIS_QUOTA_EXEMPT_OWNER_IDS`에 넣어 하루 분석 제한에서 뺀다.
   - 입력할 값은 [SUBMISSION-DRAFT.md](SUBMISSION-DRAFT.md)에 있다.

## 첫 iOS 버전 제출 전 점검 (2026-12-19, 시뮬레이터)
- iPhone 17 Pro 시뮬레이터에서 로컬 모의 API로 흐름을 확인했다:
  - 동의 → 목표 설정 → 사진 선택·분석 → 보정 질문 → 저장 → 홈 반영.
  - 운동 계획·세트 기록, 체중 기록과 그래프, 코치, 개인정보·안전 화면.
- 고친 것:
  - 꺼져 있는 신체 사진 기능의 설명("모의 결과" 포함)이 동의·개인정보 화면과 로그인 문구에 남아 있었다. 이제 기능 플래그가 켜질 때만 보인다(심사 지침 2.1/2.2).
  - 코치 탭에서만 다른 탭바 스타일이 쓰여 탭 위치가 움직였다. 모든 탭에서 같은 탭바를 쓴다.
  - 개인정보처리방침·문의·계정 삭제 페이지에 Apple로 로그인과 연결 해지 내용을 넣었다.
- 아직 실제 기기·TestFlight에서 확인할 것: Apple 로그인, 카카오 로그인, Apple 사용자 계정 탈퇴(해지 포함).

## 다음 업데이트(구독)에서 할 일
- **iOS 구독**:
  - App Store Connect에 월 ₩5,900 자동 갱신 구독을 만든다.
  - RevenueCat에 iOS 앱을 추가하고 공개 키(`appl_…`)를 받는다.
  - `purchases.ts`가 iOS에서도 결제를 열도록 고친다. 지금은 Android 전용이다.
  - `proPlanOffered()`가 iOS에서도 참이 되게 바꾼다.
  - 이것 없이 Android 결제를 열면 서버의 하루 2회 제한이 iOS 사용자에게도 걸린다. 그런데 iOS 사용자는 Pro로 올릴 방법이 없다. Android 결제를 iOS 구독보다 먼저 열면, 그 전에 iOS 사용자를 제한에서 뺄지 정해야 한다.

## 계정 삭제 시 Apple 토큰 해지 (구현됨, 운영 설정 필요)
- **동작**:
  - iOS에서 Apple로 로그인한 사용자가 탈퇴하면, 앱이 Apple 재확인으로 새 authorization code를 받아 `DELETE /v1/account`에 함께 보낸다.
  - 서버(`app/services/apple_revocation.py`)가 code를 Apple `/auth/token`에서 교환하고 `/auth/revoke`로 해지한다.
  - 해지가 실패하거나 설정이 없어도 계정 삭제는 계속한다. 실패는 경고 로그로 남긴다.
  - 사용자가 Apple 재확인을 취소하면 탈퇴를 진행하지 않는다.
- **운영 환경 변수** (Vercel `cal-ai-api`, 운영 설정 변경이라 따로 승인받는다):
  - `APPLE_TEAM_ID`: 팀 ID.
  - `APPLE_KEY_ID`: Sign in with Apple을 켠 키의 ID.
  - `APPLE_PRIVATE_KEY`: .p8 내용. 줄바꿈은 `\n`으로 넣어도 된다. 저장소·채팅·Expo에 넣지 않는다.
  - `APPLE_CLIENT_ID`: 생략하면 `com.trustfirstnutrition.app`.
- 운영 `ACCOUNT_DELETION_ENABLED`가 켜져 있는지도 확인한다. 앱 안 계정 삭제는 심사 필수 요건이다(5.1.1(v)).

## 참고
- **카카오 로그인**: iOS에서도 같은 리디렉트(`trustfirstnutrition://auth/callback`)를 쓰므로 Supabase 설정을 추가로 바꿀 필요는 없다. TestFlight에서 실제로 확인한다.
