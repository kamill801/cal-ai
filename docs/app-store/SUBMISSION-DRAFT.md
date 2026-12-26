# 말차 App Store 첫 제출 초안 (2026-12-25 갱신)

App Store Connect에 그대로 옮겨 적을 값이다. 근거는 2026-12-19와 2026-12-25에 확인한 Apple 문서다(맨 아래 출처).

**제출 시점**: 운영자가 TestFlight에서 직접 써 보고 문제가 없다고 확인한 뒤에만 심사에 제출한다. 그 전에는 App Store Connect에 저장만 하고, 앱 개인정보의 `게시`도 누르지 않는다.

**AI 제공자와 동의 (2026-12-25)**
- 사진 분석, AI 대화, 글로 계산은 Anthropic의 Claude API로 처리한다. 이전에는 OpenAI를 썼다.
- 동의는 AI 기능을 처음 쓸 때 한 번만 받는다. 이 화면에서만 Anthropic과 보내는 정보를 밝히고, 한 번 동의하면 다시 묻지 않는다. 자세한 내용은 `/privacy`에 둔다.
- 이 안내와 동의는 없애지 않는다. App Store 심사 지침 5.1.2(i)가 외부 AI로 개인정보를 보내기 전에 알리고 명시적인 허락을 받으라고 요구한다.
- 서버도 이 동의가 저장된 프로필만 AI로 보낸다. OpenAI 안내에 동의한 기록은 인정하지 않는다.
- `/privacy` 문서 버전은 `2026-12-25.1`다. 첫 동의(건강정보) 문서 버전은 그대로라 기존 사용자에게 건강정보 동의를 다시 받지 않는다.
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

## 2. 키워드 (100바이트 이하, 98바이트)
이름과 부제에 이미 있는 말(사진, 식단, 운동, 기록)은 다시 넣지 않는다.
```
칼로리,다이어트,단백질,탄단지,헬스,홈트,루틴,체중,영양,공복,코치,물,AI
```

## 3. 홍보 문구 (170자 이하, 102자)
```
음식 사진을 고르면 AI가 예상 칼로리와 탄단지를 범위로 알려줘요. 물과 공복 시간, 운동 세트와 체중까지 한곳에 기록하고, 내 기록을 보고 답하는 AI와 다음 한 끼를 정해 보세요.
```

## 4. 설명 (4000자 이하, 1102자)
아래 설명은 다음 원칙으로 썼다.
- 다른 플랫폼은 언급하지 않는다(2.3.10).
- 정확도는 보장하지 않는다(1.4.1).
- 신체 사진처럼 꺼둔 기능은 넣지 않는다(2.3.1).
- 가격은 넣지 않는다.
- 종목 수는 `services/api/app/services/exercise_catalog.py` 기준 109개다.

```
식사부터 운동까지, 매일의 기록을 한곳에서.

말차는 먹은 것과 운동한 것, 몸의 변화를 함께 기록하고 다음 행동을 정하도록 돕는 앱이에요.

■ 사진 한 장으로 식사 기록
음식 사진을 찍거나 고르면 AI가 예상 칼로리와 탄수화물·단백질·지방을 알려줘요. 밥 양처럼 사진만으로 애매한 부분은 한 번 더 물어보고, 이름과 영양값을 직접 고친 뒤 저장할 수 있어요.

■ 사진이 없어도 괜찮아요
· 먹은 음식을 글로 쓰면 칼로리를 계산해요
· 자주 먹는 음식은 '내 음식'에서 골라 바로 기록해요
· 영양값을 알고 있다면 직접 입력해요
· 지난 날짜의 식사도 기록할 수 있어요

■ 오늘 남은 칼로리를 한눈에
나이, 키, 체중, 목표와 활동량으로 하루 목표를 계산해요. 목표는 직접 바꿀 수 있고, 물 섭취량과 공복 시간도 함께 기록해요.

■ 내 기록을 보고 답하는 AI 대화
"오늘 남은 칼로리로 뭘 먹으면 좋을까?"처럼 편하게 물어보세요. 먹은 음식을 말하면 식사 기록으로 정리해 줘요.

■ 운동 계획부터 세트 기록까지
· 운동할 날, 시간, 장비에 맞춰 계획을 만들어요
· 100가지가 넘는 종목에서 골라 나만의 루틴을 만들어요
· 지난번 무게와 횟수를 보면서 세트를 기록해요
· 세트가 끝나면 휴식 시간을 재요
· 최고 기록과 부위별 세트 수를 모아 봐요

■ 변화를 보고 다음 주를 정해요
체중과 섭취 추세, 수면·에너지·근육통 기록을 함께 볼 수 있어요. 주간 코치가 한 주를 정리하고 다음 주에 바꿀 한두 가지를 골라 줘요.

■ 내 정보는 내가 결정해요
AI 기능은 처음 쓸 때 보내는 정보를 안내하고 동의를 받아요. 동의하지 않아도 직접 입력과 운동 기록은 그대로 쓸 수 있어요. 기록 삭제와 계정 탈퇴도 앱 안에서 할 수 있어요.

[이용 전에 확인해 주세요]
· 사진 분석, 글로 계산, AI 대화는 하루에 쓸 수 있는 횟수가 정해져 있어요.
· AI가 알려주는 영양값은 추정치이며 조리법과 실제로 먹은 양에 따라 달라질 수 있어요. AI의 답변은 틀릴 수 있어요.
· 말차는 의료기기가 아니며 질환의 진단·치료·예방을 위한 서비스가 아니에요. 건강에 관한 결정을 하기 전에는 의사 등 전문가와 상담해 주세요.
· 만 18세 이상을 위한 서비스예요.
```

## 5. 스크린샷
파일은 `docs/app-store/screenshots/`에 있다. 세로 JPG, 투명도 없음. 아이패드는 지원하지 않아 필요 없다.

- `iphone-6.3/`(1206×2622): App Store Connect의 **필수** 크기(Dynamic Island 지원 iPhone, 중형)다. 2026-12-25에 7장을 순서대로 올렸고, 다른 iPhone 크기에도 자동으로 쓰인다.
- `iphone-6.9/`(1320×2868): 같은 그림의 대형 크기다. 선택 사항이라 올리지 않았다.

| 순서 | 파일 | 문구 |
| --- | --- | --- |
| 1 | `01-photo.jpg` | 사진 한 장으로 시작하는 식사 기록 |
| 2 | `02-question.jpg` | 애매한 양은 한 번만 물어봐요 |
| 3 | `03-today.jpg` | 오늘 얼마나 먹었는지 한눈에 |
| 4 | `04-chat.jpg` | 내 기록을 보고 답하는 AI 대화 |
| 5 | `05-workout.jpg` | 세트마다 기록하고 쉬는 시간도 챙겨요 |
| 6 | `06-records.jpg` | 최근 운동을 한 화면에 |
| 7 | `07-progress.jpg` | 체중과 섭취 변화를 함께 확인 |

- 0.1.8 앱을 시뮬레이터에서 실행해 찍은 실제 화면이다. 사람과 기록은 가상의 예시다. 상태 막대의 시계는 장면에 맞게 맞췄다.
- 사진 분석 결과와 AI 답변은 Claude Sonnet 5.6이 실제로 낸 답을 그대로 보여준 것이다.
- 이미지 안에 "정확한", "1위" 같은 확인할 수 없는 표현과 가격을 넣지 않는다(2.3.14).
- 화면이 눈에 띄게 바뀌면 다시 찍는다(2.3.3).

## 6. 연령 등급
| 묶음 | 질문 | 답 |
| --- | --- | --- |
| 앱 내 제어 | 보호자 제어 | 아니요 |
| 앱 내 제어 | 연령 확인(Age Assurance) | 아니요. 나이를 직접 입력받을 뿐 확인하지는 않는다. |
| 기능 | 제한 없는 웹 접근 | 아니요. 약관·개인정보·문의 페이지만 연다. |
| 기능 | 사용자 제작 콘텐츠, 소셜 미디어 | 아니요. 기록과 사진은 본인만 본다. |
| 기능 | 메시지 및 채팅 | 아니요. Apple의 정의는 사용자끼리의 대화다. 말차에는 AI와의 1:1 대화만 있고, 심사 메모에 밝힌다. |
| 기능 | 위치 공유, 광고 | 아니요 |
| 성인 주제 | 비속어, 공포, 술·담배·약물, 데이팅 | 없음 |
| 의료 또는 웰니스 | 의료 또는 치료 정보 | 없음. AI 대화는 진단, 증상 해석, 약 조언을 하지 않도록 막아 두었다. |
| 의료 또는 웰니스 | 건강 또는 웰니스 주제 | **예**. 칼로리 기록, 식단·운동 조언이 해당한다. |
| 성적 콘텐츠, 폭력, 확률 기반 활동 | 모든 항목 | 없음 |

- 생성형 AI나 챗봇을 따로 묻는 질문은 Apple 문서에 없다(2026-12-25 확인).
- 마지막에 **더 높은 연령 등급으로 재정의 > 18+**를 고른다. 약관의 최소 연령(만 18세)이 계산된 등급보다 높으면 올려야 한다.
- **영향**: Apple은 18+ 앱을 받을 때 성인 확인을 요청할 수 있다고 안내한다. 한국은 성인용 콘텐츠에 만 19세 이상 확인을 1년에 한 번 요구한다. 그래서 일부 사용자는 설치 전에 성인 인증을 거치거나, 만 18세인데도 받지 못할 수 있다. 한국 문서는 노래·TV·동영상·게임만 적고 있어, 건강 앱에 똑같이 적용되는지는 문서로 확인되지 않았다.
- **저장 결과(2026-12-25)**: 18+로 저장하면 대한민국은 **19+**, 브라질은 A18로 표시된다. 재정의하지 않은 계산 등급은 9+였다.
- 등급을 낮추려면 앱과 약관의 최소 연령부터 바꿔야 한다. 출시 전에 운영자가 정한다.

## 7. 앱 개인정보 (개인정보 라벨)
추적(Tracking): **아니요**. 광고나 데이터 브로커 공유가 없다.

| 데이터 유형 | 수집 | 사용자와 연결 | 목적 |
| --- | --- | --- | --- |
| 건강(키·체중·목표 체중, 식사·영양, 물, 공복 시간, 수면·에너지·근육통) | 예 | 예 | 앱 기능, 제품 맞춤화 |
| 피트니스(운동 계획·루틴·세트·반복·무게·시간·거리) | 예 | 예 | 앱 기능, 제품 맞춤화 |
| 사진 또는 동영상(선택한 음식 사진) | 예 | 예 | 앱 기능 |
| 기타 사용자 콘텐츠(AI 대화 내용, 글로 쓴 식사, 음식 이름·수정값·메모) | 예 | 예 | 앱 기능 |
| 이름(Apple·카카오 제공 시) | 예 | 예 | 앱 기능, 분석 |
| 이메일 주소 | 예 | 예 | 앱 기능, 분석 |
| 사용자 ID | 예 | 예 | 앱 기능, 분석 |
| 제품 상호작용(동의한 사용자만) | 예 | 예 | 분석 |
| 기타 데이터 유형(나이·성별) | 예 | 예 | 앱 기능, 제품 맞춤화 |

- 이름과 이메일에 "분석"을 넣은 이유: 개인정보처리방침이 운영자용 이용 현황에도 쓴다고 밝힌다.
- Anthropic은 받은 요청을 보통 30일 안에 지운다. 바로 지우지 않으므로 AI로 보내는 사진, 글, 기록 요약도 수집으로 신고한다.
- 위치, 연락처, 검색 기록, 구입 내역, 기기 ID, 진단 데이터, 광고 데이터는 수집하지 않는다. Sentry 같은 외부 수집 도구는 꺼져 있다.
- App Store Connect에서는 **저장까지만** 하고 `게시`는 누르지 않는다.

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
Without a photo, meals can be logged from the Today screen with 글로 계산 (text estimate), 내 음식 (saved foods) or 직접 입력 (manual entry). Water and fasting time are logged on the same screen.
Other tabs: 운동 (workout plan, routines, set logging, rest timer, records), 변화 (weight and calorie trends), 코치 (AI chat and weekly summary).

AI CHAT
코치 > AI 대화 is a one-to-one chat with an AI model. There is no messaging between users and no public or shared content. The AI is instructed not to diagnose or give medication advice and to suggest seeing a doctor. AI features have daily usage limits; the demo account is exempt from the photo limit.

THIRD PARTIES
Anthropic (Claude API: food photo and text nutrition estimation, AI chat), Supabase (authentication), Kakao (optional login). Health data is never used for advertising or tracking.

PRIVACY AND ACCOUNT DELETION
Today tab > "개인정보·안전" (Privacy and safety). Users can withdraw health-data consent, turn optional analytics off, delete all app data ("내 앱 데이터 모두 삭제"), or delete the account ("계정 탈퇴", type "탈퇴" to confirm). For Sign in with Apple users, the app re-authenticates with Apple and the server revokes the Apple token after the deletion is accepted.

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
- 18+ 앱의 성인 확인: https://support.apple.com/en-us/125662
- 대한민국 연령 확인: https://support.apple.com/ko-kr/118395
- 대한민국 연령 등급 변경(2026-08-12): https://developer.apple.com/news/?id=oj3r9pvw
- App Review Guidelines: https://developer.apple.com/app-store/review/guidelines/
- 5.1.2(i) 제3자 AI 공유 명시: https://developer.apple.com/news/?id=ey6d8onl
- 계정 삭제 안내: https://developer.apple.com/support/offering-account-deletion-in-your-app/
- 한국 개발자 Apple 로그인 알림: https://developer.apple.com/news/?id=j9zukcr6
- 연령 등급: https://developer.apple.com/help/app-store-connect/reference/app-information/age-ratings-values-and-definitions/
- 앱 개인정보: https://developer.apple.com/app-store/app-privacy-details/
- 업로드 요건: https://developer.apple.com/news/upcoming-requirements/
- 스크린샷 규격: https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/
- 한국 판매자 정보: https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-korea-compliance-information
