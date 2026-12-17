# 기여하기

등용문에 관심 가져 주셔서 고맙습니다. 버그 제보, 문구 수정, 새 AI 제공자, 화면 개선 모두 환영합니다. 작은 PR일수록 빨리 합쳐집니다.

## 시작하기

Node.js 22.13 이상이 필요합니다.

```bash
git clone https://github.com/tkfka1/deungyongmun.git
cd deungyongmun
npm install
npm run dev        # 화면 http://127.0.0.1:4747 (Vite), API 4748
```

개발 서버는 `~/.deungyongmun`의 실제 데이터를 씁니다. 따로 시험하려면 `npm run build && node bin/deungyongmun.js --data-dir /tmp/dym-dev`로 띄우세요.

## 확인 명령

| 명령                    | 하는 일                                                                  | CI                                        |
| ----------------------- | ------------------------------------------------------------------------ | ----------------------------------------- |
| `npm run check`         | 개인정보 검사부터 빌드까지 한 번에                                       |                                           |
| `npm run check:privacy` | Git에 추가한 파일의 경로, 원본 문서, 연락처, 인증 키 검사                | ✓                                         |
| `npm run lint`          | Biome 린트와 포맷 검사. 고치려면 `npm run format`                        | ✓                                         |
| `npm run check:ui`      | 화면 코드가 hkaiservice 규칙을 지키는지 (색 토큰, 이모지, 기본 대화상자) | ✓                                         |
| `npm run typecheck`     | 화면, 서버, 테스트 코드 타입 검사                                        | ✓                                         |
| `npm test`              | 서버와 공용 코드 단위 테스트 (`src/**/*.test.ts`)                        | Ubuntu · macOS · Windows, Node 22.13 · 24 |
| `npm run test:e2e`      | 브라우저 E2E: 데스크톱, 모바일, 접근성(axe), 라이트·다크                 | ✓                                         |
| `npm run test:smoke`    | npm 패키지로 묶어 설치하고 실행되는지                                    | ✓                                         |

E2E는 처음 한 번 `npx playwright install chromium`이 필요하고, 실행 전에 `npm run build`를 해 둡니다. E2E 서버(`e2e/server.ts`)는 실제 서버 코드에 **가짜 AI**만 끼워 넣으므로 AI 계정 없이 제안·수락 흐름까지 시험합니다. 테스트마다 데이터가 초기화됩니다.

화면만 바꿨는데 E2E가 실패하면 `npx playwright test --ui`로 단계별 화면을 볼 수 있습니다. CI에서 실패하면 Actions 실행 화면의 `playwright-report` 아티팩트에 스크린샷과 trace가 있습니다.

## 구조

```
bin/            CLI 진입점
src/shared/     이력서 데이터 모델, HTML 렌더러 (미리보기와 PDF가 같이 씀)
src/server/     Hono 서버, 인증, SQLite, PDF
  ai/           AI 제공자(CLI·ACP·API), 수정 제안, 사실 검증
  jobs/         공고 수집(원티드), 적합도 점수, 지원 현황
  profile/      이력서 편집·가져오기
src/web/        React 화면 (hkaiservice 셸: 메뉴 | 화면 | AI 채팅)
  ui/           공용 부품: 아이콘, 대화상자, 배너, 이력서 미리보기, 해시 주소
e2e/            Playwright 테스트와 가짜 AI 테스트 서버
scripts/        개발용 스크립트
```

## 화면을 바꿀 때

화면은 登龍門 디자인(어두운 바탕, 넷플릭스식 흐름)을 따르고, 부품은 [hkaiservice](https://github.com/tkfka1/hkaiservice)를 씁니다. [AGENTS.md](AGENTS.md)의 규칙을 먼저 봐 주세요. 자주 걸리는 것:

- 색, 그라데이션, 글꼴 값은 `src/web/theme.css`의 토큰으로만 정하고, 다른 곳은 `var(--dym-*)`, `var(--hk-*)`만 씁니다.
- 한 화면에 주 버튼(`hk-btn--primary`)은 하나입니다. 지우는 동작은 확인 대화상자(`useDialogs().confirm`)를 거칩니다.
- 입력칸은 흰 패널 안에 두고, 보이는 라벨을 붙입니다.
- 문구는 합니다체로 씁니다. 버튼은 동작을 이름으로 씁니다(「변경 사항 저장」, 「확인」 말고). 오류는 무엇이 안 됐고 어떻게 하면 되는지 적습니다.
- 아이콘은 `src/web/ui/Icon.tsx`의 SVG를 씁니다. 이모지는 쓰지 않습니다.

화면을 바꾼 PR에는 1440px과 390px 폭 스크린샷을 붙여 주세요.

## AI 제공자 추가

`src/server/ai/catalog.ts`에 항목을 추가합니다. CLI 제공자는 **도구를 끈 채, 빈 임시 폴더에서** 한 번 답만 받도록 실행해야 합니다. 사용자의 파일을 읽거나 명령을 실행할 수 있는 설정은 받지 않습니다. 구독 약관이 다른 앱 사용을 제한하면 `caution`에 적어 주세요.

## 이런 기여도 좋습니다

- 문구 다듬기: 어색한 한국어, 너무 긴 안내
- 접근성: 키보드로 안 되는 곳, 스크린 리더가 이상하게 읽는 곳
- 공고 사이트 추가 (`src/server/jobs/`): 원티드 외 사이트. 사이트 약관과 robots.txt를 지켜 주세요.
- 테스트 추가: 버그를 고칠 때 그 버그를 잡는 테스트를 함께 넣어 주세요.

## 커밋과 PR

- 커밋 메시지는 `feat:`, `fix:`, `docs:`, `test:`, `chore:` 같은 접두사를 붙이고 한국어나 영어로 짧게 씁니다.
- PR은 하나의 목적만 담아 주세요. 포맷만 바꾸는 변경은 따로 보내 주세요.
- CI가 모두 통과해야 합칩니다.

## 개인정보

이력서는 개인정보입니다. 이슈, PR, 스크린샷, 테스트 픽스처에는 예시 이력서(`src/shared/sample.ts`의 가상 인물)만 써 주세요.

`git add` 후 `npm run check:privacy`로 스테이징한 내용을 확인합니다. 실패하면 파일명과 본문 대신 Git 객체 ID가 표시됩니다. 로컬에서 `git ls-files --stage` 또는 `git log --oneline`으로 해당 ID를 찾을 수 있습니다. 예시 연락처에는 `example.com`과 `010-0000-0000`을 쓰세요. 이미지, 임의의 실명과 문서 내용은 직접 검토해야 합니다.

커밋 전 검사는 Git의 `pre-commit` 훅에서 `node scripts/check-privacy.mjs`를 실행합니다. 푸시할 커밋 전체를 확인하려면 `pre-push` 훅에서 `node scripts/check-privacy.mjs --pre-push`를 실행하고 Git의 표준 입력을 그대로 넘깁니다. 중간 커밋에서 삭제한 파일도 검사합니다. CI는 푸시 후에 실행되므로 공개 전에는 로컬 검사를 권장합니다.

추가로 보호할 이름이나 문구는 저장소 밖의 비공개 파일에 한 줄씩 적고 로컬에서만 `DYM_PRIVACY_FILE` 환경 변수에 해당 경로를 지정할 수 있습니다. 이 파일과 실제 사용자 데이터를 CI에 넣지 마세요.
