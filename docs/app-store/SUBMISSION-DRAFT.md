# 말차 App Store 첫 제출 초안 (2026-12-19)

App Store Connect에 그대로 옮겨 적을 값이다. 근거는 2026-12-19에 확인한 Apple 문서다(맨 아래 출처).

**AI 제공자와 동의 (2026-12-24)**
- 사진 분석, AI 대화, 글로 계산은 Anthropic의 Claude API로 처리한다. 이전에는 OpenAI를 썼다.
- 동의는 AI 기능을 처음 쓸 때 한 번만 받는다. 이 화면에서만 Anthropic과 보내는 정보를 밝히고, 한 번 동의하면 다시 묻지 않는다. 자세한 내용은 `/privacy`에 둔다.
- 이 안내와 동의는 없애지 않는다. App Store 심사 지침 5.1.2(i)가 외부 AI로 개인정보를 보내기 전에 알리고 명시적인 허락을 받으라고 요구한다.
- 서버도 이 동의가 저장된 프로필만 AI로 보낸다. OpenAI 안내에 동의한 기록은 인정하지 않는다.
- `/privacy` 문서 버전은 `2026-12-24.2`다. 첫 동의(건강정보) 문서 버전은 그대로라 기존 사용자에게 건강정보 동의를 다시 받지 않는다.
- 운영자 할 일:
  - 운영 환경에 `PUBLIC_POLICY_VERSION`이나 `PUBLIC_POLICY_EFFECTIVE_DATE`가 설정돼 있으면, 지우거나 새 값으로 바꾼다.

## 1. 앱 정보
- 이름: `말차`. 이미 쓰이는 이름이면 `말차 - AI 식단·운동 기록`(16자).
- 부제(30자 이하): `사진 한 장으로 식단·운동 기록`
- 기본 언어: 한국어. 카테고리: 건강 및 피트니스(주), 음식 및 음료(보조).
- 판매 국가: 대한민국만. 가격: 무료(앱 내 구입 없음).
- SKU: `malcha-ios-1`. 번들 ID: `com.trustfirstnutrition.app`.
- 개인정보처리방침 URL: `https://cal-ai-api.vercel.app/privacy`
- 지원 URL: `https://cal-ai-api.vercel.app/support`
- 저작권: `2026 아르케`

## 2. 키워드 (100바이트 이하, 95바이트)
```
칼로리,식단,다이어트,음식사진,영양,단백질,운동기록,체중,식단관리,AI
```

## 3. 홍보 문구 (170자 이하)
```
음식 사진을 고르면 예상 칼로리와 영양 범위를 보여줘요. 확인하고 고친 뒤 저장하고, 운동과 체중 기록까지 한곳에서 이어가세요.
```

## 4. 설명
아래 설명은 다음 원칙으로 썼다.
- 다른 플랫폼은 언급하지 않는다(2.3.10).
- 정확도는 보장하지 않는다(1.4.1).
- 신체 사진처럼 꺼둔 기능은 넣지 않는다(2.3.1).
- 가격은 넣지 않는다.

```
식사부터 운동까지, 매일의 기록을 한곳에서.

말차는 식사·영양, 운동 수행, 체중과 컨디션을 함께 기록하고 다음 행동을 확인하는 앱입니다.

■ 사진으로 시작하는 식사 기록
음식 사진을 촬영하거나 선택하면 AI가 예상 칼로리와 영양 범위를 알려줘요. 사진만으로 애매한 부분은 한 번 더 묻고, 음식 이름과 영양값을 직접 고친 뒤 저장할 수 있어요.

■ 오늘의 영양 목표
나이, 키, 체중, 목표와 활동량으로 하루 칼로리와 탄수화물·단백질·지방 목표를 계산해요. 기록한 식사가 목표에 얼마나 다가갔는지 바로 볼 수 있어요.

■ 운동 계획과 수행 기록
목표와 운동 경험, 장비, 가능한 시간에 맞춘 루틴을 확인하고 세트·반복·무게를 기록하세요.

■ 체중과 회복 기록, 주간 코치
체중 추세와 컨디션을 기록하면 한 주의 기록을 돌아보고 다음 주에 바꿀 한두 가지를 정리해줘요.

■ 내 정보는 내가 결정해요
AI 기능을 쓸 때 어떤 정보를 보내는지 처음에 안내하고 동의를 받아요. 앱 안에서 기록 삭제와 계정 탈퇴를 할 수 있어요.

사진 기반 영양값은 추정치이며 조리법과 실제 섭취량에 따라 달라질 수 있어요. 말차는 의료기기가 아니며 질환의 진단·치료·예방을 위한 서비스가 아닙니다. 건강에 관한 판단이 필요하면 의사 등 전문가와 상담하세요. 만 18세 이상을 대상으로 합니다.
```

## 5. 스크린샷
- 필수: iPhone 6.9인치 1320×2868 세로. 1~10장, PNG/JPG, 투명도 없음. 아이패드는 지원하지 않아 필요 없다.
- 실제 앱 화면만 쓴다. 스플래시나 로그인 화면만 있는 장면은 쓰지 않는다(2.3.3).
- 추천 순서:
  1. 오늘(남은 칼로리)
  2. 사진 분석 결과
  3. 보정 질문
  4. 운동 기록
  5. 체중 추세
  6. 주간 코치
- 이미지 안에 "정확한", "1위" 같은 확인할 수 없는 표현과 가격을 넣지 않는다(2.3.14).

## 6. 연령 등급 (2025-07 새 설문, 2026-11 질문 추가)
| 질문 | 답 |
| --- | --- |
| 건강 또는 웰니스 주제 | 예. 칼로리 추적이 해당한다. |
| 의료 또는 치료 정보 | 없음. 코칭은 일반 정보이고 진단이 아니다. |
| 사용자 생성 콘텐츠 | 아니요. 사진은 본인만 보고 다른 사용자에게 공개되지 않는다. |
| 메시지·채팅, 위치 공유, 데이팅 | 아니요. |
| 폭력·성적 콘텐츠·도박·약물 등 | 없음. |
| 웹 접근 제한 없음 | 아니요. 법적 문서 링크만 연다. |

- 마지막에 **18+로 올린다**. 이용약관의 최소 연령이 계산된 등급보다 높으면 올려야 한다.

## 7. 앱 개인정보 (개인정보 라벨)
추적(Tracking): **아니요**. 광고나 데이터 브로커 공유가 없다.

| 데이터 유형 | 수집 | 사용자와 연결 | 목적 |
| --- | --- | --- | --- |
| 건강(체중·키·목표 체중·회복/수면 상태) | 예 | 예 | 앱 기능 |
| 피트니스(운동 계획·세트·반복·무게) | 예 | 예 | 앱 기능 |
| 사진 또는 동영상(선택한 음식 사진) | 예 | 예 | 앱 기능 |
| 기타 사용자 콘텐츠(음식 이름·수정값·메모) | 예 | 예 | 앱 기능 |
| 이름(Apple·카카오 제공 시) | 예 | 예 | 앱 기능 |
| 이메일 주소 | 예 | 예 | 앱 기능 |
| 사용자 ID | 예 | 예 | 앱 기능, 분석 |
| 제품 상호작용(동의한 사용자만) | 예 | 예 | 분석 |
| 기타 데이터 유형(나이·성별) | 예 | 예 | 앱 기능 |

- 충돌 데이터와 광고 데이터는 수집하지 않는다. Sentry 같은 외부 수집 도구는 꺼져 있다.

## 8. 심사 정보
- 로그인 필요: 예.
- **심사용 계정**: 운영자가 운영 Supabase에 이메일 계정을 하나 만든다. 운영 데이터 쓰기라 따로 승인받는다.
  - 비밀번호는 App Store Connect에만 적는다.
  - 만 18세 이상 목표와 샘플 식사·운동·체중 기록을 미리 넣어 둔다.
  - 그 계정의 사용자 ID를 서버 환경변수 `ANALYSIS_QUOTA_EXEMPT_OWNER_IDS`에 넣어, 하루 사진 분석 제한에 걸리지 않게 한다.
- 연락처: 운영자 이름·전화·이메일.
- 메모(영문, 4000바이트 이하):

```
Thank you for reviewing Malcha, a Korean nutrition and workout logging app.

SIGN-IN
Use the demo account above with "이메일로 로그인" (Sign in with email) at the bottom of the sign-in screen. Email sign-up is invite-only, so please use this pre-created account. Sign in with Apple and Kakao login are also available. The demo account is 18+ and already has sample meals, workouts and weight logs.

MAIN FLOW
1. Tap the green "기록" (camera) tab or "음식 사진 찍기" on the Today screen. Sample food photos are fine.
2. Third-party AI consent: the first time the user starts photo analysis, AI chat or a text meal estimate, the app shows a notice titled "AI 기능을 쓰기 전에 한 번만 확인해 주세요". It names Anthropic (Claude) and lists the data that is sent. Nothing is sent to Anthropic before the user taps "동의하고 계속" (Agree and continue). The app asks only once. If the user declines, manual logging and all other features still work. AI can be turned off at any time in 코치 > AI 대화 > AI 설정.
3. The app shows an estimated calorie range, may ask one clarifying question, and lets the user edit values before saving.
Other tabs: 운동 (workout plan and set logging), 변화 (weight trend), 코치 (weekly summary).

THIRD PARTIES
Anthropic (Claude API: food photo and text nutrition estimation, AI chat), Supabase (authentication), Kakao (optional login). Health data is never used for advertising or tracking.

PRIVACY AND ACCOUNT DELETION
Today tab > "개인정보·안전" (Privacy and safety). Users can withdraw health-data consent, turn optional analytics off, delete all app data, or delete the account ("계정 탈퇴", type "탈퇴" to confirm). For Sign in with Apple users, the app re-authenticates with Apple and the server revokes the Apple token after the deletion is accepted.

HEALTH DISCLAIMER
Nutrition values are AI estimates, shown as ranges. Malcha is not a medical device and does not diagnose or treat. The disclaimer appears in the app, the description and the terms. The app is for users 18 and older.

The app is free with no in-app purchases in this version.
```

## 9. 기타 설정
- 수출 규정: 표준 HTTPS만 쓴다. `ITSAppUsesNonExemptEncryption=false`가 빌드에 들어 있다.
- 한국 판매자 정보: 개인 개발자는 이메일이 제품 페이지에 공개된다. 계정 소유자(지인)의 동의를 받고 정한다.
- 콘텐츠 권한: 제3자 콘텐츠 없음.
- Apple 로그인 서버 알림 주소(한국 개발자 필수, 2026-01-01부터): `https://cal-ai-api.vercel.app/webhooks/apple-sign-in`
  - Identifiers의 App ID에서 Sign in with Apple을 설정할 때 넣는다.
  - 서버 변경을 운영에 배포한 뒤에만 동작한다.
- 빌드: Xcode 26 / iOS 26 SDK 이상이어야 한다(2026-04-28부터). EAS `production` 프로필은 `sdk-54` 이미지(Xcode 26.0)를 쓴다.

## 출처
- App Review Guidelines: https://developer.apple.com/app-store/review/guidelines/
- 5.1.2(i) 제3자 AI 공유 명시: https://developer.apple.com/news/?id=ey6d8onl
- 계정 삭제 안내: https://developer.apple.com/support/offering-account-deletion-in-your-app/
- 한국 개발자 Apple 로그인 알림: https://developer.apple.com/news/?id=j9zukcr6
- 연령 등급: https://developer.apple.com/help/app-store-connect/reference/app-information/age-ratings-values-and-definitions/
- 앱 개인정보: https://developer.apple.com/app-store/app-privacy-details/
- 업로드 요건: https://developer.apple.com/news/upcoming-requirements/
- 스크린샷 규격: https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/
- 한국 판매자 정보: https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-korea-compliance-information
