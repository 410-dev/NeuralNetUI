# NeuralNetUI 가상 컴퓨터

모델이 직접 쓰는 "내 컴퓨터"입니다. 리눅스(LXC·Docker·실제 컴퓨터)나 macOS에 설치하면 NeuralNetUI의
**설정 > MCP·가상 컴퓨터**에 등록해 다음을 쓸 수 있습니다.

| 기능 | 도구 |
| --- | --- |
| 컴퓨터 정보 (OS, 배포판, GUI 여부, 브라우저, 작업 공간) | `computer_info` |
| 셸 스크립트 실행 (끝날 때까지 대기, 진행 상황 전송) | `shell_run` |
| 백그라운드 작업 (시작·출력 읽기·목록·종료) | `shell_start`, `shell_output`, `shell_jobs`, `shell_kill` |
| 화면 캡처, 마우스, 키보드 (GUI가 있을 때만) | `screen_capture`, `mouse`, `keyboard` |
| 앱을 요소(버튼·메뉴·입력란) 단위로 읽고 조작 (1.3.0, Full Computer) | `desktop_snapshot`, `desktop_click`, `desktop_set_value` 등 `desktop_*` |
| 개인 저장소와 파일 주고받기 (NeuralNetUI가 제공) | `copy_to_storage`, `copy_from_storage` |
| 브라우저 | 등록하면 NeuralNetUI가 브라우저 도구(`browser_*`)를 이 컴퓨터의 도구로 함께 제공하고, 이 컴퓨터의 Obscura(스텔스, 렌더링 포함)에서 실행합니다. 셸에서 직접 부를 때는 `obscura --stealth fetch URL --storage-dir DIR` 처럼 `--storage-dir`를 하위 명령 뒤에 둡니다(앞에 두면 무시됨) |
| 브라우저 쿠키 (1.1.0) | 계정마다 쿠키 하나를 모든 채팅·에이전트가 함께 씁니다(`~/.neuralnetui/browser/account/cookies.json`, 이 컴퓨터에만 저장). 브라우저 세션은 이 프로필의 복사본에서 일하다가 닫힐 때 바뀐 쿠키만 되돌려 합치고(동시에 열린 세션이나 그사이의 수정은 덮어쓰지 않음) 작업 폴더를 지웁니다. NeuralNetUI의 **설정 > MCP·가상 컴퓨터 > Cookies**에서 cookies.txt(Netscape 형식)로 보고 고칩니다(`GET`/`PUT /browser-cookies`). 시작할 때 예전 버전의 대화별 프로필과 남은 작업 폴더를 지웁니다 |

NeuralNetUI 계정마다 작업 공간이 따로 생깁니다. 리눅스에서 root로 실행하면 계정마다 별도 리눅스 사용자
(`nnui-…`)와 홈 폴더를, 그 밖에는 폴더를 씁니다. 같은 컴퓨터를 여러 사람이 등록해도 서로의 파일이 보이지 않습니다.

- **작업 공간 안의 파일은 그 계정으로만 다룹니다 (1.6.0).** 서버가 root로 실행되어도 브라우저 프로필, 쿠키, 파일 전송을 계정 권한으로 처리하므로, 계정이 만든 링크로 다른 파일에 닿을 수 없습니다.
- **Docker 컨테이너를 다시 만들어도 홈 폴더의 주인은 그대로입니다 (1.6.0).** 시작할 때 `/home`에 남은 작업 공간의 계정을 원래 번호로 되살립니다.
- **명령을 멈추면 컴퓨터에서도 끝납니다 (1.6.0).** 대화에서 중지하거나 연결이 끊기면 `shell_run`이 시작한 프로그램을 모두 끝냅니다. `shell_start`로 시작한 작업은 계속 실행됩니다.
- **작업 기록 한도 (1.6.0).** 끝난 백그라운드 작업은 계정마다 최근 50개만 남기고, 작업 하나의 로그는 64MB까지만 둡니다.

## 설치

### NeuralNetUI에서 연결 (1.4.0, 권장)

**설정 > 컴퓨터**에서 종류를 고르고 명령어를 복사해 그 컴퓨터의 터미널에 붙여 넣습니다. 주소, 키, 포트, 터널이 필요 없습니다.

| 종류 | 옵션 | 내용 |
| --- | --- | --- |
| Full Computer (권장) | `--full` | 데스크톱과 Google Chrome. Docker가 있으면 Docker로(빈 공간 8GB), 없으면 Ubuntu·Debian에 직접(3.5GB) 설치합니다. `--docker`, `--native`로 고를 수 있어요. |
| 가벼운 모드 | `--light` | 셸, 파일, Obscura 브라우저 |
| Mac·기존 컴퓨터 | `--gui` | 지금 쓰는 컴퓨터의 화면·마우스·키보드까지 (리눅스는 X11만) |

- **연결 방향:** 컴퓨터가 NeuralNetUI로 먼저 접속해 연결을 하나 열어 두고(`/api/computers/link`, WebSocket), NeuralNetUI의 요청이 그 연결로 들어옵니다. 끊기면 자동으로 다시 붙습니다.
- **일회용 코드:** 명령어의 `--code`는 1시간 동안 한 번만 쓸 수 있고, 컴퓨터는 이 코드를 자기만의 비밀값으로 바꿔 `link.json`(권한 600)에 저장합니다.
- **다른 사람이 쓸 컴퓨터:** 설치가 끝나면 연결 링크(7일, 한 번)가 나옵니다. 받은 사람이 로그인해 **연결**을 누르면 그 계정의 컴퓨터가 됩니다.
- **공개 주소는 HTTPS만:** `http://`는 내부망과 Tailscale 주소에서만 됩니다.

### 주소와 키로 연결 (리눅스 systemd / macOS launchd)

`설정 > 컴퓨터 > 고급`에서 등록하는 예전 방식입니다. NeuralNetUI에 접속할 수 없는 컴퓨터에 씁니다.

```bash
curl -fsSL https://<NeuralNetUI 주소>/api/vm/install | sudo bash -s -- --tunnel-token '<토큰 또는 cloudflared 명령 전체>'
```

| 옵션 | 뜻 |
| --- | --- |
| `--tunnel-token` | Cloudflare Tunnel 토큰. 대시보드의 `cloudflared service install …` 명령을 통째로 넣어도 토큰만 골라 씁니다 |
| `--bind 0.0.0.0` | 터널 없이 같은 네트워크에서 직접 접속 (기본 127.0.0.1) |
| `--port` | 포트 (기본 8765) |
| `--gui` | 화면·입력 도구 설치 (리눅스: xdotool, ImageMagick / macOS: cliclick) |
| `--key` | 키를 직접 지정 (기본: 새로 만들어 출력) |
| `--no-browser` / `--no-service` | Obscura 설치 생략 / 서비스 등록 생략 |

끝나면 주소와 키가 출력됩니다. Cloudflare 대시보드에서 터널의 공개 호스트명을 `http://localhost:8765`로 연결하고,
NeuralNetUI에는 `https://<호스트명>/mcp`와 키를 넣습니다.

### Docker (Ubuntu 26.04)

```bash
cd vm-agent
NNUI_VM_KEY=... CLOUDFLARE_TUNNEL_TOKEN='...' docker compose up -d --build        # 화면 없음
GUI=1 NNUI_VM_KEY=... CLOUDFLARE_TUNNEL_TOKEN='...' docker compose up -d --build  # XFCE 데스크톱 포함
```

`NNUI_VM_KEY`를 비우면 키를 만들어 로그(`docker compose logs vm`)와 `/var/lib/neuralnetui-vm/key`에 남깁니다.

### Full Computer (데스크톱 + Google Chrome)

`vm-agent/full-computer`(서브모듈, [FullComputer](https://github.com/410-dev/FullComputer))는 XFCE 데스크톱과 Google Chrome을 갖춘 가상 컴퓨터예요. Docker나 LXC에서 돌릴 수 있어요.

- **브라우저:** `browser_*` 도구가 Obscura 대신 그 컴퓨터의 실제 Chrome을 써요. [NoHeadless](https://github.com/410-dev/NoHeadlessMCP)로 연결되고, 채팅마다 자기 탭을 씁니다.
- **함께 쓰기:** Claude나 ChatGPT 같은 다른 AI도 같은 컴퓨터를 MCP(`/mcp`, OAuth)로 함께 써요.
- **사람용 화면:** 웹 데스크톱(`/desktop/`)으로 화면을 보고 직접 조작할 수 있어요.
- **등록:** 주소는 `https://<호스트>/vm/mcp`이고, 키는 처음 시작할 때 출력됩니다.

```bash
git submodule update --init --recursive vm-agent/full-computer
cd vm-agent/full-computer && scripts/build-local.sh && docker compose up -d
```

이 서버를 Full Computer처럼 쓰게 하는 설정 (1.2.0, `NNUI_VM_AGENT_DESKTOP`은 1.3.0, 링크와 VNC는 1.4.0):

| 환경 변수 | 뜻 |
| --- | --- |
| `NNUI_VM_SHARED_USER=<계정>` | 호출자마다 작업 공간을 나누지 않고, 모든 호출자가 이 리눅스 계정의 홈, 화면, 브라우저를 함께 씁니다. |
| `NNUI_VM_BROWSER=noheadless` | `/browser/<세션>`이 NoHeadless 게이트웨이(`NNUI_VM_NOHEAD_URL`, 키는 `NNUI_VM_NOHEAD_KEY` 또는 `NNUI_VM_NOHEAD_KEY_FILE`)로 실제 Chrome을 써요. 쿠키는 Chrome이 직접 관리해서, `/browser-cookies`는 409(`browser_managed`)를 돌려줍니다. |
| `NNUI_VM_LINK_FILE=<경로>` | NeuralNetUI 연결 정보를 두는 파일 (기본: 설정 파일 옆의 `link.json`) |
| `NNUI_VM_VNC_PORT=<포트>` | 이 컴퓨터의 VNC 포트(127.0.0.1). NeuralNetUI의 **화면 열기**가 이 화면을 보여 줍니다. |
| `NNUI_VM_AGENT_DESKTOP=<경로>` | [agent-desktop](https://github.com/vercel-labs/agent-desktop) 실행 파일로 `desktop_*` 도구를 제공합니다. 서버 환경에 데스크톱 세션의 `DISPLAY`와 `DBUS_SESSION_BUS_ADDRESS`가 있어야 하고, 명령을 실행하는 계정이 그 데스크톱의 주인이어야 해요. |

## 보안

- 모든 요청에 `Authorization: Bearer <키>`가 필요합니다. 키는 설정 파일(권한 600)에만 저장됩니다.
- 셸·마우스·키보드와 앱을 바꾸는 `desktop_*` 도구는 NeuralNetUI에서 기본으로 "항상 묻기"입니다. 도구 권한에서 바꿀 수 있습니다.
- 파일 전송은 작업 공간(홈 폴더) 밖으로 나갈 수 없습니다.
- 명령에는 서버 환경 변수 중 꼭 필요한 것(`PATH`, 언어, 화면, 프록시 등)만 전달합니다. 터널 토큰과 접속 키는 전달하지 않습니다 (1.6.0).
- Obscura와 cloudflared는 정해 둔 버전만 내려받고 SHA-256을 확인합니다. 버전을 올릴 때는 `install.sh`와 `Dockerfile`을 함께 고치세요.
