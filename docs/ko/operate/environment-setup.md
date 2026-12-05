---
title: 환경 준비
description: "tapflow doctor로 Mac의 환경을 확인하고 tapflow setup으로 빠진 항목을 설치하세요. iOS에는 Xcode와 시뮬레이터 런타임이, Android에는 JDK, Android SDK, AVD가 필요합니다."
---

# 환경 준비

tapflow에서 기기를 실행하는 Mac에는 iOS 시뮬레이터용 Xcode와 Android 에뮬레이터용 Android SDK가 필요합니다. `tapflow doctor`로 설치된 항목과 빠진 항목을 확인할 수 있으며 `tapflow setup`은 빠진 항목 대부분을 설치합니다. 이 페이지는 Mac 기준입니다. Windows PC에서도 `tapflow setup android`와 `tapflow doctor android`를 쓸 수 있으며([시스템 요구사항 → Windows](/ko/operate/requirements#windows)), setup은 SDK 설정을 셸 파일 대신 사용자 환경 변수에 씁니다.

## tapflow doctor로 확인 {#tapflow-doctor}

```sh
tapflow doctor
```

인자 없이 실행하면 Mac에서는 iOS를, 모든 머신에서는 Android를 확인합니다. 따라서 iOS에만 사용하는 Mac에서는 Android SDK가 없으면 검사에 실패합니다. 한 플랫폼만 확인하려면 플랫폼을 인자로 넘기세요.

```sh
tapflow doctor ios
tapflow doctor android
```

| 영역 | 확인 항목 |
|------|--------|
| 공통 | Node.js 버전, 포트 4000의 사용 가능 여부 |
| iOS | Xcode, `xcrun simctl`, 사용 가능한 시뮬레이터, 네트워크 필터의 설치 여부와 버전, 네트워크 훅과 심볼, Lean 모드 |
| Android | Android SDK, `adb`, `aapt`(build-tools), AVD, Lean 모드 |

각 줄에는 **✓**(준비 완료), **⚠**(주의 필요), **✗**(실패) 중 하나가 표시됩니다. <strong>✗</strong>가 있을 때만 명령이 코드 `1`로 종료되며 경고만 있으면 `0`으로 종료됩니다.

- 시뮬레이터나 AVD가 없으면 경고가 표시되며 doctor를 실행할 때 기기가 실행 중일 필요는 없습니다.
- Xcode가 없거나 Xcode를 개발자 디렉터리로 선택하지 않았다면 iOS 항목에서는 Xcode, 네트워크 필터, 네트워크 훅만 확인합니다.
- Android SDK에 `cmdline-tools/latest`가 있어야 SDK를 찾은 것으로 판단합니다. `tapflow setup android`가 이 도구를 설치합니다.
- 포트 검사는 설정한 포트와 관계없이 항상 4000을 확인합니다. 릴레이가 이미 4000에서 실행 중이면 해당 줄이 실패하고 명령이 `1`로 종료됩니다. 릴레이를 중지한 상태에서 doctor를 실행하세요.

자동화에 사용할 때는 `--json`이 결과를 JSON으로 출력하고 같은 방식으로 종료됩니다.

```sh
tapflow doctor --json
```

## tapflow setup으로 설치 {#tapflow-setup}

<VideoPlayer src="/media/tapflow-setup.mp4" />

```sh
tapflow setup ios
tapflow setup android
```

인자 없이 실행하면 `tapflow setup`은 Mac에서 iOS를 설정하고 `adb`가 이미 설치된 경우에만 Android를 설정합니다. `adb`가 설치되지 않은 상태에서 터미널로 setup을 실행하면 <strong>Also set up Android? (adb not found)</strong>라고 묻습니다.

터미널에서 실행하면 setup은 대부분의 항목을 설치하기 전에 진행할지 묻고 설치합니다. 입력과 출력이 모두 터미널이어야 합니다. 파이프로 연결하거나 리디렉션하면(`tapflow setup | tee log` 또는 CI에서 실행하는 경우) 아무 작업도 하지 않고 빠진 단계마다 명령을 출력합니다. 남은 단계가 있으면 `1`로 종료됩니다. 빠진 것이 없는 환경이면 `0`으로 종료됩니다. 마지막에는 **SETUP COMPLETE**를 출력하거나 **SETUP INCOMPLETE**와 함께 남은 단계를 출력합니다.

### iOS {#ios}

1. **Homebrew**: 없으면 설치합니다.
2. **Xcode**: setup은 Xcode를 설치할 수 없어 App Store를 열어 줍니다. 거기서나 [Apple 개발자 사이트](https://developer.apple.com/xcode/)에서 Xcode를 설치한 뒤 Enter를 눌러 계속하세요.
3. **Xcode 활성화**: 필요할 때 Xcode를 개발자 디렉터리로 선택하기 전에 묻고 라이선스에 동의하고 최초 실행 설정을 진행하기 전에 한 번 묻습니다. 두 작업 모두 관리자 비밀번호가 필요합니다.
4. **시뮬레이터 런타임**: 시뮬레이터가 아직 없으면 다운로드합니다.
5. **오디오 권한**: 시뮬레이터 오디오에 필요한 권한을 미리 요청합니다([오디오](/ko/testing/audio#permission-one-time)).
6. **네트워크 확장**: iOS 네트워크 제어에 필요한 시스템 확장을 설치하며 macOS에서 승인을 요청합니다. 터미널 밖에서는 설치하지 않으므로 나중에 `tapflow migrate net-filter`를 실행합니다. [iOS 네트워크 확장](/ko/operate/network-extension)을 참고합니다.

### Android {#android}

1. **Homebrew**: 없으면 설치합니다.
2. **JDK**: JDK를 찾지 못하면 Homebrew로 Temurin을 설치합니다.
3. **Android SDK**: `~/Library/Android/sdk`에 명령줄 도구, platform-tools, 에뮬레이터, build-tools, android-35 시스템 이미지로 SDK를 구성하고 SDK 라이선스에 동의합니다. 이 단계는 먼저 묻지 않습니다. Android Studio 앱은 필요하지 않습니다.
4. **AVD**: AVD가 하나도 없으면 먼저 묻고 폼 팩터마다 하나씩 최대 네 개를 만듭니다. `tapflow-compact`, `tapflow-phone`, `tapflow-large`, `tapflow-tablet`입니다. AVD가 하나라도 있으면 만들지 않습니다.

setup은 사용하는 셸에 따라 `~/.zshrc` 또는 `~/.bashrc`에 두 가지 설정도 씁니다. `ANDROID_HOME`을 SDK로 설정하고 SDK의 `platform-tools`와 `emulator` 디렉터리를 `PATH`에 추가합니다. 다른 셸을 사용한다면 직접 추가하세요. setup을 실행한 터미널에는 설정이 반영되지 않으므로 새 터미널을 열거나 `exec $SHELL`을 실행한 뒤 `tapflow doctor`로 확인하세요.

<a id="디바이스-부팅은-자동입니다"></a>

## 세션을 열면 기기 시작 {#booting-is-automatic}

setup은 시작할 수 있는 기기를 준비하며 기기를 시작하지는 않습니다. 팀원이 기기에서 QA 세션을 열면 에이전트가 기기를 시작하므로 setup을 마친 뒤 직접 시작할 필요가 없습니다.

## QA 시뮬레이터에서 HTTPS 요청 검사하기 {#ios-network-inspection}

수동 QA 세션에서 앱의 HTTP 요청을 보려면 iOS 시뮬레이터를 실행하는 Mac에 수집기를 설치하세요. `scripts/network-inspection`이 포함된 tapflow 소스가 필요합니다. iOS 에이전트를 실행하는 macOS 계정으로 로그인하고 저장소 루트에서 진행하세요. 수집기에는 Python 3.12 이상과 `venv`, `pip`가 필요합니다. 팀원은 브라우저로 접속하면 됩니다.

1. `xcrun simctl list devices available`에서 QA 전용 시뮬레이터의 UDID를 복사해 기기를 부팅하세요. 이 Mac에서 에이전트를 실행하는 계정으로 인증 기관(CA)을 한 번 생성하세요. 계정에 이미 검사용 CA가 있으면 마지막 생성 명령은 건너뛰고 2단계에서 기존 지문을 사용하세요.

   ```sh
   UDID='<시뮬레이터-UDID>'
   xcrun simctl bootstatus "$UDID" -b
   scripts/network-inspection/create-ca.sh
   ```

2. 확인해 둔 SHA-256 지문(새 CA라면 생성 명령이 출력한 값)을 넣어 해당 시뮬레이터에 공개 인증서를 설치하세요. 검사할 시뮬레이터가 여러 대면 기기마다 인증서를 설치합니다. 서명용 개인키는 Mac의 `~/.tapflow/inspection-pki/ca.key`에 보관하세요. 개인키와 인증서, 지문은 저장소에 올리지 마세요.

   ```sh
   scripts/network-inspection/install-ca.sh "$UDID" "$HOME/.tapflow/inspection-pki/ca.pem" '<SHA-256-지문>'
   PYTHON=python3.12 scripts/network-inspection/setup-collector.sh --start
   ```

3. iOS 에이전트를 시작하는 환경에 `TAPFLOW_INSPECTION_SOCKET`을 설정한 뒤 에이전트를 다시 시작하세요. Mac 한 대에서 실행한다면 저장소 루트에서 `pnpm install --frozen-lockfile`과 `pnpm build`로 빌드한 뒤 다음 명령을 실행하세요.

   ```sh
   export TAPFLOW_INSPECTION_SOCKET="$HOME/.tapflow/inspection-pki/agent.sock"
   node packages/cli/bin/tapflow.js start --platform ios --device "$UDID"
   ```

4. macOS **시스템 설정 → 네트워크 → 사용 중인 연결 → 세부사항 → 프록시**에서 현재 설정을 기록하세요. 공용 Mac이라면 네트워크 담당자에게 기존 자동 프록시 구성(PAC) 파일에서 QA API 도메인만 `PROXY 127.0.0.1:49181`로 보내도록 요청하세요. 도메인 규칙 예시는 `scripts/network-inspection/qa-domains.pac`에 있습니다. 인터넷에 직접 연결된 전용 Mac에서 릴레이를 4000번 포트로 실행한다면 **자동 프록시 구성**에 `http://127.0.0.1:4000/tapflow-inspection.pac`을 입력할 수 있습니다. 이 설정을 쓰면 QA API 외에 다른 인터넷 도메인으로 보내는 웹 요청도 수집기를 경유합니다.
5. 팀원이 네트워크로 접속한다면 [대시보드에 HTTPS를 설정하고](/ko/operate/https) 원격 에이전트도 `wss://`로 연결하세요. 세션을 직접 조작 중인 로그인 사용자만 요청을 볼 수 있습니다. 평문 WebSocket은 루프백으로 직접 연결할 때만 허용됩니다. 리버스 프록시에서 TLS가 끝난다면 릴레이의 `TAPFLOW_TRUSTED_PROXIES`에 프록시 주소를 등록하세요. 프록시에서 `X-Forwarded-Proto`를 `https`로, `X-Forwarded-For`를 접속자의 IP 하나로 덮어쓰고 릴레이까지는 루프백이나 TLS로 연결하세요. 기본 rathole 터널은 VPS와 Mac 사이를 평문으로 연결하므로 이 경로에서 트래픽 검사를 사용할 수 없습니다. 등록한 주소에서 오는 연결은 모두 프록시를 경유한 것으로 처리합니다. 프록시와 같은 호스트의 에이전트도 같은 HTTPS 주소로 접속할 수 있습니다. Admin 계정으로 **Settings → Default**에서 **Allow network inspection**을 켜세요. [QA 세션에서 Network traffic 탭을 열고](/ko/testing/qa-session#network-traffic) 앱에서 새 요청을 보내세요. 샘플로 확인하려면 저장소에서 `scripts/network-inspection/sample/build.sh`를 실행하고 출력된 ZIP 파일을 올리세요. 샘플의 **Send HTTPS request** 버튼은 수집기를 통해 `jsonplaceholder.typicode.com`에서 공개 JSON을 읽습니다. 샘플만 시험할 때는 Mac의 프록시 설정을 바꾸기 전에도 확인할 수 있습니다.

**Allow network inspection**을 끄면 진행 중인 수집이 끝납니다. 수집기를 내릴 때는 먼저 Mac의 프록시 설정을 복원한 뒤 서비스를 중지하세요. 시뮬레이터의 CA 신뢰는 직접 해제하거나 해당 기기를 폐기할 때까지 유지됩니다.

## Android 에뮬레이터에서 HTTP 요청 검사하기 {#android-network-inspection}

에이전트 Mac의 QA 전용 에뮬레이터에서 사용하세요. 캡처 중에는 Android 시스템 프록시를 따르는 연결이 Mac을 경유합니다. 패널에는 선택한 패키지의 고유 UID가 소유한 요청만 표시됩니다. 다른 앱도 DNS나 접속 경로가 달라질 수 있고 캡처를 중지하면 열려 있던 연결이 끊길 수 있습니다. 기존 프록시가 있거나 앱이 UID를 공유하거나 ADB 셸에서 소켓 소유자를 확인할 수 없으면 캡처를 시작하지 않습니다.

1. Android 에이전트를 실행하는 Mac 계정에서 작업하세요. 이 Mac에 검사용 CA가 없으면 `scripts/network-inspection/create-ca.sh`를 한 번 실행하세요. 수집기를 설치하고 다음 환경 변수를 지정한 상태에서 tapflow를 다시 시작하세요.

   ```sh
   PYTHON=python3.12 scripts/network-inspection/setup-collector.sh --android
   export TAPFLOW_ANDROID_INSPECTION_COMMAND="$HOME/.tapflow/inspection-runtime/android-inspector"
   ```

2. QA 빌드에서 테스트 API 도메인에 한해 공개 CA를 신뢰하도록 설정하세요. 디버그 빌드 전용 [네트워크 보안 구성](https://developer.android.com/privacy-and-security/security-config)을 사용할 수 있습니다. 개인 키는 Mac에 보관하세요. Android 프록시를 거치지 않는 요청은 패널에 표시되지 않습니다. 캡처 중에 선택한 앱이 검사 인증서를 거부하면 해당 HTTPS 요청은 실패합니다. QA 인증서를 신뢰하도록 설정하지 않은 로그인 도메인 등에서 이런 일이 생길 수 있습니다. 캡처를 끈 뒤 새 연결로 재시도하면 서버 인증서를 사용합니다. 호스트에서는 tapflow의 기존 에뮬레이터와 ADB를 그대로 사용하고 캡처하는 동안에만 수집기를 실행합니다. 보조 도구나 샘플 APK를 빌드하는 머신에만 JDK와 Android SDK 빌드 도구가 필요합니다.
3. **Settings → Default → Allow network inspection**을 켜세요. 로그인한 QA 세션에서 APK를 설치하고 **Network traffic**을 여세요. 수집 준비가 끝나면 앱에서 요청을 보내세요. 원격 접속 시 [릴레이의 TLS 설정](#ios-network-inspection)은 iOS와 같습니다.

샘플로 확인하려면 Android SDK와 JDK가 있는 개발 머신에서 `scripts/network-inspection/android-sample/build.sh`를 실행하세요. 출력된 APK를 올리고 **Send HTTPS request**를 누르세요. 샘플은 공개 JSON 테스트 도메인에 한해 이 Mac의 공개 CA를 신뢰합니다. 같은 스크립트에 `"$HOME/.tapflow/inspection-pki/ca.pem" control`을 넘기면 비교용 패키지도 만들 수 있습니다.

캡처를 닫으면 기존 프록시 설정을 복원합니다. 호스트나 에뮬레이터가 비정상 종료되면 이전 프록시가 남아 연결이 끊길 수 있습니다. 이 경우 다시 캡처하기 전에 에이전트 Mac에서 `scripts/network-inspection/README.md`의 Android 복구 명령을 실행하세요.

### 한 릴레이에서 iOS와 Android 샘플 테스트하기

위의 iOS 설정으로 4000번 포트에서 App Center를 실행 중이라면 그대로 두세요. Android 수집기를 설정한 뒤 같은 Mac에서 두 번째 터미널을 열고, 같은 저장소에서 Android 에이전트를 기존 릴레이에 연결하세요.

```sh
export TAPFLOW_ANDROID_INSPECTION_COMMAND="$HOME/.tapflow/inspection-runtime/android-inspector"
node packages/cli/bin/tapflow.js agent start --platform android --relay ws://127.0.0.1:4000
```

Android SDK를 기본 경로 외에 설치했다면 릴레이와 Android 에이전트의 실행 환경에 모두 `ANDROID_HOME`을 설정하세요. 릴레이는 SDK 빌드 도구로 업로드한 APK를 식별합니다.

Mac에서 `http://127.0.0.1:4000/app-center`에 로그인하고 iOS 샘플 ZIP과 Android 샘플 APK를 올리세요. iOS는 **Probe**, Android는 **Inspection probe**를 선택하세요. QA를 시작하고 기기를 선택한 뒤 **Network traffic**을 여세요. 패널이 수집 대기 상태가 되면 샘플 앱의 **Send HTTPS request**를 누르세요. 표시된 요청을 선택하면 상태 코드와 응답 본문을 볼 수 있습니다.
