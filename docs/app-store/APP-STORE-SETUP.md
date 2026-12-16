# 말차 App Store 등록 준비 (2026-12-16)

## 결정
- Apple Developer Program에 **개인**으로 가입한다. 대표자는 개인사업자이지만 개인사업자는 별도 법인이 아니므로 Apple에서는 개인으로 분류된다.
- App Store의 판매자 이름은 상호가 아니라 **대표자 실명**으로 표시된다.
- 번들 ID는 Android 패키지와 같은 `com.trustfirstnutrition.app`을 쓴다.
- 판매 국가는 처음에 한국만 연다. EU에서 판매하면 판매자 정보(주소·전화·이메일)를 공개해야 한다.
- **첫 iOS 버전은 무료로 낸다**(2026-12-16 결정). 구독은 다음 업데이트에서 넣는다.
  - 그래서 iOS에서는 홈의 "플랜·결제" 링크와 분석 화면의 "Pro 알아보기" 버튼을 숨긴다(`proPlanOffered()`).
  - 하루 2회 제한 안내에서도 Pro를 언급하지 않는다.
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
  - `production` iOS는 최신 빌드 이미지(Xcode 26)를 쓴다.
  - `development` iOS는 시뮬레이터용이다.
- 스토어 사전 점검(`check-store-build.mjs`)이 iOS production 빌드에서도 돈다. 번들 ID, 빌드 번호, Apple 로그인, 암호화 신고가 빠지면 빌드를 막는다.

## 대표자가 할 일 (순서대로)
1. **Apple Developer Program 가입**:
   - 2단계 인증이 켜진 Apple ID로 개인 가입한다.
   - 이름 칸에는 신분증과 같은 실명을 넣는다.
   - 결제(연 99달러, 원화 표시)한다.
2. **Identifiers**: Certificates, Identifiers & Profiles에서 `com.trustfirstnutrition.app`을 등록하고 **Sign in with Apple**을 켠다. EAS 첫 빌드가 대신 등록해 줄 수도 있다.
3. **Supabase에 Apple 로그인 켜기**:
   - Authentication → Providers → Apple을 켠다.
   - Client IDs에 `com.trustfirstnutrition.app`을 넣는다.
   - 앱 안 네이티브 로그인만 쓰므로 Services ID와 비밀 키는 필요 없다.
   - 운영 설정 변경이므로 이 작업으로 따로 승인받는다.
4. **App Store Connect 앱 만들기**:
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
   - 심사용 계정: 심사 메모에 이메일 로그인용 테스트 계정을 적는다.

## 첫 iOS 버전 제출 전에 남은 개발
- **계정 삭제 시 Apple 토큰 해지**(아래 항목). Apple 로그인을 쓰는 앱의 필수 요건이다.

## 다음 업데이트(구독)에서 할 일
- **iOS 구독**:
  - App Store Connect에 월 ₩5,900 자동 갱신 구독을 만든다.
  - RevenueCat에 iOS 앱을 추가하고 공개 키(`appl_…`)를 받는다.
  - `purchases.ts`가 iOS에서도 결제를 열도록 고친다. 지금은 Android 전용이다.
  - `proPlanOffered()`가 iOS에서도 참이 되게 바꾼다.
  - 이것 없이 Android 결제를 열면 서버의 하루 2회 제한이 iOS 사용자에게도 걸린다. 그런데 iOS 사용자는 Pro로 올릴 방법이 없다. Android 결제를 iOS 구독보다 먼저 열면, 그 전에 iOS 사용자를 제한에서 뺄지 정해야 한다.

## 계정 삭제 시 Apple 토큰 해지 (첫 iOS 버전 제출 전)
- **해지 방법**:
  - Apple 로그인을 쓰는 앱은 계정을 삭제할 때 Apple REST API로 토큰을 해지해야 한다(Apple 계정 삭제 안내).
  - 서버에 Apple 비밀 키(.p8)가 필요하다. 비밀 키는 저장소나 채팅에 넣지 않는다.

## 참고
- **카카오 로그인**: iOS에서도 같은 리디렉트(`trustfirstnutrition://auth/callback`)를 쓰므로 Supabase 설정을 추가로 바꿀 필요는 없다. TestFlight에서 실제로 확인한다.
