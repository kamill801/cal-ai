# RevenueCat · Google Play 구독 연결 (2026-12-14 준비)

말차 Pro는 Google Play 인앱결제로 판매한다. RevenueCat은 결제 상태를 정리해 서버에 웹훅으로 알려 준다. 그로블은 앱과 연결하지 않는다.

## 동작 방식

1. 로그인한 사용자가 플랜 화면을 연다.
2. 서버의 `GET /v1/billing/status`가 `checkout_available=true`일 때만 앱이 Play 상품을 불러온다.
3. 사용자가 Google Play 결제창에서 결제한다.
4. RevenueCat이 `POST /webhooks/revenuecat`으로 서버에 알린다.
5. 서버가 `billing_subscriptions`와 `billing_payments`를 갱신한다.
6. 앱이 상태를 다시 조회하고, `entitled=true`이면 Pro로 표시한다.

- RevenueCat의 `appUserID`로는 Supabase 사용자 id를 쓴다. 익명 RevenueCat id로 들어온 이벤트는 저장하지 않는다.
- Pro 여부는 서버만 판단한다. 앱이 결제 성공을 직접 주장할 수 없다.
- 웹훅이 늦게 도착해도 상태가 꼬이지 않는다.
  - 이벤트 시각보다 오래된 이벤트는 새 상태를 덮어쓰지 않는다.
  - 같은 이벤트를 여러 번 받아도 결과가 같다.
- 해지(`CANCELLATION`)를 해도 이미 결제한 기간이 끝날 때까지 Pro가 유지된다. 단, 환불(`cancel_reason=CUSTOMER_SUPPORT`)은 즉시 Pro를 해제한다.
- 탈퇴를 처리하는 중인 계정의 이벤트는 저장하지 않는다. 이 경우 서버는 200으로 응답해서 RevenueCat이 다시 보내지 않게 한다.

## 가격 (2026-12-15 결정)

- **말차 Pro 월간 ₩5,900** 하나만 판다. 연간 요금제와 무료 체험은 두지 않는다(나중에 정한다).
- Play Console의 한국 가격은 부가세가 포함된 소비자 가격이다. 기본 요금제의 한국(KRW) 가격을 정확히 ₩5,900으로 넣는다. 다른 국가 가격은 Play가 자동 환산하게 두거나 판매 국가를 한국으로 한정한다.
- 앱은 가격을 코드에 적지 않고 Play가 알려 주는 가격을 그대로 보여 준다. 그래서 가격을 바꿀 때는 Play Console만 고치면 된다.
- 1인당 예상 순수익: ₩5,900 ÷ 1.1(부가세) × 0.85(Play 수수료 15%) ≈ **월 ₩4,560**. RevenueCat 비용은 월 추적 매출 $2,500을 넘기 전까지 없다. 사진 분석 비용(건당 약 15~35원)은 따로 빠진다.

## 무료 범위 (2026-12-16 결정)

- 무료 사용자는 **사진 분석을 하루 2회**까지 쓸 수 있다. Pro는 제한이 없다.
- 하루는 한국 시간 0시에 바뀐다. 실패한 분석은 횟수에 넣지 않는다.
- 서버가 횟수를 센다(`analysis_jobs`의 그날 기록). 3번째 요청은 `429 daily_analysis_limit_reached`로 막고, 앱은 안내 문구와 "Pro 알아보기" 버튼을 보여 준다. 플랜 화면에는 오늘 남은 횟수가 나온다.
- 이 2회 제한은 **결제가 열려 있을 때만** 걸린다(`PAYMENT_PROVIDER=revenuecat`과 웹훅 비밀값이 모두 설정된 때).
- 결제를 열기 전에는 Pro로 올릴 방법이 없으므로 **모든 사용자가 하루 5회**까지 쓴다(2026-12-26 결정). AI 비용을 막기 위한 한도이고, 안내 문구에서 Pro를 언급하지 않는다. 서버 설정 `OPEN_ACCESS_DAILY_PHOTO_ANALYSES`로 바꾼다(기본 5).
- 횟수는 서버 설정 `FREE_DAILY_PHOTO_ANALYSES`로 바꿀 수 있다(기본 2).

## 설정값

| 위치 | 이름 | 값 |
|---|---|---|
| 서버 (Vercel) | `PAYMENT_PROVIDER` | `revenuecat`. 아래 모든 준비가 끝난 뒤에만 설정한다. 설정하는 순간 결제가 열린다. |
| 서버 (Vercel) | `REVENUECAT_WEBHOOK_SECRET` | 직접 만든 긴 무작위 문자열 |
| 서버 (Vercel) | `FREE_DAILY_PHOTO_ANALYSES` | 선택. 결제를 연 뒤 무료 하루 사진 분석 횟수. 비워 두면 2. |
| 서버 (Vercel) | `OPEN_ACCESS_DAILY_PHOTO_ANALYSES` | 선택. 결제를 열기 전 모든 사용자의 하루 사진 분석 횟수. 비워 두면 5. |
| 서버 (Vercel) | `REVENUECAT_ACCEPT_SANDBOX` | 기본값은 `false`. 라이선스 테스터 결제를 검증할 때만 잠깐 `true`로 둔다. |
| 앱 (EAS env) | `EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY` | RevenueCat의 **공개** Google 키(`goog_...`). 비밀 키(`sk_...`)는 스토어 빌드 점검에서 막힌다. |

RevenueCat 웹훅의 Authorization 헤더 값은 `Bearer <REVENUECAT_WEBHOOK_SECRET>` 형식으로 넣는다.

## 소유자가 직접 할 일 (순서대로)

1. **Play Console 결제 프로필(판매자 계정)**: 수익 창출 설정에서 만든다. 무료이고, 정산받을 계좌와 사업자 정보를 입력한다.
2. **결제 권한이 있는 빌드 업로드**: 이 브랜치로 만든 AAB를 비공개 테스트 트랙에 올린다. 결제 라이브러리가 들어간 빌드를 올려야 Play에서 구독 상품을 만들 수 있다.
3. **구독 상품 만들기**: Play Console에서 만든다. 예시 상품 id는 `malcha_pro`이고, 기본 요금제는 월간 하나(자동 갱신, 1개월, 한국 ₩5,900)다. 무료 체험은 넣지 않는다.
4. **RevenueCat 가입**: 무료로 가입하고 프로젝트를 만든 뒤 Android 앱을 추가한다(패키지 `com.trustfirstnutrition.app`).
5. **RevenueCat이 Play에 접근하게 하기**: RevenueCat 안내에 따라 Google Cloud 서비스 계정을 만든다. 그 JSON 키는 RevenueCat에만 올린다. 이 저장소, 채팅, Expo에는 넣지 않는다.
6. **RevenueCat 상품 구성**:
   - Entitlement `pro`를 만든다.
   - Offering `default`를 만들고 월간(`$rc_monthly`) package 하나를 넣는다.
   - Play 구독 상품을 위 package에 연결한다.
7. **웹훅 설정**: 웹훅 URL `https://cal-ai-api.vercel.app/webhooks/revenuecat`과 Authorization 헤더를 등록한다.
8. **설정값 넣기**: 위 표의 값을 넣는다. 운영 설정을 바꾸는 일이므로 별도 승인이 필요하다.
9. **라이선스 테스터로 결제 시험**:
   - 결제 → Pro 표시
   - 해지 → 기간이 끝날 때까지 유지
   - 구매 복원
   - 환불 → 즉시 해제
10. **공개 문서 갱신**: 다음 두 가지를 고친 뒤에 결제를 연다.
    - Play 데이터 보안: "구매 내역" 수집 항목을 추가한다.
    - 개인정보처리방침: 외부 처리자에 RevenueCat을 추가한다.

## 비용

- **Play 결제 수수료**: 결제가 생길 때만 Google이 떼고 정산한다. 구독은 15%다. 12월 31일 한국 개편 내용은 공식 발표를 다시 확인해야 한다.
- **RevenueCat**: 월 추적 매출 $2,500(약 360만 원)까지는 무료다. 넘으면 그달 추적 매출 전체의 1%를 낸다.
- **미리 내는 비용**: 없다. Play 개발자 등록비($25)는 이미 냈다.
- **세금**: 국내 사용자 매출은 부가세 신고 대상이다. 통신판매업 신고가 필요한지는 거래 횟수와 과세 유형을 기준으로 확인한다. 정확한 판단은 세무사에게 맡긴다.

## 아직 하지 않은 것

- 가격(월 ₩5,900)과 무료 범위(하루 사진 분석 2회)는 정했고 구현했다. 그 밖의 Pro 전용 기능은 아직 없다.
- 실제 Play 상품 생성, RevenueCat 계정 생성, 운영 설정 변경
- 실제 기기에서의 결제 시험
- 이 브랜치의 `main` 머지. 머지하면 Vercel 운영 배포가 자동으로 일어나므로 먼저 승인을 받아야 한다.
