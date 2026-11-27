# 등용문 (deungyongmun)

내 컴퓨터에서 돌아가는 AI 이력서 작업실입니다. 이력서 미리보기에서 고칠 문장을 체크하고 메모를 남기면, AI가 체크한 곳만 고쳐 제안합니다. 제안은 원문과 비교해 보고 수락하거나 거절합니다. 결과는 한글 PDF로 내려받습니다.

> 현재 0.1.0은 뼈대 단계입니다. 이력서 미리보기, 문장 체크와 메모, 한글 PDF 출력이 됩니다. AI 연결, 채용공고 대시보드, 이력서 편집은 다음 단계에서 추가됩니다.

## 설치와 실행

Node.js 22.13 이상이 필요합니다.

```bash
# npm으로 바로 실행
npx deungyongmun

# 또는 전역 설치
npm install -g deungyongmun
deungyongmun

# 또는 소스에서
git clone https://github.com/<owner>/deungyongmun.git
cd deungyongmun
npm install
npm run build
npm start
```

브라우저에서 <http://127.0.0.1:4747> 을 엽니다.

PDF를 처음 만들 때 브라우저가 필요합니다. 설치된 Chrome이나 Edge가 있으면 그것을 쓰고, 없으면 아래 명령을 한 번 실행하세요.

```bash
npx playwright install chromium
```

## 옵션

| 옵션 | 환경변수 | 기본값 | 설명 |
|---|---|---|---|
| `--host` | `HOST` | `127.0.0.1` | 접속을 받을 주소 |
| `--port` | `PORT` | `4747` | 포트 |
| `--data-dir` | `DYM_DATA_DIR` | `~/.deungyongmun` | 이력서와 설정을 저장하는 폴더 |
| `--token` | `DYM_TOKEN` | 자동 생성 | 접속 토큰 (16자 이상) |

## 서버에 올려서 쓰기

기본값은 이 컴퓨터에서만 접속할 수 있는 `127.0.0.1`입니다. 다른 기기에서 접속하려면 주소를 엽니다.

```bash
deungyongmun --host 0.0.0.0
```

이때는 접속 토큰이 반드시 필요합니다. 토큰은 처음 실행할 때 `~/.deungyongmun/auth-token`에 만들어지고, 시작 메시지에 로그인 주소가 나옵니다. 이력서에는 개인정보가 들어 있으니 인터넷에 공개할 때는 HTTPS 리버스 프록시(Caddy, nginx 등) 뒤에 두세요.

## 데이터

모든 데이터는 `--data-dir` 폴더의 SQLite 파일(`deungyongmun.db`)에 저장됩니다. 프로그램을 다시 설치하거나 업데이트해도 데이터는 남습니다. 백업은 이 폴더를 복사하면 됩니다.

## 개발

```bash
npm install
npm run dev        # 웹 http://127.0.0.1:4747 (Vite), API 4748
npm test
npm run typecheck
npm run build
```

구조:

```
bin/            CLI 진입점
src/shared/     이력서 데이터 모델, HTML 렌더러 (미리보기와 PDF가 같이 씀)
src/server/     Hono 서버, 인증, SQLite, PDF
src/web/        React 화면 (왼쪽 탭, 가운데 미리보기, 오른쪽 AI 채팅)
```

## 라이선스

MIT
