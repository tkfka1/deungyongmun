# 登龍門 등용문 (deungyongmun)

[![CI](https://github.com/tkfka1/deungyongmun/actions/workflows/ci.yml/badge.svg)](https://github.com/tkfka1/deungyongmun/actions/workflows/ci.yml)

내 컴퓨터에서 돌아가는 AI 이력서 작업실입니다. 이력서 미리보기에서 고칠 문장을 체크하고 메모를 남기면, AI가 체크한 곳만 고쳐 제안합니다. 제안은 원문과 비교해 보고 수락하거나 거절합니다. 결과는 한글 PDF로 내려받습니다.

## 기능

- **프로필**: 「누가 쓰나요?」에서 프로필을 고릅니다. 프로필마다 이력서, 공고, 지원 현황이 따로이고, PIN으로 잠글 수 있습니다. AI 연결 설정은 함께 씁니다.
- **홈**: 「이어서 다듬기」 배너와 내 이력서, 지원 진행 중, 잘 맞는 공고를 가로 카드 줄로 봅니다.
- **이력서 작업실**: 가운데 미리보기에서 고칠 문장을 눌러 체크하고 메모를 남깁니다. 오른쪽 AI 채팅에 요청하면 AI가 체크한 문장만 고쳐 제안합니다.
- **수정 제안 검토**: 제안은 원문과 단어 단위로 비교해 보여 줍니다. 수락, 거절, 고쳐서 수락 중에서 고르고, 수락하기 전에는 이력서가 바뀌지 않습니다.
- **사실 검증**: 이력서와 대화에 없는 숫자나 기술명이 들어간 제안은 "확인 필요"로 표시하고 일괄 수락에서 뺍니다. 근거가 부족하면 AI가 선택지가 붙은 질문으로 먼저 묻습니다.
- **공고 맞춤**: 공고 탭에서 원티드 공고를 모으거나 직접 붙여 넣고, 내 이력서와 맞는 정도를 점수로 봅니다. "이 공고에 맞춰 이력서 고치기"를 누르면 AI가 공고 요구사항을 기준으로 다듬고, 이력서에 없는 요구사항을 알려 줍니다.
- **지원 현황**: 지원한 회사를 단계별로 관리합니다.
- **내 경력**에서 메모를 AI로 정리하거나 회사, 프로젝트, 기술, 학력, 자격증 등을 직접 추가합니다. 이름을 눌러 세부 내용과 기간을 고치고 원문으로 복원할 수 있습니다. 관계를 설정하면 회사에서 프로젝트로, 사용 기술에서 프로젝트로 이동할 수 있습니다.
- **타임라인**은 입력한 기간을 우선하고, 기간을 지정하지 않은 경우 본문에서 읽은 날짜를 표시합니다. 근무 기간은 시작과 끝을 월 단위로 알 수 있는 경력과 재직 중인 경력을 기준으로 하며 인턴과 입·퇴사 월을 포함하고 겹치는 달은 한 번만 셉니다. 공고 적합도에서는 인턴 경력을 제외합니다.
- **갱신 확인**은 기록된 자격 만료일이 지났거나 90일 이내인 항목을 표시합니다. 만료일을 연도나 월까지만 입력했다면 해당 연도나 월의 마지막 날을 기준으로 합니다. 발급기관의 갱신 여부를 자동 조회하지 않습니다.
- **이력서 초안**은 해당 프로필의 전체 기록을 사용합니다. AI 채팅을 요청하면 선택한 AI에 현재 프로필의 경력 본문과 기간, 연결 정보가 참고 자료로 전달됩니다. 메시지와 공고에 관련된 기록이 우선이며 경력 코멘트와 수정 전 원문은 제외합니다.
- **한글 PDF**: 미리보기와 같은 HTML로 A4 PDF를 만듭니다. Noto Sans KR 폰트가 들어갑니다.

## AI 연결

설정 탭에서 켭니다. 이 컴퓨터에 설치된 CLI는 자동으로 찾습니다.

| 방식           | 제공자                                                                                                                                                                                          | 비용               |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 구독 CLI       | Claude Code, Codex CLI, Grok Build                                                                                                                                                              | 각자의 구독 사용량 |
| 구독 CLI (ACP) | Gemini CLI, Qwen Code, GitHub Copilot CLI, Cursor CLI, Kiro CLI, OpenCode, Kimi, Amp, Auggie, Cline, Kilo, Junie, Factory Droid, Qoder, CodeBuddy, TRAE, Devin, Mistral Vibe, MiniMax, goose 등 | 각자의 구독/계정   |
| API 키         | OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, Upstage Solar, xAI, Mistral, Groq, Together, Moonshot, Zhipu GLM, 직접 입력                                                                    | 사용량 과금        |
| 로컬 모델      | Ollama, LM Studio                                                                                                                                                                               | 무료               |

ACP(Agent Client Protocol) 연결 방식은 [Paseo](https://github.com/getpaseo/paseo)를 참고했습니다.

- CLI 제공자는 사용자가 직접 설치하고 로그인한 공식 CLI를 실행합니다. 등용문은 로그인 정보를 읽거나 저장하지 않습니다.
- CLI는 매번 빈 임시 폴더에서 도구를 끈 채로 실행합니다. ACP 에이전트가 요청하는 파일 읽기·쓰기, 명령 실행은 모두 거절합니다.
- 구독 사용량은 각 서비스의 한도에 포함됩니다. 다른 앱에서 구독을 쓰는 것을 제한하는 서비스도 있으니(예: Anthropic) 각 서비스의 약관을 확인하세요.
- API 키는 데이터 폴더의 SQLite 파일에만 저장되고 화면으로 다시 보내지 않습니다.

## 설치와 실행

Node.js 22.13 이상이 필요합니다.

```bash
git clone https://github.com/tkfka1/deungyongmun.git
cd deungyongmun
npm install
npm run build
npm start          # 또는 node bin/deungyongmun.js --port 4747
```

npm 레지스트리에는 올리지 않습니다. 업데이트는 `git pull && npm install && npm run build` 후 다시 실행하면 됩니다. 데이터는 `~/.deungyongmun`에 있어 그대로 남습니다.

브라우저에서 <http://127.0.0.1:4747> 을 엽니다.

PDF를 처음 만들 때 브라우저가 필요합니다. 설치된 Chrome이나 Edge가 있으면 그것을 쓰고, 없으면 아래 명령을 한 번 실행하세요.

```bash
npx playwright install chromium
```

## 옵션

| 옵션         | 환경변수            | 기본값                        | 설명                          |
| ------------ | ------------------- | ----------------------------- | ----------------------------- |
| `--host`     | `HOST`              | `127.0.0.1`                   | 접속을 받을 주소              |
| `--port`     | `PORT`              | `4747`                        | 포트                          |
| `--data-dir` | `DYM_DATA_DIR`      | `~/.deungyongmun`             | 이력서와 설정을 저장하는 폴더 |
|              | `DYM_USERNAME`      | `admin`                       | 로그인 아이디                 |
|              | `DYM_PASSWORD_FILE` | 데이터 폴더의 `auth-password` | 비밀번호 파일                 |

## 서버에 올려서 쓰기

기본값은 이 컴퓨터에서만 접속할 수 있는 `127.0.0.1`입니다. 다른 기기에서 접속하려면 주소를 엽니다.

```bash
npm start -- --host 0.0.0.0
```

내부망에서 접속할 때는 아이디와 비밀번호로 로그인합니다. 기본 아이디는 `admin`입니다. 초기 비밀번호는 첫 실행 시 데이터 폴더의 `auth-password`에 저장되며 시작 로그에는 파일 경로만 표시됩니다. 로그인 후 설정 → 로그인 계정에서 비밀번호를 바꿀 수 있습니다. 변경하면 다른 브라우저에서 다시 로그인해야 합니다. 이력서에는 개인정보가 들어 있으니 인터넷에 공개할 때는 HTTPS 리버스 프록시(Caddy, nginx 등) 뒤에 두세요.

## MCP와 웹훅

MCP 연결, OAuth와 알림은 [hkaimcp](https://github.com/tkfka1/hkaimcp)를 사용합니다. 알림 도구 이름은 콩그루닷·hkwallet과 같습니다.

**설정 → MCP 연결**에서 클라이언트별 이름을 정해 키를 발급합니다. MCP 클라이언트에 화면의 `/mcp` 주소를 Streamable HTTP로 등록하고 `Authorization: Bearer <키>`를 설정하세요. 도구는 지정된 프로필의 문서, 경력, 공고, 지원 현황을 조회합니다. 키는 발급 직후에 한 번 표시되며 키를 폐기하면 해당 키의 이벤트 구독도 종료됩니다.

웹 화면의 **설정 → 웹훅**에서 수신 주소와 이벤트를 지정하고 테스트 전송 및 최근 전송 이력을 확인할 수 있습니다. 이벤트에는 기록의 식별자만 들어 있으며, `career.updated`처럼 전체 목록을 다시 읽어야 할 때는 빈 데이터 객체가 올 수 있습니다. 이벤트 재시도에는 같은 `webhook-id`가 사용되므로 수신기에서 중복을 확인할 수 있습니다. 외부 수신 주소에는 HTTPS가 필요합니다. 내부망에서는 HTTP도 사용할 수 있습니다.

콩그루닷과 같은 직접 연결을 쓰려면 **설정 → 알림 연결 → 웹훅 추가**에서 에이전트를 선택합니다.

- **Grok Bot**에는 웹훅으로 시작하는 루틴의 **POST to** 주소와 루틴이 발급한 키를 입력합니다.
- **Paseo Hub**에는 웹훅 트리거 주소와 트리거의 **Bearer 키**를 입력합니다.
- **직접 연결**은 표준 서명 웹훅을 사용합니다. 등용문이 발급한 서명 키를 수신기에 등록합니다.

저장하면 바로 연결 테스트를 보내고, 테스트가 성공한 웹훅만 알림을 받습니다. 나중에 **테스트 전송**으로 다시 확인할 수 있습니다. Grok Bot과 Paseo Hub로 직접 전송할 때는 수신기가 발급한 키를 Bearer로 사용하고, 재시도에도 같은 `Idempotency-Key`를 보냅니다. 본문의 `type`은 테스트일 때 `test`, 변경을 알릴 때 `document.created` 같은 이벤트 이름입니다. `id`는 변경된 기록의 식별자이며 기록이 없는 이벤트에서는 전송 식별자입니다. MCP 클라이언트에서는 `get_notification_webhook`, `set_notification_webhook`, `test_notification_webhook`, `remove_notification_webhook`, `list_notification_webhook_failures`, `retry_notification_webhook_delivery`로 이 프로필의 알림을 설정하고 확인합니다. 웹훅 없이 예약 작업으로 확인하는 클라이언트(Meta Muse 등)는 `list_unread_activity`를 부릅니다.

OAuth를 쓰려면 운영자가 `DYM_MCP_ORIGIN`에 MCP 클라이언트가 접근할 수 있는 등용문의 HTTPS 원본 주소를 설정합니다. 등용문 로그인 계정이 활성화되어야 하며, 개발 테스트에는 루프백 HTTP도 사용할 수 있습니다. **설정 → MCP 연결 → OAuth**에서 주소를 복사하고 클라이언트 연결을 시작한 뒤, 등용문에서 프로필을 골라 승인합니다. 이후 같은 화면에서 연결을 해제할 수 있습니다. 기존 Bearer 키도 계속 사용할 수 있습니다. 내부망으로만 운영할 때는 클라이언트가 내부 HTTPS 경로 또는 해당 제품이 지원하는 터널을 통해 MCP와 OAuth 주소에 접근할 수 있어야 합니다.

Grok 자동 연결은 에이전트에서 `prepare_grok_webhook`에 루틴의 POST 주소를 넣고, 반환된 `senderSecret`을 루틴의 `set_sender_secret`에 설정한 다음 `test_notification_webhook`에 provider `grok`과 `replacementId`를 전달합니다. 테스트가 성공하면 새 연결이 활성화됩니다. 같은 주소에서 키를 교체할 때는 `rotateSecret`을 사용할 수 있으며 교체 테스트가 실패하면 기존 연결이 계속 사용됩니다.

MCP에서 `events/list`로 이벤트를 확인한 뒤 `events/subscribe`에 이벤트 `name`과 `delivery: { mode: "webhook", url, secret }`을 보냅니다. 수신기는 서명을 검증하고 `{ "type": "verification", "challenge": "…" }` 확인 요청에 2xx JSON `{ "challenge": "…" }`으로 응답해야 합니다. 응답의 `refreshBefore` 전에 같은 구독을 갱신하거나 `events/unsubscribe`로 종료할 수 있습니다.

수신기는 `whsec_` 뒤의 base64를 디코딩해 서명 키로 사용합니다. 수정하지 않은 요청 본문을 사용해 `webhook-id.webhook-timestamp.rawBody`의 HMAC-SHA256을 계산한 후 `webhook-signature`의 `v1,<base64>` 값과 비교하세요. `webhook-timestamp`는 Unix 초 단위입니다. 본문은 모든 웹훅과 MCP 구독에서 `{ id, type, createdAt }` 형식입니다.

## 데이터

이력서와 제출용 PDF는 `--data-dir` 폴더의 프로필별 SQLite 파일(`deungyongmun.db`)에 저장됩니다. 프로그램을 다시 설치하거나 업데이트해도 데이터는 남습니다. 서비스를 중지하고 프로필별 DB가 있는 `profiles/`를 포함해 데이터 폴더 전체를 복사한 뒤 서비스를 다시 시작하세요. 내 경력 → 경력 기록에 저장한 메모와 관계는 각 프로필의 `deungyongmun.db.career.lbug`에 보관합니다.

프로필을 복사할 때 이력서와 경력은 복제하고 MCP 키, OAuth 승인, 웹훅 연결 정보는 제외합니다. 승인한 MCP 클라이언트는 이력서의 기본 정보와 본문을 조회할 수 있습니다. `get_career`에는 경력 코멘트와 수정 전 원문을 보내지 않습니다.

AI 제공자에 따라 요청 내용이 외부로 전송될 수 있습니다. 이력서 채팅에는 문서 내용과 관련 경력, 대화와 선택한 문장의 메모가 포함됩니다. AI로 메모나 공고를 정리하면 입력한 자료가 전달됩니다.

## 개발

```bash
npm install
npm run dev        # 웹 http://127.0.0.1:4747 (Vite), API 4748
npm run check      # 개인정보 검사, 린트, 디자인 규칙, 타입, 단위 테스트, 빌드
npm run test:e2e   # 브라우저 E2E (처음 한 번 npx playwright install chromium)
```

화면 디자인 규칙은 [AGENTS.md](AGENTS.md)에 있습니다. 부품은 [hkaiservice](https://github.com/tkfka1/hkaiservice)를 씁니다. 구조, 테스트, PR 안내는 [CONTRIBUTING.md](CONTRIBUTING.md)에 있습니다.

## 라이선스

MIT
