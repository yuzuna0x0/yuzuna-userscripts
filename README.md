# yuzuna-userscripts

| 스크립트 | 기능 | 파일 |
| --- | --- | --- |
| DCinside Auto Scroll Right | 디시인사이드 갤러리를 열 때 화면을 오른쪽으로 175px 스크롤합니다. | [설치](https://raw.githubusercontent.com/yuzuna0x0/yuzuna-userscripts/main/dcinside-auto-scroll-right.user.js) · [코드 보기](dcinside-auto-scroll-right.user.js) |
| Backspace to Go Back | 입력창이나 편집 영역 밖에서 Backspace를 누르면 이전 페이지로 이동합니다. | [설치](https://raw.githubusercontent.com/yuzuna0x0/yuzuna-userscripts/main/backspace-to-go-back.user.js) · [코드 보기](backspace-to-go-back.user.js) |
| YouTube Player Tools | 영상 캡처, 썸네일 다운로드, 화질 고정, 배속 조절, 음소거한 라이브 자동 복귀를 지원합니다. | [설치](https://raw.githubusercontent.com/yuzuna0x0/yuzuna-userscripts/main/youtube-player-tools.user.js) · [코드 보기](youtube-player-tools.user.js) |

## YouTube Player Tools 1.0.5

### 다른 사이트에서 사용하기

YouTube와 Holodex에서는 기본으로 켜져 있습니다. 다른 사이트에 삽입된 YouTube 플레이어에서도 사용하려면 YouTube를 연 뒤 **Tampermonkey → YouTube Player Tools → 다른 사이트의 유튜브 플레이어 → 켜기**를 선택하세요.

삽입된 영상에서는 마우스를 움직이면 오른쪽 아래에 도구가 나타납니다. 화질이나 배속에 마우스를 올리면 옵션을 선택할 수 있습니다. 큰 화면에서는 배속 메뉴가 전체화면 버튼을 가리지 않도록 도구를 왼쪽으로 옮겼습니다.

### 라이브 배속 조절

밀린 방송을 1배속보다 빠르게 재생하면 실시간 지점에 도달할 때 해당 플레이어만 **1배속**으로 돌아갑니다. 버퍼링 후에도 1배속을 유지하며, 다시 되감은 뒤에는 원하는 배속을 새로 선택할 수 있습니다. 일반 영상에 저장한 배속은 그대로 유지됩니다.

### 라이브 자동 복귀

플레이어를 음소거하거나 볼륨을 0으로 설정한 채 방송을 보다가 다른 탭으로 옮기면, 돌아왔을 때 밀린 방송을 최신 시점으로 맞춥니다. 탭을 떠나기 전부터 자동으로 지연된 방송도 따라잡습니다.

복귀 직후 재생이 멈추면 다시 재생을 시도합니다. 방송 정보가 늦게 갱신될 수 있어 최대 10초 동안 재생 위치를 몇 차례 확인합니다. Holodex 멀티뷰에서는 각 플레이어가 독립적으로 동작합니다.

마우스나 키보드로 직접 되감은 방송과 떠나기 전에 일시정지한 방송은 위치를 유지합니다. 소리가 켜진 방송과 다시보기 영상도 자동으로 이동하지 않습니다.

## 설치와 업데이트

Tampermonkey가 활성화된 브라우저에서 **설치**를 누릅니다. 설치 화면이 열리면 설치를 확인하세요. 코드만 표시되면 설치 링크를 복사해 Tampermonkey 대시보드의 **유틸리티 → URL에서 설치**에 입력하세요.

이전 저장소에서 설치했다면 기존 설치본을 제거한 후 위 링크로 다시 설치하세요. 버전이 1.0.0으로 초기화되었습니다. 이후에는 Tampermonkey의 업데이트 확인이 켜져 있으면 설정된 주기에 따라 새 버전을 확인합니다.

새 버전을 배포할 때는 해당 파일의 `@version`을 올리고 `main`에 푸시합니다. 설치 및 업데이트 주소는 각 파일의 `@updateURL`과 `@downloadURL`에 지정되어 있습니다.
