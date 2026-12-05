# 회사 CI Mac에서 iOS 앱의 HTTPS 요청 확인하기

CI Mac 한 대에서 tapflow와 iOS Simulator를 함께 실행하는 최초 설치 절차다. **Simulator를 사용할 macOS 계정으로 로그인**하고 그 계정의 터미널에서 진행한다. 팀원은 브라우저만 있으면 된다.

준비물은 Xcode와 iOS Simulator 런타임, Node.js 22 이상과 npm, Python 3.12 이상(`venv`, `pip` 포함), **iOS Simulator용으로 빌드한 실제 앱의 `.app`**이다. 아래 명령은 같은 터미널에서 순서대로 실행한다.

## 1. 포크 브랜치 설치

```sh
git clone --branch codex/ios-network-inspection --single-branch https://github.com/kyungtaek/tapflow.git tapflow-inspection
cd tapflow-inspection
npm exec --yes --package=pnpm@9.15.1 -- sh -ec 'pnpm install --frozen-lockfile && pnpm build'
```

이후에는 이 디렉터리에서 방금 빌드한 CLI를 실행한다.

## 2. QA Simulator에 회사 Mac의 CA 설치

```sh
xcrun simctl list devices available
```

앱을 설치할 **전용 QA Simulator의 UDID**를 복사한다. 아래 첫 줄의 값을 복사한 UDID로 바꾼다.

```sh
UDID='복사한-Simulator-UDID'
xcrun simctl bootstatus "$UDID" -b
```

다음 명령으로 이 Mac에서 쓸 CA를 한 번 생성한다. 마지막 줄에 나오는 SHA-256 지문의 `=` 뒤 값을 복사한다. 기존 설치라면 이미 발급한 CA와 그 지문을 사용한다.

```sh
scripts/network-inspection/create-ca.sh
```

아래 첫 줄의 값을 복사한 지문으로 바꿔 설치한다. 공개 인증서는 지정한 Simulator에 들어가고, 서명용 개인키는 CI Mac의 `~/.tapflow/inspection-pki/`에 보관된다.

```sh
FINGERPRINT='복사한-SHA256-지문'
scripts/network-inspection/install-ca.sh "$UDID" "$HOME/.tapflow/inspection-pki/ca.pem" "$FINGERPRINT"
```

## 3. 수집기와 tapflow 실행

```sh
PYTHON=python3.12 scripts/network-inspection/setup-collector.sh --start
export TAPFLOW_INSPECTION_SOCKET="$HOME/.tapflow/inspection-pki/agent.sock"
TAPFLOW_AUDIO=off node packages/cli/bin/tapflow.js start --platform ios --device "$UDID"
```

Python 실행 파일 이름이 다르면 첫 줄의 `python3.12`를 설치된 3.12 이상 인터프리터 경로로 바꾼다. 수집기는 로그인 시 자동 실행된다. tapflow 터미널은 검증이 끝날 때까지 열어 둔다. 이후 CI 서비스에서 tapflow를 시작할 때도 같은 macOS 계정과 `TAPFLOW_INSPECTION_SOCKET` 환경 변수를 사용한다.

## 4. 실제 API 도메인이 수집기를 경유하도록 설정

CI Mac에서 **시스템 설정 → 네트워크 → 사용 중인 연결 → 세부사항 → 프록시**를 열고 기존 설정을 기록한다. 이 단계는 호스트 네트워크에 적용된다.

- **직접 인터넷에 연결하는 전용 QA Mac**에서는 **자동 프록시 구성**을 켜고 `http://127.0.0.1:4000/tapflow-inspection.pac`을 입력해 적용한다. 방금 실행한 tapflow가 이 파일을 제공한다.
- **회사 프록시나 PAC를 사용하는 Mac**에서는 기존 설정을 유지하고, 네트워크 담당자가 실제 QA API 도메인만 `PROXY 127.0.0.1:49181`로 보내도록 기존 PAC에 규칙을 추가한다. 다른 도메인은 기존 경로를 사용한다. [도메인 규칙 예시](./qa-domains.pac)

## 5. 실제 앱의 HTTPS 요청 확인

1. CI Mac에서 [tapflow 대시보드](http://localhost:4000)를 연다. 처음이면 관리자 계정을 만들고 로그인한다. **Settings → Default → Allow network inspection**을 켠다.
2. **App Center → Upload build**에서 Simulator용 `.app.zip`을 올린다. `.app`만 있다면 터미널을 하나 더 열고 아래처럼 압축한다. 파일 경로는 실제 빌드 경로로 바꾼다.

   ```sh
   ditto -c -k --norsrc --keepParent "/실제/빌드/경로/MyApp.app" "$HOME/MyApp.app.zip"
   ```

3. 올린 빌드에서 **Start QA**를 누르고 회사 CI Mac과 2단계의 Simulator를 선택한다. 앱을 설치한 뒤 시뮬레이터 오른쪽 도구 패널에서 **Network traffic** 탭을 열어 **Listening for requests**를 확인한다. **App logs** 탭으로 옮겨도 수집은 계속된다. 패널 오른쪽 아래 손잡이를 끌면 너비와 높이를 바꿀 수 있다. 손잡이에 키보드 포커스를 두고 화살표 키로도 조절할 수 있다.
4. 앱에서 QA 서버를 새로 호출하는 동작을 한 번 수행한다. 예를 들어 목록을 새로 고친 뒤 패널에서 API 도메인으로 필터링한다. **방금 호출한 HTTPS URL, 예상한 상태 코드, Response body의 데이터**가 일치하면 확인이 끝난다. 본문 확인에는 작은 JSON을 반환하는 API가 적합하다.

패널이 안 보이면 Admin 설정과 tapflow 프로세스의 소켓 환경 변수를 확인한다. 패널이 비어 있으면 열린 상태에서 앱을 다시 실행해 새 연결을 만들고, API 호스트가 PAC를 경유하는지 확인한다. 보고타에서 검증한 경로는 포그라운드 `URLSession`이다. 인증서 핀닝을 적용한 API나 자체 프록시 정책을 쓰는 네트워크 라이브러리는 동작이 다를 수 있다.

**샘플 앱으로 확인하려면** 저장소 루트에서 `scripts/network-inspection/sample/build.sh`를 실행하고 출력된 `Probe.app.zip`을 올린다. **Probe 1.1 · build 3**는 실행할 때 한 번, **Send HTTPS request**를 누를 때마다 한 번 `https://jsonplaceholder.typicode.com/todos/1`부터 3번까지 차례로 조회한다. 패널을 열고 버튼을 눌러 앱에 표시된 경로와 HTTP 상태, JSON 본문을 패널의 응답과 비교한다. 이 샘플은 자체 요청을 로컬 수집기로 보내므로 샘플만 시험할 때는 4단계를 생략할 수 있다. 공개 예제 API에 접속할 수 있는 환경이 필요하다.

시범 운영을 마칠 때는 **Allow network inspection**을 끄고 4단계에서 기록한 프록시 설정을 복원한다.
