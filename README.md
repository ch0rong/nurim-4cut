# 누림네컷 (NURIM 4CUT) — 아이패드 행사 포토부스 키오스크

별도 백엔드 서버 없이 **GitHub Pages + Google Apps Script(Google Drive)** 조합만으로 아이패드 Safari에서 운영할 수 있는 행사 포토부스 키오스크 웹앱입니다.

---

## 파일 구조

```text
nurim_4cut/
├── index.html                        # 4단계 키오스크 메인 HTML (iOS 인라인 카메라, qrcode.js)
├── style.css                         # 100dvh 풀스크린 플랫 파스텔 UI (iPad 가로/세로 대응)
├── app.js                            # 카메라·좌우반전·MediaPipe 손바닥 인식·1200x1800 합성·QR·90초 자동복귀
├── Code.gs                           # Google Drive 업로드용 Google Apps Script (복사해서 GAS에 붙여넣기)
├── README.md                         # 배포 및 운영 가이드
└── assets/
    └── frames/
        └── sample-event-frame.png    # 샘플 1200x1800 투명 PNG 오버레이 프레임
```

---

## 전체 연동 구조 한눈에 보기

```text
[아이패드 Safari (GitHub Pages)]
  ├─ 1~3단계: 전면 카메라 촬영(MediaPipe 손바닥 인식) → 1200×1800 합성(Canvas)
  └─ 4단계: Base64 이미지 POST 전송 (GAS_WEBAPP_URL)
                │
                ▼
     [Google Apps Script (Code.gs)]
        ├─ Base64 디코딩 → Google Drive 폴더에 JPG 저장
        ├─ 파일 공유 권한 '링크가 있는 모든 사용자(뷰어)' 자동 설정
        └─ 다운로드 URL(qrUrl) JSON 응답 반환
                │
                ▼
[아이패드 화면 중앙 대형 QR 표시 (90초 카운트다운)]
                │
                ▼ (체험객 스마트폰 카메라 스캔)
      [체험객 폰에 사진 바로 저장]
```

---

## 1. Google Drive + Google Apps Script (`Code.gs`) 연동 방법

> `GAS_WEBAPP_URL`을 연결하지 않아도 **테스트 더미 모드**로 전체 화면을 미리 확인해볼 수 있습니다.  
> 실제 행사에서 체험객이 스마트폰으로 사진을 받아가려면 아래 순서대로 연동하세요.

### 1-1. (선택) Google Drive 저장 폴더 만들고 폴더 ID 확인하기
> 이 단계를 건너뛰고 `DRIVE_FOLDER_ID = ''`로 두면 내 드라이브 최상위에 `누림네컷_업로드` 폴더가 자동 생성됩니다.

1. [Google Drive](https://drive.google.com)에서 사진이 모일 새 폴더(예: `2026_누림네컷`)를 만듭니다.
2. 만든 폴더에 들어가 브라우저 주소창 URL 끝부분의 문자열을 복사합니다.
   - 예: `https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz`
   - 여기서 **`1AbCdEfGhIjKlMnOpQrStUvWxYz`** 부분이 `DRIVE_FOLDER_ID`입니다.

### 1-2. Google Apps Script 프로젝트 생성 및 `Code.gs` 붙여넣기
1. [Google Apps Script](https://script.google.com)에 접속해 **[새 프로젝트]**를 클릭합니다.
2. 좌측 상단 프로젝트 이름을 `누림네컷_업로더` 등으로 바꿉니다.
3. 기본 `Code.gs` 내용을 모두 지우고, 이 저장소의 `Code.gs` 파일 내용을 그대로 붙여넣습니다.
4. 필요 시 코드 상단 설정값을 수정합니다.
   - `DRIVE_FOLDER_ID`: 1-1에서 복사한 폴더 ID (자동 생성을 원하면 `''` 유지)
   - `QR_LINK_MODE`: `'download'` (스캔 시 바로 다운로드) 또는 `'view'` (드라이브 미리보기 페이지)
5. 상단 **[저장 (Ctrl+S)]**을 누릅니다.

### 1-3. 웹 앱(Web App)으로 배포 및 권한 승인
1. 우측 상단 **[배포] → [새 배포]**를 클릭합니다.
2. 유형 선택(톱니바퀴)에서 **[웹 앱]**을 선택하고 아래와 같이 설정합니다.
   - **설명**: `누림네컷 업로더 v1`
   - **다음 사용자 권한으로 실행**: `나 (Me)`
   - **액세스 권한이 있는 사용자**: `모든 사용자 (Anyone)` ← **필수!**
3. **[배포]**를 누르고 **[액세스 승인]** → 본인 Google 계정 선택
   - *“Google에서 확인하지 않은 앱”* 경고가 뜨면 **[고급] → [누림네컷_업로더(안전하지 않음)로 이동] → [허용]**을 클릭합니다.
4. 발급된 **웹 앱 URL** (`https://script.google.com/macros/s/.../exec`)을 복사합니다.

### 1-4. 배포 URL 정상 작동 확인 (10초 체크)
복사한 `/exec` URL을 새 브라우저 탭에 그대로 붙여넣어 접속했을 때 아래와 같은 JSON이 보이면 Google Drive 연동 서버 준비 완료입니다.

```json
{"ok":true,"service":"누림네컷 (NURIM 4CUT) Uploader","status":"ready","timestamp":"..."}
```

### 1-5. (선택) 행사 사진 24시간 후 자동 정리 트리거 연동
개인정보 보호를 위해 일정 시간 지난 사진을 자동 삭제하려면:
1. Apps Script 좌측 메뉴 **[트리거 (시계 아이콘)] → [+ 트리거 추가]**
2. 실행할 함수: `cleanupOldPhotos` / 이벤트 소스: `시간 기반` / 유형: `일 타이머` 선택 후 저장

---

## 2. 웹앱(`app.js`) ↔ Google Apps Script 연동

### 방법 A: 코드에 영구 반영 (권장)
`app.js` 25번째 줄의 `GAS_WEBAPP_URL`에 1-3에서 복사한 `/exec` URL을 붙여넣고 저장합니다.

```js
const GAS_WEBAPP_URL = 'https://script.google.com/macros/s/여기에_발급된_ID/exec';
```

### 방법 B: 현장에서 아이패드로 즉시 연동 (재배포 불필요)
1. 아이패드 화면 좌측 상단의 **`누림네컷`** 로고를 **5회 연속 터치**합니다.
2. 운영자 설정 팝업이 열리면 `GAS_WEBAPP_URL`을 붙여넣고 **[URL 저장하기]**를 누릅니다.
   - 입력한 URL은 해당 아이패드 Safari의 `localStorage`에 저장되어 새로고침해도 유지됩니다.

### 연동 완료 최종 테스트 체크리스트
- [ ] 1~3단계를 거쳐 **[QR코드 만들기]** 클릭
- [ ] 4단계 우측 상단 배지가 **`테스트 더미 모드`**가 아닌 **`Google Drive 연동 완료`**로 표시되는지 확인
- [ ] 내 스마트폰 카메라로 QR 스캔 → 방금 찍은 1200×1800 누림네컷 이미지가 로그인 없이 열리는지 확인
- [ ] Google Drive `누림네컷_업로드` 폴더에 `nurim-4cut-YYYYMMDD_HHMMSS.jpg` 파일이 저장되었는지 확인
- [ ] 90초 카운트다운 또는 **[완료 (처음으로)]** 클릭 시 첫 화면으로 깔끔하게 초기화되는지 확인

---

## 3. GitHub Pages 배포 방법

> **중요**: iPad Safari 전면 카메라(`getUserMedia`)와 MediaPipe는 **HTTPS 환경**에서만 정상 동작합니다. GitHub Pages는 자동으로 HTTPS를 제공합니다.

### 3-1. GitHub 저장소 생성 및 푸시
GitHub에서 새 저장소(예: `nurim-4cut`, Public 권장)를 만든 뒤, 이 폴더에서 아래 명령어를 실행합니다.

```bash
git init
git add .
git commit -m "feat: 누림네컷 포토부스 키오스크 초기 배포"
git branch -M main
git remote add origin https://github.com/<본인아이디>/<저장소이름>.git
git push -u origin main
```

### 3-2. GitHub Pages 활성화
1. GitHub 저장소 상단 **[Settings]** → 좌측 메뉴 **[Pages]** 클릭
2. **Build and deployment → Source**: `Deploy from a branch` 선택
3. **Branch**: `main` / `/ (root)` 선택 후 **[Save]** 클릭
4. 1~2분 뒤 페이지 상단에 배포 주소가 표시됩니다.
   - 예: `https://<본인아이디>.github.io/<저장소이름>/`

---

## 4. 커스텀 투명 PNG 프레임 추가 방법

1. 포토샵/피그마 등에서 **`1200 × 1800px` (2:3 비율)** 크기의 투명 PNG 파일을 제작합니다.
   - 사진이 들어갈 4칸은 반드시 **투명(Alpha = 0)**으로 비워 두어야 합니다.
   - 기본 2×2 슬롯 기준 좌표 (각 516×688px, 3:4 비율):
     | 컷 번호 | X | Y | 너비 (W) | 높이 (H) |
     | :---: | :---: | :---: | :---: | :---: |
     | 1번 컷 (좌상) | `64` | `96` | `516` | `688` |
     | 2번 컷 (우상) | `620` | `96` | `516` | `688` |
     | 3번 컷 (좌하) | `64` | `824` | `516` | `688` |
     | 4번 컷 (우하) | `620` | `824` | `516` | `688` |
   - 하단 여백(`Y: 1512 ~ 1800`, 높이 288px)에 행사 로고·문구·캐릭터를 배치하세요. (합성 시 정방향 유지)
2. 완성한 PNG 파일을 `assets/frames/` 폴더에 저장합니다. (예: `assets/frames/company-event.png`)
3. `app.js`의 `FRAMES` 배열에 항목을 추가하고 `git push`하면 목록에 자동 반영됩니다.

```js
{
  id: 'company-event',
  name: '사내 행사 스페셜',
  badge: 'PNG 오버레이',
  description: '2026 행사 공식 프레임',
  type: 'png',
  src: 'assets/frames/company-event.png',
  width: 1200,
  height: 1800,
  bgColor: '#FFFFFF',
  accentColor: '#FFB8C8',
  slots: DEFAULT_SLOTS, // 커스텀 좌표가 필요하면 [{x,y,w,h}, ...] 직접 지정
},
```

---

## 5. 행사장 아이패드(iPad Safari) 세팅 체크리스트

1. **Safari로 배포 URL 접속** 후 카메라 권한 팝업에서 **[허용]** 선택
   - 매번 팝업이 뜨지 않게 하려면: 아이패드 **[설정] → [Safari] → [카메라] → [허용]**
2. **전체화면(앱처럼) 실행 추천**: Safari 공유 버튼 → **[홈 화면에 추가]** 후 홈 화면의 `누림네컷` 아이콘으로 실행하면 주소창 없이 더 깔끔하게 표시됩니다.
3. **화면 꺼짐 방지**: **[설정] → [디스플레이 및 밝기] → [자동 잠금] → [안 함]**
4. **오작동 방지 (선택)**: **[설정] → [손쉬운 사용] → [사용법 유도]**를 켜 두면 체험객이 실수로 앱을 빠져나가는 것을 막을 수 있습니다.
5. **조명/거리 확인**:
   - 역광이 심하거나 배경에 손이 많이 잡히는 환경에서는 2단계 상단 버튼에서 **[화면 터치 타이머 모드]**로 즉시 전환해 운영하세요.
   - 정상 조명에서는 **[손바닥 자동 촬영 모드]**로 카메라에 손바닥을 0.6초 펴서 보여주면 자동으로 촬영이 시작됩니다.

---

## 6. 로컬 PC 테스트 방법 & 트러블슈팅

### 로컬 테스트 실행
`index.html`을 탐색기에서 더블클릭(`file://`)으로 열면 브라우저 보안 정책 때문에 PNG 프레임 합성 후 내보내기가 차단됩니다. 반드시 로컬 서버로 실행하세요.

```powershell
# Node.js가 있는 경우
npx serve .

# Python이 있는 경우
python -m http.server 8080
```

> 웹캠이 없는 PC에서는 2단계 카메라 오류 화면의 **[샘플 모드로 테스트]** 버튼을 눌러 전체 4단계를 끝까지 테스트할 수 있습니다.

### 자주 발생하는 이슈
- **`Code.gs`를 수정했는데 반영이 안 될 때**: Apps Script는 코드만 저장하면 기존 `/exec` URL에 반영되지 않습니다. **[배포] → [배포 관리] → 연필 아이콘(수정) → 버전: [새 버전] → [배포]**를 눌러야 반영됩니다.
- **QR 업로드 시 CORS/권한 오류가 날 때**: Apps Script 배포 설정에서 액세스 권한이 **`모든 사용자 (Anyone)`**로 되어 있는지 확인하세요. (사내 Google Workspace 계정의 경우 외부 공유 정책으로 제한될 수 있으니, 문제가 지속되면 개인 Gmail 계정의 Apps Script로 배포하는 것이 가장 빠르고 안정적입니다.)
- **QR 스캔 후 아이폰에서 사진 저장 방법**: 구글 드라이브 페이지가 열리면 다운로드 아이콘 또는 이미지를 길게 눌러 `사진에 저장`을 선택하면 됩니다.
