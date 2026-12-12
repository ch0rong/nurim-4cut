/**
 * ============================================================================
 * 누림네컷 (NURIM 4CUT) — Google Apps Script 백엔드 (Code.gs)
 * ============================================================================
 * [배포 방법]
 * 1. https://script.google.com 에서 새 프로젝트를 만들고 이 코드를 붙여넣습니다.
 * 2. (선택) 저장할 Google Drive 폴더 ID를 DRIVE_FOLDER_ID에 입력합니다.
 *    비워 두면 내 드라이브에 '누림네컷_업로드' 폴더가 자동 생성됩니다.
 * 3. 우측 상단 [배포] > [새 배포] > 유형: [웹 앱] 선택
 *    - 다음 사용자 권한으로 실행: 나 (Me)
 *    - 액세스 권한이 있는 사용자: 모든 사용자 (Anyone)
 * 4. 발급된 웹 앱 URL (https://script.google.com/macros/s/.../exec)을
 *    app.js의 GAS_WEBAPP_URL 또는 화면 상단 로고 5회 탭 운영자 설정에 입력합니다.
 * ============================================================================
 */

// 사진을 저장할 Google Drive 폴더 ID (비워 두면 AUTO_FOLDER_NAME 폴더를 자동 생성/사용)
var DRIVE_FOLDER_ID = '';
var AUTO_FOLDER_NAME = '누림네컷_업로드';

/**
 * 배포 상태 확인 및 download.html용 원본 이미지 조회 GET 엔드포인트
 * - 파라미터 없음: 서버 상태(ready) 반환
 * - ?id=<FILE_ID>: 링크 공유된 누림네컷 이미지 Base64 반환 (아이폰/안드로이드 원탭 앨범 저장용)
 */
function doGet(e) {
  try {
    var fileId = e && e.parameter && e.parameter.id ? String(e.parameter.id).trim() : '';
    if (fileId) {
      var file = DriveApp.getFileById(fileId);
      var access = file.getSharingAccess();
      if (
        access !== DriveApp.Access.ANYONE_WITH_LINK &&
        access !== DriveApp.Access.ANYONE
      ) {
        return buildJsonResponse({
          ok: false,
          error: '공개 공유된 이미지가 아닙니다.',
        });
      }

      var blob = file.getBlob();
      var mimeType = blob.getContentType() || 'image/jpeg';
      if (mimeType.indexOf('image/') !== 0) {
        return buildJsonResponse({
          ok: false,
          error: '이미지 파일이 아닙니다.',
        });
      }

      return buildJsonResponse({
        ok: true,
        fileId: fileId,
        fileName: file.getName(),
        mimeType: mimeType,
        imageBase64: Utilities.base64Encode(blob.getBytes()),
      });
    }

    return buildJsonResponse({
      ok: true,
      service: '누림네컷 (NURIM 4CUT) Uploader',
      status: 'ready',
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return buildJsonResponse({
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
}

/**
 * 프론트엔드(app.js)에서 전송한 Base64 이미지를 Google Drive에 업로드하고
 * 링크 공유 권한 설정 후 직접 다운로드 URL을 반환하는 POST 엔드포인트
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return buildJsonResponse({
        ok: false,
        error: '전송된 이미지 데이터가 비어 있습니다.',
      });
    }

    var body = JSON.parse(e.postData.contents);
    var rawBase64 = body.imageBase64 || '';
    if (!rawBase64) {
      return buildJsonResponse({
        ok: false,
        error: 'imageBase64 필드가 누락되었습니다.',
      });
    }

    // data:image/...;base64, 접두어 제거
    var base64Data = rawBase64.indexOf(',') > -1 ? rawBase64.split(',')[1] : rawBase64;
    var mimeType = body.mimeType || 'image/jpeg';
    var ext = mimeType === 'image/png' ? 'png' : 'jpg';
    var fileName = sanitizeFileName(body.fileName || ('nurim-4cut-' + Date.now() + '.' + ext));

    var bytes = Utilities.base64Decode(base64Data);
    var blob = Utilities.newBlob(bytes, mimeType, fileName);

    var folder = getOrCreateTargetFolder();
    var file = folder.createFile(blob);

    // 로그인 없이 링크만으로 바로 다운로드 가능하도록 공유 권한 설정
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

    var fileId = file.getId();
    var downloadUrl = 'https://drive.google.com/uc?export=download&id=' + fileId;

    return buildJsonResponse({
      ok: true,
      fileId: fileId,
      fileName: fileName,
      downloadUrl: downloadUrl,
      qrUrl: downloadUrl,
    });
  } catch (err) {
    return buildJsonResponse({
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
}

/**
 * 대상 Google Drive 폴더 조회 또는 자동 생성
 */
function getOrCreateTargetFolder() {
  if (DRIVE_FOLDER_ID && DRIVE_FOLDER_ID.trim()) {
    return DriveApp.getFolderById(DRIVE_FOLDER_ID.trim());
  }
  var folders = DriveApp.getFoldersByName(AUTO_FOLDER_NAME);
  if (folders.hasNext()) {
    return folders.next();
  }
  return DriveApp.createFolder(AUTO_FOLDER_NAME);
}

/**
 * 파일명 안전화 (허용 문자 외 언더스코어 치환)
 */
function sanitizeFileName(name) {
  return String(name).replace(/[^a-zA-Z0-9가-힣._-]/g, '_').slice(0, 120);
}

/**
 * JSON 응답 생성 헬퍼
 */
function buildJsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * (선택 기능) 24시간이 지난 행사 사진을 자동으로 휴지통으로 정리
 * - Apps Script [트리거]에서 하루 1회 시간 기반 트리거로 등록 가능
 */
function cleanupOldPhotos() {
  var folder = getOrCreateTargetFolder();
  var cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
  var files = folder.getFiles();
  var removedCount = 0;

  while (files.hasNext()) {
    var file = files.next();
    if (file.getDateCreated().getTime() < cutoffMs) {
      file.setTrashed(true);
      removedCount++;
    }
  }

  Logger.log('cleanupOldPhotos 완료: ' + removedCount + '개 파일 정리');
}
