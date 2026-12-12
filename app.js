/**
 * 누림네컷 (NURIM 4CUT) — iPad Safari Photo Booth Kiosk Application (Pure Vanilla JS)
 * ---------------------------------------------------------------------------
 * - Zero backend / GitHub Pages ready
 * - iOS Safari inline front-camera streaming + memory-safe canvas lifecycle
 * - WYSIWYG mirrored 4-cut capture + upright (unmirrored) transparent PNG frame overlay
 * - MediaPipe Tasks Vision GestureRecognizer ('Open_Palm' >= 0.6s auto-shoot trigger)
 * - High-resolution 1200x1800px (2:3) center-crop (object-fit: cover) composition
 * - Deterministic pixel-level filters (immune to iOS Safari ctx.filter quirks)
 * - QR-code-only download via Google Apps Script (GAS_WEBAPP_URL) + qrcode.js + 90s auto-reset
 */

(() => {
  'use strict';

  /* =========================================================================
     1. GOOGLE APPS SCRIPT ENDPOINT & KIOSK CONSTANTS
     -------------------------------------------------------------------------
     Code.gs를 웹앱으로 배포한 뒤 발급된 URL을 아래에 붙여넣으세요.
     비워 두면 4단계에서 테스트용 더미 QR 모드로 동작합니다.
     (현장에서는 좌측 상단 '누림네컷' 로고를 5번 연속 터치해 바로 입력할 수도 있습니다)
     ========================================================================= */
  const GAS_WEBAPP_URL = ''; // 예: 'https://script.google.com/macros/s/AKfycb.../exec'
  const GAS_STORAGE_KEY = 'nurim_4cut_gas_url_v1';

  const AUTO_RETURN_SECONDS = 90; // QR 표시 후 자동 홈 복귀 시간 (초)
  const PALM_HOLD_MS = 600;       // Open_Palm 제스처 유지 기준 시간 (0.6초)
  const PALM_MIN_SCORE = 0.55;    // Open_Palm 최소 신뢰도

  const MEDIAPIPE_BUNDLE_URL =
    'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs';
  const MEDIAPIPE_WASM_URL =
    'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
  const MEDIAPIPE_GESTURE_MODEL_URL =
    'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task';

  function getGasWebappUrl() {
    if (GAS_WEBAPP_URL && GAS_WEBAPP_URL.trim()) {
      return GAS_WEBAPP_URL.trim();
    }
    try {
      return (localStorage.getItem(GAS_STORAGE_KEY) || '').trim();
    } catch (_) {
      return '';
    }
  }

  function saveGasWebappUrlOverride(url) {
    try {
      const cleaned = (url || '').trim();
      if (cleaned) localStorage.setItem(GAS_STORAGE_KEY, cleaned);
      else localStorage.removeItem(GAS_STORAGE_KEY);
    } catch (_) {
      // Private Browsing 등 무시
    }
  }

  /* =========================================================================
     2. FRAME CONFIGURATION (확장 포인트)
     -------------------------------------------------------------------------
     `./assets/frames/` 폴더의 투명 PNG 프레임(1200x1800px)을 연결합니다.
     ========================================================================= */
  const CANVAS_WIDTH = 1200;
  const CANVAS_HEIGHT = 1800;

  // 고정 2×2 사진 슬롯 좌표 (1200×1800px 기준, 각 510×680 = 정확히 3:4 세로 비율)
  const DEFAULT_SLOTS = [
    { x: 60, y: 80, width: 510, height: 680 },   // 1번 칸 (좌상단)
    { x: 630, y: 80, width: 510, height: 680 },  // 2번 칸 (우상단)
    { x: 60, y: 820, width: 510, height: 680 },  // 3번 칸 (좌하단)
    { x: 630, y: 820, width: 510, height: 680 }, // 4번 칸 (우하단)
  ];

  const FRAMES = [
    {
      id: 'christmas-red',
      name: '크리스마스 레드',
      badge: '크리스마스 에디션',
      description: '따뜻한 레드 컬러와 트리·선물상자 장식이 돋보이는 4컷 프레임',
      type: 'png',
      src: './assets/frames/red.png',
      width: CANVAS_WIDTH,
      height: CANVAS_HEIGHT,
      bgColor: '#B5212C',
      accentColor: '#E5535E',
      slots: DEFAULT_SLOTS,
    },
    {
      id: 'christmas-green',
      name: '크리스마스 그린',
      badge: '크리스마스 에디션',
      description: '딥 그린 컬러와 눈사람·눈꽃 장식이 어우러진 4컷 프레임',
      type: 'png',
      src: './assets/frames/green.png',
      width: CANVAS_WIDTH,
      height: CANVAS_HEIGHT,
      bgColor: '#1B4D3E',
      accentColor: '#3A7D66',
      slots: DEFAULT_SLOTS,
    },
    {
      id: 'classic-black',
      name: '클래식 블랙',
      badge: '클래식 에디션',
      description: '깔끔한 블랙 배경에 복주머니·캐릭터 포인트가 담긴 4컷 프레임',
      type: 'png',
      src: './assets/frames/black.png',
      width: CANVAS_WIDTH,
      height: CANVAS_HEIGHT,
      bgColor: '#18181B',
      accentColor: '#3F3F46',
      slots: DEFAULT_SLOTS,
    },
  ];

  /* =========================================================================
     3. APPLICATION STATE & MEMORY REGISTRY
     ========================================================================= */
  const state = {
    step: 'start', // 'start' | 'capture' | 'edit' | 'result'
    selectedFrameId: FRAMES[0].id,
    captureMode: 'palm', // 'palm' (손바닥 자동 촬영) | 'touch' (화면 터치 타이머)
    timerSec: 3,
    soundEnabled: true,
    showDateStamp: true,
    filter: 'original', // 'original' | 'bright' | 'bw'

    // 카메라 상태
    stream: null,
    demoMode: false,

    // 촬영 상태
    isCapturing: false,
    captureRunId: 0,
    activeTimerHandle: null,
    shots: [null, null, null, null], // 좌우 반전 캡처된 고해상도 Canvas 배열
    thumbUrls: [null, null, null, null],

    // 결과 / 업로드 / 90초 자동 복귀 상태
    resultPreviewUrl: null,
    uploadRunId: 0,
    autoReturnInterval: null,
    autoReturnRemaining: AUTO_RETURN_SECONDS,
  };

  const frameImageCache = new Map();

  /* =========================================================================
     4. DOM REFERENCES
     ========================================================================= */
  const $ = (id) => document.getElementById(id);

  const dom = {
    screens: {
      start: $('screen-start'),
      capture: $('screen-capture'),
      edit: $('screen-edit'),
      result: $('screen-result'),
    },
    stepPills: Array.from(document.querySelectorAll('.step-pill')),
    btnBrandSecret: $('btn-brand-secret'),
    btnHeaderReset: $('btn-header-reset'),

    // Step 1
    frameGrid: $('frame-grid'),
    startPreviewCanvas: $('start-preview-canvas'),
    startFrameBadge: $('start-frame-badge'),
    startFrameName: $('start-frame-name'),
    startFrameDesc: $('start-frame-desc'),
    btnStartShoot: $('btn-start-shoot'),

    // Step 2
    btnModePalm: $('btn-mode-palm'),
    btnModeTouch: $('btn-mode-touch'),
    palmStateBadge: $('palm-state-badge'),
    touchStateBadge: $('touch-state-badge'),
    aiStatusPill: $('ai-status-pill'),
    cameraVideo: $('camera-video'),
    captureStatusPill: $('capture-status-pill'),
    captureFramePill: $('capture-frame-pill'),
    palmHud: $('palm-hud'),
    palmHudText: $('palm-hud-text'),
    palmProgressFill: $('palm-progress-fill'),
    countdownOverlay: $('countdown-overlay'),
    countdownNumber: $('countdown-number'),
    countdownHint: $('countdown-hint'),
    cameraFallback: $('camera-fallback'),
    cameraErrorTitle: $('camera-error-title'),
    cameraErrorDesc: $('camera-error-desc'),
    btnRetryCamera: $('btn-retry-camera'),
    btnDemoCamera: $('btn-demo-camera'),
    thumbSlots: Array.from(document.querySelectorAll('.thumb-slot')),
    thumbTrayTip: $('thumb-tray-tip'),
    timerButtons: Array.from(document.querySelectorAll('.seg-btn[data-timer]')),
    btnSoundToggle: $('btn-sound-toggle'),
    soundToggleLabel: $('sound-toggle-label'),
    btnShootTrigger: $('btn-shoot-trigger'),
    btnToEdit: $('btn-to-edit'),
    btnRetakeAll: $('btn-retake-all'),
    btnBackToStart: $('btn-back-to-start'),

    // Step 3
    compositeCanvas: $('composite-canvas'),
    filterButtons: Array.from(document.querySelectorAll('.filter-btn[data-filter]')),
    quickFrameRow: $('quick-frame-row'),
    btnDateToggle: $('btn-date-toggle'),
    dateToggleLabel: $('date-toggle-label'),
    btnFinishEdit: $('btn-finish-edit'),
    btnBackToCapture: $('btn-back-to-capture'),

    // Step 4
    resultImage: $('result-image'),
    qrModeBadge: $('qr-mode-badge'),
    qrStatusText: $('qr-status-text'),
    qrRenderTarget: $('qr-render-target'),
    qrFallbackCanvas: $('qr-fallback-canvas'),
    qrLoading: $('qr-loading'),
    qrLoadingLabel: $('qr-loading-label'),
    qrErrorBox: $('qr-error-box'),
    qrErrorMsg: $('qr-error-msg'),
    btnRetryUpload: $('btn-retry-upload'),
    autoReturnBox: $('auto-return-box'),
    autoReturnText: $('auto-return-text'),
    autoReturnBar: $('auto-return-bar'),
    btnResetAll: $('btn-reset-all'),

    // Global Overlays & Operator Modal
    shutterFlash: $('shutter-flash'),
    toast: $('toast'),
    modalOperator: $('modal-operator'),
    btnCloseOperator: $('btn-close-operator'),
    inputGasUrl: $('input-gas-url'),
    btnSaveOperator: $('btn-save-operator'),
  };

  /* =========================================================================
     5. WEB AUDIO API SOUND ENGINE (외부 파일 없이 카운트다운/찰칵 효과음 구현)
     ========================================================================= */
  const SoundEngine = (() => {
    let audioCtx = null;

    function getContext() {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return null;
      if (!audioCtx) audioCtx = new AudioContextClass();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      return audioCtx;
    }

    function unlock() {
      const ctx = getContext();
      if (!ctx) return;
      try {
        const buffer = ctx.createBuffer(1, 1, 22050);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.start(0);
      } catch (_) {
        // 무시
      }
    }

    function playBeep(isFinal = false) {
      if (!state.soundEnabled) return;
      const ctx = getContext();
      if (!ctx) return;

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(isFinal ? 1046.5 : 784, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.18, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.15);
    }

    function playPalmRecognized() {
      if (!state.soundEnabled) return;
      const ctx = getContext();
      if (!ctx) return;

      const now = ctx.currentTime;
      [659.25, 880].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + i * 0.08);
        gain.gain.setValueAtTime(0.001, now + i * 0.08);
        gain.gain.exponentialRampToValueAtTime(0.2, now + i * 0.08 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.08 + 0.14);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.08);
        osc.stop(now + i * 0.08 + 0.16);
      });
    }

    function playShutter() {
      if (!state.soundEnabled) return;
      const ctx = getContext();
      if (!ctx) return;

      const now = ctx.currentTime;
      const triggerBurst = (offsetSec, durationSec, filterFreq, qVal, peakGain) => {
        const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
        const noiseBuffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < sampleCount; i++) {
          const decay = Math.pow(1 - i / sampleCount, 2.2);
          data[i] = (Math.random() * 2 - 1) * decay;
        }

        const noise = ctx.createBufferSource();
        noise.buffer = noiseBuffer;

        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(filterFreq, now + offsetSec);
        filter.Q.setValueAtTime(qVal, now + offsetSec);

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(peakGain, now + offsetSec);
        gain.gain.exponentialRampToValueAtTime(0.001, now + offsetSec + durationSec);

        noise.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        noise.start(now + offsetSec);
        noise.stop(now + offsetSec + durationSec + 0.01);
      };

      // 찰 + 칵 2단 기계식 셔터음
      triggerBurst(0.0, 0.045, 2200, 1.4, 0.55);
      triggerBurst(0.055, 0.06, 3600, 1.8, 0.48);
    }

    return { unlock, playBeep, playPalmRecognized, playShutter };
  })();

  /* =========================================================================
     6. MEDIAPIPE TASKS VISION — OPEN_PALM (0.6초) GESTURE ENGINE
     ========================================================================= */
  const PalmGestureEngine = (() => {
    let recognizer = null;
    let initPromise = null;
    let status = 'idle'; // 'idle' | 'loading' | 'ready' | 'error'
    let rafId = null;
    let lastInferMs = 0;
    let lastVideoTime = -1;
    let lastTimestampSent = 0;
    let palmStartMs = null;
    let lastSeenPalmMs = 0;

    function updateStatusPill() {
      const pill = dom.aiStatusPill;
      if (state.captureMode !== 'palm') {
        pill.textContent = '터치 타이머 모드 사용 중';
        pill.className = 'ai-status-pill is-off';
        return;
      }
      if (state.demoMode) {
        pill.textContent = '샘플 모드 (터치 버튼으로 촬영)';
        pill.className = 'ai-status-pill is-off';
        return;
      }
      if (status === 'loading') {
        pill.textContent = '✋ 손바닥 AI 모델 로딩 중...';
        pill.className = 'ai-status-pill';
      } else if (status === 'ready') {
        pill.textContent = '✋ 손바닥 인식 대기 중 (0.6초)';
        pill.className = 'ai-status-pill is-ready';
      } else if (status === 'error') {
        pill.textContent = '손바닥 인식 불가 · 터치 촬영 사용';
        pill.className = 'ai-status-pill is-off';
      } else {
        pill.textContent = '✋ 손바닥 인식 준비 중...';
        pill.className = 'ai-status-pill';
      }
    }

    function resetHoldUI() {
      palmStartMs = null;
      lastSeenPalmMs = 0;
      dom.palmProgressFill.style.width = '0%';
      dom.palmHud.classList.remove('is-detecting');
      dom.palmHudText.textContent =
        '✋ 카메라에 손바닥을 0.6초간 펴서 보여주면 자동 촬영이 시작돼요';
    }

    function updateHudVisibility() {
      const show =
        state.step === 'capture' &&
        state.captureMode === 'palm' &&
        !state.isCapturing &&
        !state.demoMode &&
        getCapturedCount() < 4 &&
        status === 'ready';

      dom.palmHud.classList.toggle('is-hidden', !show);
      if (!show) resetHoldUI();
    }

    async function ensureLoaded() {
      if (recognizer) {
        status = 'ready';
        updateStatusPill();
        updateHudVisibility();
        return true;
      }
      if (initPromise) return initPromise;

      status = 'loading';
      updateStatusPill();

      initPromise = (async () => {
        try {
          const vision = await import(MEDIAPIPE_BUNDLE_URL);
          const { FilesetResolver, GestureRecognizer } = vision;
          const fileset = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);

          // iPad GPU 우선 시도 -> 실패 시 CPU 폴백
          try {
            recognizer = await GestureRecognizer.createFromOptions(fileset, {
              baseOptions: {
                modelAssetPath: MEDIAPIPE_GESTURE_MODEL_URL,
                delegate: 'GPU',
              },
              runningMode: 'VIDEO',
              numHands: 2,
              minHandDetectionConfidence: 0.5,
              minHandPresenceConfidence: 0.5,
              minTrackingConfidence: 0.5,
            });
          } catch (_) {
            recognizer = await GestureRecognizer.createFromOptions(fileset, {
              baseOptions: {
                modelAssetPath: MEDIAPIPE_GESTURE_MODEL_URL,
                delegate: 'CPU',
              },
              runningMode: 'VIDEO',
              numHands: 2,
            });
          }

          status = 'ready';
          updateStatusPill();
          updateHudVisibility();
          return true;
        } catch (err) {
          console.warn('[MediaPipe] GestureRecognizer 로드 실패:', err);
          status = 'error';
          initPromise = null;
          updateStatusPill();
          updateHudVisibility();
          return false;
        }
      })();

      return initPromise;
    }

    function stopLoop() {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      resetHoldUI();
      updateHudVisibility();
    }

    async function startLoop() {
      stopLoop();
      updateStatusPill();

      if (
        state.step !== 'capture' ||
        state.captureMode !== 'palm' ||
        state.isCapturing ||
        state.demoMode ||
        getCapturedCount() >= 4
      ) {
        return;
      }

      const loaded = await ensureLoaded();
      if (!loaded) return;

      // 로딩 도중 화면이나 모드가 바뀌었을 수 있으므로 재검증
      if (
        state.step !== 'capture' ||
        state.captureMode !== 'palm' ||
        state.isCapturing ||
        state.demoMode ||
        getCapturedCount() >= 4
      ) {
        return;
      }

      updateHudVisibility();

      const tick = () => {
        if (
          state.step !== 'capture' ||
          state.captureMode !== 'palm' ||
          state.isCapturing ||
          state.demoMode ||
          getCapturedCount() >= 4
        ) {
          stopLoop();
          return;
        }

        const now = performance.now();
        const video = dom.cameraVideo;

        // iOS Safari 성능/발열 보호를 위해 약 12fps(80ms 간격)로 추론 스로틀링
        if (
          recognizer &&
          video &&
          video.readyState >= 2 &&
          video.videoWidth > 0 &&
          video.currentTime !== lastVideoTime &&
          now - lastInferMs >= 80
        ) {
          lastInferMs = now;
          lastVideoTime = video.currentTime;

          // MediaPipe VIDEO 모드는 단조 증가(strictly increasing) 타임스탬프 필수
          const ts = Math.max(Math.floor(now), lastTimestampSent + 1);
          lastTimestampSent = ts;

          try {
            const result = recognizer.recognizeForVideo(video, ts);
            const hasOpenPalm =
              result &&
              Array.isArray(result.gestures) &&
              result.gestures.some(
                (handGestures) =>
                  handGestures &&
                  handGestures.length > 0 &&
                  handGestures[0].categoryName === 'Open_Palm' &&
                  handGestures[0].score >= PALM_MIN_SCORE
              );

            if (hasOpenPalm) {
              if (palmStartMs === null) {
                palmStartMs = now;
              }
              lastSeenPalmMs = now;

              const heldMs = now - palmStartMs;
              const pct = Math.min(100, Math.round((heldMs / PALM_HOLD_MS) * 100));
              dom.palmHud.classList.add('is-detecting');
              dom.palmProgressFill.style.width = `${pct}%`;
              dom.palmHudText.textContent = `✋ 손바닥 인식 중... (${(
                Math.min(heldMs, PALM_HOLD_MS) / 1000
              ).toFixed(1)}초 / 0.6초)`;

              if (heldMs >= PALM_HOLD_MS) {
                stopLoop();
                SoundEngine.playPalmRecognized();
                showToast('✋ 손바닥을 인식했어요! 4컷 자동 촬영을 시작합니다.');
                startAutoSequence();
                return;
              }
            } else if (palmStartMs !== null && now - lastSeenPalmMs > 160) {
              // 조명 흔들림 1~2프레임(160ms)은 유예하고, 그 이상 놓치면 초기화
              resetHoldUI();
            }
          } catch (err) {
            console.warn('[MediaPipe] 프레임 추론 예외:', err);
          }
        }

        rafId = requestAnimationFrame(tick);
      };

      rafId = requestAnimationFrame(tick);
    }

    function dispose() {
      stopLoop();
      if (recognizer && typeof recognizer.close === 'function') {
        try {
          recognizer.close();
        } catch (_) {
          // 무시
        }
      }
      recognizer = null;
      initPromise = null;
      status = 'idle';
    }

    return {
      ensureLoaded,
      startLoop,
      stopLoop,
      updateStatusPill,
      updateHudVisibility,
      dispose,
    };
  })();

  /* =========================================================================
     7. UTILITIES (Toast, Flash, Date, Frame Loader, Memory Helpers)
     ========================================================================= */
  let toastTimeout = null;
  function showToast(message, durationMs = 2400) {
    dom.toast.textContent = message;
    dom.toast.classList.add('is-visible');
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
      dom.toast.classList.remove('is-visible');
    }, durationMs);
  }

  function triggerShutterFlash() {
    dom.shutterFlash.classList.remove('is-flashing');
    void dom.shutterFlash.offsetWidth;
    dom.shutterFlash.classList.add('is-flashing');
  }

  function getTodayFormatted() {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    return `${yyyy}.${mm}.${dd}`;
  }

  function getSelectedFrame() {
    return FRAMES.find((f) => f.id === state.selectedFrameId) || FRAMES[0];
  }

  function releaseCanvasMemory(canvas) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    // iOS Safari GPU 캔버스 메모리 즉시 회수
    canvas.width = 0;
    canvas.height = 0;
  }

  function loadFrameImage(src) {
    if (!src) return Promise.resolve(null);
    if (frameImageCache.has(src)) return frameImageCache.get(src);

    const promise = new Promise((resolve) => {
      const img = new Image();
      if (/^https?:\/\//i.test(src) && !src.startsWith(window.location.origin)) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => resolve(img);
      img.onerror = () => {
        console.warn(`[FrameLoader] 이미지를 불러올 수 없습니다: ${src}`);
        resolve(null);
      };
      img.src = src;
    });

    frameImageCache.set(src, promise);
    return promise;
  }

  /* =========================================================================
     8. NAVIGATION & STEP MANAGEMENT
     ========================================================================= */
  const STEP_ORDER = ['start', 'capture', 'edit', 'result'];

  function goToStep(nextStep) {
    cancelActiveCapture();
    PalmGestureEngine.stopLoop();
    stopAutoReturnTimer();
    state.step = nextStep;

    Object.entries(dom.screens).forEach(([key, el]) => {
      el.classList.toggle('is-active', key === nextStep);
    });

    const currentIdx = STEP_ORDER.indexOf(nextStep);
    dom.stepPills.forEach((pill) => {
      const idx = STEP_ORDER.indexOf(pill.dataset.step);
      pill.classList.toggle('is-active', idx === currentIdx);
      pill.classList.toggle('is-done', idx < currentIdx);
    });

    dom.btnHeaderReset.classList.toggle('is-hidden', nextStep === 'start');

    if (nextStep === 'capture') {
      updateCaptureModeUI();
      updateCaptureFrameBadge();
      updateThumbnailsUI();
      updateCaptureButtonsUI();
      if (!state.demoMode && !state.stream) {
        CameraManager.start().then((ok) => {
          if (ok && state.step === 'capture' && state.captureMode === 'palm') {
            PalmGestureEngine.startLoop();
          }
        });
      } else if (state.captureMode === 'palm') {
        PalmGestureEngine.startLoop();
      }
    } else if (nextStep === 'start') {
      CameraManager.stop();
    } else if (nextStep === 'edit') {
      renderQuickFrameChips();
      renderCompositePreview();
    } else if (nextStep === 'result') {
      CameraManager.stop();
      prepareResultAndUploadQr();
    }
  }

  /* =========================================================================
     9. STEP 1: FRAME SELECTION & MINI PREVIEW
     ========================================================================= */
  async function renderFramePreviewToCanvas(canvas, frame) {
    const overlayImg = frame.type === 'png' ? await loadFrameImage(frame.src) : null;
    if (canvas === dom.startPreviewCanvas && frame.id !== state.selectedFrameId) return;

    const ctx = canvas.getContext('2d');
    const scaleX = canvas.width / frame.width;
    const scaleY = canvas.height / frame.height;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scaleX, scaleY);

    ctx.fillStyle = frame.bgColor || '#FFFFFF';
    ctx.fillRect(0, 0, frame.width, frame.height);

    // 1) 4컷 사진 영역 플레이스홀더를 먼저 그림
    frame.slots.forEach((slot, idx) => {
      const slotW = slot.width ?? slot.w;
      const slotH = slot.height ?? slot.h;
      ctx.fillStyle = idx % 2 === 0 ? '#EAE4DC' : '#E3DDD4';
      ctx.fillRect(slot.x, slot.y, slotW, slotH);

      ctx.fillStyle = '#A89F96';
      ctx.font = '700 56px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`0${idx + 1}`, slot.x + slotW / 2, slot.y + slotH / 2);
    });

    // 2) 투명 PNG 프레임을 맨 위에 정방향으로 덮어씌움
    if (frame.type === 'png') {
      if (overlayImg) {
        ctx.drawImage(overlayImg, 0, 0, frame.width, frame.height);
      } else {
        drawMissingPngFallback(ctx, frame);
      }
    } else {
      drawPastelFrameArtwork(ctx, frame, true);
    }

    ctx.restore();
  }

  function renderFrameCards() {
    dom.frameGrid.innerHTML = '';

    FRAMES.forEach((frame) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'frame-card';
      btn.dataset.frameId = frame.id;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(frame.id === state.selectedFrameId));
      if (frame.id === state.selectedFrameId) btn.classList.add('is-selected');

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'frame-thumb-wrap';

      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = 240;
      thumbCanvas.height = 360;
      thumbWrap.appendChild(thumbCanvas);

      const badge = document.createElement('span');
      badge.className = 'frame-card-badge';
      badge.textContent = frame.badge;

      const title = document.createElement('span');
      title.className = 'frame-card-title';
      title.textContent = frame.name;

      btn.appendChild(thumbWrap);
      btn.appendChild(badge);
      btn.appendChild(title);

      btn.addEventListener('click', () => selectFrame(frame.id));
      dom.frameGrid.appendChild(btn);
      renderFramePreviewToCanvas(thumbCanvas, frame);
    });
  }

  function selectFrame(frameId) {
    state.selectedFrameId = frameId;
    const frame = getSelectedFrame();

    dom.frameGrid.querySelectorAll('.frame-card').forEach((card) => {
      const isSelected = card.dataset.frameId === frameId;
      card.classList.toggle('is-selected', isSelected);
      card.setAttribute('aria-checked', String(isSelected));
    });

    dom.startFrameBadge.textContent = frame.badge;
    dom.startFrameName.textContent = frame.name;
    dom.startFrameDesc.textContent = frame.description;
    renderFramePreviewToCanvas(dom.startPreviewCanvas, frame);
  }

  /* =========================================================================
     10. STEP 2: iOS SAFARI CAMERA MANAGER & 4-CUT SHOOTING
     ========================================================================= */
  const CameraManager = (() => {
    async function start() {
      stop();
      state.demoMode = false;
      dom.cameraFallback.classList.add('is-hidden');

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showError(
          '카메라를 사용할 수 없는 환경이에요',
          'iPad Safari에서는 HTTPS(또는 GitHub Pages) 주소로 접속해야 전면 카메라가 동작합니다.'
        );
        return false;
      }

      const constraintSteps = [
        {
          audio: false,
          video: {
            facingMode: { ideal: 'user' },
            width: { ideal: 1920 },
            height: { ideal: 1440 },
          },
        },
        {
          audio: false,
          video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } },
        },
        { audio: false, video: { facingMode: 'user' } },
        { audio: false, video: true },
      ];

      let stream = null;
      let lastError = null;

      for (const constraints of constraintSteps) {
        try {
          stream = await navigator.mediaDevices.getUserMedia(constraints);
          break;
        } catch (err) {
          lastError = err;
          if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
            break;
          }
        }
      }

      if (!stream) {
        const isDenied =
          lastError &&
          (lastError.name === 'NotAllowedError' || lastError.name === 'PermissionDeniedError');
        showError(
          isDenied ? '카메라 권한이 거부되었어요' : '카메라를 연결할 수 없어요',
          isDenied
            ? '아이패드 설정 > Safari > 카메라 권한을 허용한 뒤 다시 시도해 주세요.'
            : '전면 카메라가 없거나 다른 앱이 사용 중입니다. 아래 샘플 모드로 전체 기능을 테스트할 수 있어요.'
        );
        return false;
      }

      state.stream = stream;

      const video = dom.cameraVideo;
      video.setAttribute('playsinline', '');
      video.setAttribute('webkit-playsinline', '');
      video.playsInline = true;
      video.muted = true;
      video.autoplay = true;
      video.srcObject = stream;

      try {
        await video.play();
      } catch (err) {
        console.warn('[Camera] video.play() 경고:', err);
      }

      return true;
    }

    function stop() {
      if (state.stream) {
        state.stream.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch (_) {
            // 무시
          }
        });
        state.stream = null;
      }
      if (dom.cameraVideo && dom.cameraVideo.srcObject) {
        dom.cameraVideo.srcObject = null;
      }
    }

    function showError(title, desc) {
      dom.cameraErrorTitle.textContent = title;
      dom.cameraErrorDesc.textContent = desc;
      dom.cameraFallback.classList.remove('is-hidden');
    }

    function enableDemoMode() {
      stop();
      PalmGestureEngine.stopLoop();
      state.demoMode = true;
      dom.cameraFallback.classList.add('is-hidden');
      PalmGestureEngine.updateStatusPill();
      showToast('샘플 모드가 켜졌어요! 자동 촬영 버튼을 눌러 체험해 보세요.');
    }

    /**
     * 미리보기(<video style="transform: scaleX(-1)">)와 동일한 좌우 반전 상태로 캡처
     */
    function captureMirroredShot(slotIndex) {
      if (state.demoMode || !dom.cameraVideo.videoWidth) {
        return createDemoShotCanvas(slotIndex);
      }

      const video = dom.cameraVideo;
      const vw = video.videoWidth;
      const vh = video.videoHeight;

      const maxDim = 1280;
      const scale = Math.min(1, maxDim / Math.max(vw, vh));
      const outW = Math.round(vw * scale);
      const outH = Math.round(vh * scale);

      const shotCanvas = document.createElement('canvas');
      shotCanvas.width = outW;
      shotCanvas.height = outH;

      const ctx = shotCanvas.getContext('2d');
      ctx.save();
      ctx.translate(outW, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(video, 0, 0, outW, outH);
      ctx.restore();

      return shotCanvas;
    }

    function createDemoShotCanvas(slotIndex) {
      const palettes = [
        ['#FFD9E2', '#FFF1D6', '#693445', 'CUT 01 · SMILE'],
        ['#D7F3E7', '#FFF8E2', '#225042', 'CUT 02 · V-SIGN'],
        ['#E6DEFF', '#FFEBF2', '#47367A', 'CUT 03 · HEART'],
        ['#FFE7C7', '#E3F4FF', '#6E451F', 'CUT 04 · CHEERS'],
      ];
      const [c1, c2, ink, label] = palettes[slotIndex % 4];

      const canvas = document.createElement('canvas');
      canvas.width = 720;
      canvas.height = 960;
      const ctx = canvas.getContext('2d');

      const grad = ctx.createLinearGradient(0, 0, 720, 960);
      grad.addColorStop(0, c1);
      grad.addColorStop(1, c2);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 720, 960);

      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(360, 430, 175, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.arc(300, 405, 16, 0, Math.PI * 2);
      ctx.arc(420, 405, 16, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 150, 175, 0.55)';
      ctx.beginPath();
      ctx.arc(260, 445, 24, 0, Math.PI * 2);
      ctx.arc(460, 445, 24, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = ink;
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(360, 435, 48, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();

      ctx.fillStyle = ink;
      ctx.font = '800 34px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(label, 360, 720);

      ctx.font = '600 22px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText('NURIM 4CUT SAMPLE', 360, 770);

      return canvas;
    }

    return { start, stop, enableDemoMode, captureMirroredShot };
  })();

  function updateCaptureModeUI() {
    const isPalm = state.captureMode === 'palm';
    dom.btnModePalm.classList.toggle('is-active', isPalm);
    dom.btnModePalm.setAttribute('aria-selected', String(isPalm));
    dom.palmStateBadge.textContent = isPalm ? 'ON' : 'OFF';

    dom.btnModeTouch.classList.toggle('is-active', !isPalm);
    dom.btnModeTouch.setAttribute('aria-selected', String(!isPalm));
    dom.touchStateBadge.textContent = `${state.timerSec}초`;

    PalmGestureEngine.updateStatusPill();
    PalmGestureEngine.updateHudVisibility();
  }

  function setCaptureMode(mode) {
    state.captureMode = mode;
    updateCaptureModeUI();
    if (mode === 'palm' && state.step === 'capture' && !state.isCapturing && !state.demoMode) {
      PalmGestureEngine.startLoop();
    } else {
      PalmGestureEngine.stopLoop();
    }
  }

  function updateCaptureFrameBadge() {
    dom.captureFramePill.textContent = getSelectedFrame().name;
  }

  function getCapturedCount() {
    return state.shots.filter(Boolean).length;
  }

  function updateCaptureButtonsUI() {
    const count = getCapturedCount();
    const allDone = count === 4;

    if (state.isCapturing) {
      dom.btnShootTrigger.classList.remove('is-hidden', 'btn-primary');
      dom.btnShootTrigger.classList.add('btn-reset');
      dom.btnShootTrigger.textContent = '촬영 취소하기';
      dom.btnToEdit.classList.add('is-hidden');
      dom.btnRetakeAll.classList.add('is-hidden');
      dom.btnBackToStart.disabled = true;
    } else if (allDone) {
      dom.btnShootTrigger.classList.add('is-hidden');
      dom.btnToEdit.classList.remove('is-hidden');
      dom.btnRetakeAll.classList.remove('is-hidden');
      dom.btnBackToStart.disabled = false;
      dom.captureStatusPill.textContent = '4 / 4 컷 촬영 완료!';
      dom.thumbTrayTip.textContent = '마음에 안 드는 컷을 터치하면 그 컷만 개별 재촬영돼요';
    } else {
      dom.btnShootTrigger.classList.remove('is-hidden', 'btn-reset');
      dom.btnShootTrigger.classList.add('btn-primary');
      dom.btnShootTrigger.textContent =
        count === 0 ? '4컷 자동 촬영 시작' : `남은 ${4 - count}컷 이어 찍기`;
      dom.btnToEdit.classList.add('is-hidden');
      dom.btnRetakeAll.classList.toggle('is-hidden', count === 0);
      dom.btnBackToStart.disabled = false;
      dom.captureStatusPill.textContent = `준비 완료 · ${count} / 4 컷`;
      dom.thumbTrayTip.textContent =
        '촬영 후 마음에 안 드는 컷을 터치하면 그 컷만 개별 재촬영돼요';
    }
  }

  function updateThumbnailsUI(capturingIndex = -1) {
    dom.thumbSlots.forEach((slotBtn, idx) => {
      const hasShot = Boolean(state.shots[idx]);
      const img = slotBtn.querySelector('.thumb-img');
      const placeholder = slotBtn.querySelector('.thumb-placeholder');
      const retakeTag = slotBtn.querySelector('.thumb-retake-tag');

      slotBtn.classList.toggle('is-filled', hasShot);
      slotBtn.classList.toggle('is-capturing', idx === capturingIndex);
      slotBtn.disabled = state.isCapturing || !hasShot;

      if (hasShot && state.thumbUrls[idx]) {
        if (img.src !== state.thumbUrls[idx]) img.src = state.thumbUrls[idx];
        img.classList.remove('is-hidden');
        placeholder.classList.add('is-hidden');
        retakeTag.classList.toggle('is-hidden', state.isCapturing);
      } else {
        img.removeAttribute('src');
        img.classList.add('is-hidden');
        placeholder.classList.remove('is-hidden');
        retakeTag.classList.add('is-hidden');
      }
    });
  }

  function storeShotAt(index, shotCanvas) {
    if (state.shots[index]) releaseCanvasMemory(state.shots[index]);
    if (state.thumbUrls[index]) {
      URL.revokeObjectURL(state.thumbUrls[index]);
      state.thumbUrls[index] = null;
    }

    state.shots[index] = shotCanvas;

    return new Promise((resolve) => {
      shotCanvas.toBlob(
        (blob) => {
          state.thumbUrls[index] = blob
            ? URL.createObjectURL(blob)
            : shotCanvas.toDataURL('image/jpeg', 0.78);
          resolve();
        },
        'image/jpeg',
        0.78
      );
    });
  }

  function cancelActiveCapture() {
    state.captureRunId += 1;
    state.isCapturing = false;
    if (state.activeTimerHandle) {
      clearTimeout(state.activeTimerHandle);
      state.activeTimerHandle = null;
    }
    dom.countdownOverlay.classList.add('is-hidden');
    updateThumbnailsUI(-1);
    updateCaptureButtonsUI();
    if (state.step === 'capture' && state.captureMode === 'palm' && getCapturedCount() < 4) {
      PalmGestureEngine.startLoop();
    }
  }

  function waitWithCancel(ms, runId) {
    return new Promise((resolve) => {
      state.activeTimerHandle = setTimeout(() => {
        state.activeTimerHandle = null;
        resolve(state.captureRunId === runId);
      }, ms);
    });
  }

  async function runCountdownAndCapture(slotIndex, runId, isSingleRetake) {
    if (state.captureRunId !== runId) return false;

    dom.captureStatusPill.textContent = isSingleRetake
      ? `${slotIndex + 1}번 컷 재촬영 중`
      : `${slotIndex + 1} / 4 컷 촬영 중`;
    dom.countdownHint.textContent = isSingleRetake
      ? `${slotIndex + 1}번 컷을 다시 찍어요! 포즈를 잡아주세요`
      : `${slotIndex + 1}번째 컷! 카메라를 보고 웃어주세요`;

    updateThumbnailsUI(slotIndex);
    dom.countdownOverlay.classList.remove('is-hidden');

    for (let sec = state.timerSec; sec >= 1; sec--) {
      if (state.captureRunId !== runId) return false;
      dom.countdownNumber.textContent = String(sec);
      SoundEngine.playBeep(sec === 1);
      const ok = await waitWithCancel(1000, runId);
      if (!ok) return false;
    }

    dom.countdownOverlay.classList.add('is-hidden');
    triggerShutterFlash();
    SoundEngine.playShutter();

    const capturedCanvas = CameraManager.captureMirroredShot(slotIndex);
    await storeShotAt(slotIndex, capturedCanvas);

    if (state.captureRunId !== runId) return false;
    updateThumbnailsUI(-1);
    return true;
  }

  async function startAutoSequence() {
    if (state.isCapturing) return;
    if (!state.demoMode && !state.stream) {
      const ok = await CameraManager.start();
      if (!ok) return;
    }

    SoundEngine.unlock();
    PalmGestureEngine.stopLoop();

    const runId = ++state.captureRunId;
    state.isCapturing = true;
    updateCaptureButtonsUI();

    for (let idx = 0; idx < 4; idx++) {
      if (state.shots[idx]) continue;
      const ok = await runCountdownAndCapture(idx, runId, false);
      if (!ok) return;

      const hasMoreEmpty = state.shots.some((s) => !s);
      if (hasMoreEmpty) {
        const cont = await waitWithCancel(750, runId);
        if (!cont) return;
      }
    }

    if (state.captureRunId !== runId) return;
    state.isCapturing = false;
    updateThumbnailsUI(-1);
    updateCaptureButtonsUI();
    PalmGestureEngine.updateHudVisibility();
    showToast('4컷 촬영 완료! 마음에 안 드는 컷을 터치하면 다시 찍을 수 있어요.');
  }

  async function retakeSingleCut(slotIndex) {
    if (state.isCapturing) return;
    if (!state.demoMode && !state.stream) {
      const ok = await CameraManager.start();
      if (!ok) return;
    }

    SoundEngine.unlock();
    PalmGestureEngine.stopLoop();

    const runId = ++state.captureRunId;
    state.isCapturing = true;
    updateCaptureButtonsUI();

    const ok = await runCountdownAndCapture(slotIndex, runId, true);
    if (!ok) return;

    state.isCapturing = false;
    updateThumbnailsUI(-1);
    updateCaptureButtonsUI();
    showToast(`${slotIndex + 1}번 컷이 새로 촬영되었어요!`);
  }

  function clearAllShots() {
    cancelActiveCapture();
    for (let i = 0; i < 4; i++) {
      if (state.shots[i]) {
        releaseCanvasMemory(state.shots[i]);
        state.shots[i] = null;
      }
      if (state.thumbUrls[i]) {
        URL.revokeObjectURL(state.thumbUrls[i]);
        state.thumbUrls[i] = null;
      }
    }
    updateThumbnailsUI(-1);
    updateCaptureButtonsUI();
    if (state.step === 'capture' && state.captureMode === 'palm' && !state.demoMode) {
      PalmGestureEngine.startLoop();
    }
  }

  /* =========================================================================
     11. STEP 3: HIGH-RES 1200×1800 COMPOSITOR & PIXEL-LEVEL FILTERS
     ========================================================================= */
  const BRIGHT_LUT_R = new Uint8ClampedArray(256);
  const BRIGHT_LUT_G = new Uint8ClampedArray(256);
  const BRIGHT_LUT_B = new Uint8ClampedArray(256);
  const BW_CURVE_LUT = new Uint8ClampedArray(256);

  (function buildFilterLUTs() {
    for (let i = 0; i < 256; i++) {
      const n = i / 255;
      const lifted = Math.pow(n, 0.80) * 0.96 + 0.04;
      BRIGHT_LUT_R[i] = Math.min(255, Math.round(lifted * 255 * 1.035));
      BRIGHT_LUT_G[i] = Math.min(255, Math.round(lifted * 255 * 1.01));
      BRIGHT_LUT_B[i] = Math.min(255, Math.round(lifted * 255 * 1.015));

      const sCurve =
        n < 0.5 ? 0.5 * Math.pow(2 * n, 1.24) : 1 - 0.5 * Math.pow(2 * (1 - n), 1.24);
      BW_CURVE_LUT[i] = Math.min(255, Math.max(0, Math.round((sCurve * 0.94 + 0.03) * 255)));
    }
  })();

  function drawImageCover(ctx, source, dx, dy, dw, dh) {
    const sw = source.width;
    const sh = source.height;
    if (!sw || !sh) return;

    const srcRatio = sw / sh;
    const dstRatio = dw / dh;

    let cropW = sw;
    let cropH = sh;
    let cropX = 0;
    let cropY = 0;

    if (srcRatio > dstRatio) {
      cropW = sh * dstRatio;
      cropX = (sw - cropW) / 2;
    } else {
      cropH = sw / dstRatio;
      cropY = (sh - cropH) / 2;
    }

    ctx.drawImage(source, cropX, cropY, cropW, cropH, dx, dy, dw, dh);
  }

  function applyFilterToRegion(ctx, x, y, w, h, filterName) {
    if (filterName === 'original') return;

    const imgData = ctx.getImageData(x, y, w, h);
    const data = imgData.data;

    if (filterName === 'bright') {
      for (let i = 0; i < data.length; i += 4) {
        data[i] = BRIGHT_LUT_R[data[i]];
        data[i + 1] = BRIGHT_LUT_G[data[i + 1]];
        data[i + 2] = BRIGHT_LUT_B[data[i + 2]];
      }
    } else if (filterName === 'bw') {
      for (let i = 0; i < data.length; i += 4) {
        const lum = Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
        const v = BW_CURVE_LUT[lum];
        data[i] = v;
        data[i + 1] = v;
        data[i + 2] = v;
      }
    }

    ctx.putImageData(imgData, x, y);
  }

  function drawPastelFrameArtwork(ctx, frame, includeDate) {
    const w = frame.width;
    const h = frame.height;

    ctx.strokeStyle = frame.borderColor || '#DDD';
    ctx.lineWidth = 4;
    frame.slots.forEach((slot) =>
      ctx.strokeRect(slot.x, slot.y, slot.width ?? slot.w, slot.height ?? slot.h)
    );

    ctx.strokeStyle = frame.accentColor || '#DDD';
    ctx.lineWidth = 5;
    ctx.strokeRect(24, 24, w - 48, h - 48);

    ctx.fillStyle = frame.accentColor || '#DDD';
    [w / 2 - 44, w / 2, w / 2 + 44].forEach((cx) => {
      ctx.beginPath();
      ctx.arc(cx, 58, 7, 0, Math.PI * 2);
      ctx.fill();
    });

    ctx.fillStyle = frame.inkColor || '#2E2927';
    ctx.font = '800 54px -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(frame.footerTitle || '누림네컷', w / 2, 1626);

    ctx.fillStyle = frame.subInkColor || '#777';
    ctx.font = '700 24px -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif';
    const subtitle = includeDate
      ? `${frame.footerSubtitle || 'NURIM 4CUT'}  ·  ${getTodayFormatted()}`
      : frame.footerSubtitle || 'NURIM 4CUT';
    ctx.fillText(subtitle, w / 2, 1696);
  }

  function drawMissingPngFallback(ctx, frame) {
    ctx.strokeStyle = frame.accentColor || '#BEB0F5';
    ctx.lineWidth = 8;
    ctx.strokeRect(24, 24, frame.width - 48, frame.height - 48);

    ctx.fillStyle = '#5C4B8A';
    ctx.font = '800 36px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PNG FRAME NOT FOUND', frame.width / 2, 1630);
    ctx.font = '600 22px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(frame.src || '', frame.width / 2, 1685);
  }

  /**
   * 1200×1800px 최종 4컷 합성 파이프라인
   * - 1단계: 촬영된 4컷 사진(좌우 반전 상태 유지)을 지정 좌표에 object-fit: cover 크롭 + 필터 적용
   * - 2단계: 선택된 투명 PNG 프레임을 맨 위에 정방향(좌우 반전 없음)으로 덮어씌우기
   *          (캐릭터·선물상자 장식이 사진 칸 테두리에 걸쳐도 사진 위로 자연스럽게 배치됨)
   */
  async function composeFinalCanvas(targetCanvas) {
    const frame = getSelectedFrame();
    const overlayImg = frame.type === 'png' ? await loadFrameImage(frame.src) : null;
    if (frame.id !== state.selectedFrameId) return;

    const canvasW = frame.width || CANVAS_WIDTH;
    const canvasH = frame.height || CANVAS_HEIGHT;
    targetCanvas.width = canvasW;
    targetCanvas.height = canvasH;

    const ctx = targetCanvas.getContext('2d', { willReadFrequently: true });
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, canvasW, canvasH);

    // 캔버스 배경 채우기
    ctx.fillStyle = frame.bgColor || '#FFFFFF';
    ctx.fillRect(0, 0, canvasW, canvasH);

    // 1) 4컷 사진(좌우 반전 상태 유지)을 정확한 좌표에 object-fit: cover 방식으로 먼저 그리기
    frame.slots.forEach((slot, idx) => {
      const slotW = slot.width ?? slot.w;
      const slotH = slot.height ?? slot.h;
      const shot = state.shots[idx];

      ctx.save();
      ctx.beginPath();
      ctx.rect(slot.x, slot.y, slotW, slotH);
      ctx.clip();

      if (shot) {
        drawImageCover(ctx, shot, slot.x, slot.y, slotW, slotH);
        applyFilterToRegion(ctx, slot.x, slot.y, slotW, slotH, state.filter);
      } else {
        ctx.fillStyle = '#EAE4DC';
        ctx.fillRect(slot.x, slot.y, slotW, slotH);
      }
      ctx.restore();
    });

    // 2) 선택된 투명 PNG 프레임을 맨 위에 정방향으로 덮어씌우기
    if (frame.type === 'png') {
      if (overlayImg) {
        ctx.drawImage(overlayImg, 0, 0, canvasW, canvasH);
      } else {
        drawMissingPngFallback(ctx, frame);
      }
    } else {
      drawPastelFrameArtwork(ctx, frame, state.showDateStamp);
    }

    ctx.restore();
  }

  let compositeRenderToken = 0;
  async function renderCompositePreview() {
    const token = ++compositeRenderToken;
    await composeFinalCanvas(dom.compositeCanvas);
    if (token !== compositeRenderToken) return;
  }

  function renderQuickFrameChips() {
    dom.quickFrameRow.innerHTML = '';
    FRAMES.forEach((frame) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'quick-frame-chip';
      if (frame.id === state.selectedFrameId) chip.classList.add('is-active');

      const swatch = document.createElement('span');
      swatch.className = 'chip-swatch';
      swatch.style.backgroundColor = frame.bgColor || '#FFFFFF';

      const text = document.createElement('span');
      text.textContent = frame.name;

      chip.appendChild(swatch);
      chip.appendChild(text);
      chip.addEventListener('click', () => {
        selectFrame(frame.id);
        renderQuickFrameChips();
        renderCompositePreview();
      });

      dom.quickFrameRow.appendChild(chip);
    });
  }

  /* =========================================================================
     12. STEP 4: QR-ONLY UPLOAD (Google Apps Script) & 90s AUTO HOME RETURN
     ========================================================================= */
  function revokeResultPreviewUrl() {
    if (state.resultPreviewUrl) {
      URL.revokeObjectURL(state.resultPreviewUrl);
      state.resultPreviewUrl = null;
    }
  }

  function clearQrDisplay() {
    dom.qrRenderTarget.innerHTML = '';
    dom.qrFallbackCanvas.classList.add('is-hidden');
    const ctx = dom.qrFallbackCanvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, dom.qrFallbackCanvas.width, dom.qrFallbackCanvas.height);
  }

  function renderQrCode(url) {
    clearQrDisplay();

    // 1순위: qrcode.js 라이브러리 사용
    if (typeof window.QRCode === 'function') {
      try {
        new window.QRCode(dom.qrRenderTarget, {
          text: url,
          width: 244,
          height: 244,
          colorDark: '#2E2927',
          colorLight: '#FFFFFF',
          correctLevel: window.QRCode.CorrectLevel ? window.QRCode.CorrectLevel.M : 0,
        });
        return;
      } catch (err) {
        console.warn('[QRCode] qrcode.js 렌더링 실패, 내장 인코더로 폴백:', err);
      }
    }

    // 2순위: 외부 CDN 차단/오프라인 시 내장 순수 JS ISO/IEC 18004 QR 인코더로 즉시 렌더링
    dom.qrFallbackCanvas.classList.remove('is-hidden');
    QRCodeFallback.drawToCanvas(dom.qrFallbackCanvas, url);
  }

  function stopAutoReturnTimer() {
    if (state.autoReturnInterval !== null) {
      clearInterval(state.autoReturnInterval);
      state.autoReturnInterval = null;
    }
  }

  function startAutoReturnTimer() {
    stopAutoReturnTimer();
    state.autoReturnRemaining = AUTO_RETURN_SECONDS;

    const updateUI = () => {
      dom.autoReturnText.textContent = `${state.autoReturnRemaining}초 후 첫 화면으로 자동 이동합니다`;
      const pct = Math.max(0, (state.autoReturnRemaining / AUTO_RETURN_SECONDS) * 100);
      dom.autoReturnBar.style.width = `${pct}%`;
    };

    updateUI();

    state.autoReturnInterval = setInterval(() => {
      state.autoReturnRemaining -= 1;
      if (state.autoReturnRemaining <= 0) {
        stopAutoReturnTimer();
        resetSession('90초가 지나 첫 화면으로 돌아왔어요.');
        return;
      }
      updateUI();
    }, 1000);
  }

  function buildFileName() {
    const now = new Date();
    const stamp = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
      '_',
      String(now.getHours()).padStart(2, '0'),
      String(now.getMinutes()).padStart(2, '0'),
      String(now.getSeconds()).padStart(2, '0'),
    ].join('');
    return `nurim-4cut-${stamp}.jpg`;
  }

  /**
   * Google Apps Script 웹앱(GAS_WEBAPP_URL)으로 완성 이미지 Base64 POST 전송
   * - GAS는 CORS Preflight(OPTIONS)를 지원하지 않으므로
   *   Content-Type을 'text/plain;charset=utf-8'로 전송(Simple Request)합니다.
   */
  async function uploadToGoogleAppsScript(dataUrl) {
    const endpoint = getGasWebappUrl();
    const fileName = buildFileName();

    // GAS_WEBAPP_URL이 비어 있을 때: 테스트 더미 모드
    if (!endpoint) {
      await new Promise((r) => setTimeout(r, 550));
      const dummyId = Math.random().toString(36).slice(2, 9).toUpperCase();
      const base =
        window.location.href && /^https?:\/\//i.test(window.location.href)
          ? window.location.href.split('#')[0].split('?')[0]
          : 'https://nurim-4cut.github.io/';
      return {
        isDummy: true,
        qrUrl: `${base}?nurim_demo=${dummyId}`,
      };
    }

    const base64Body = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
    const payload = {
      fileName,
      mimeType: 'image/jpeg',
      imageBase64: base64Body,
    };

    const res = await fetch(endpoint, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      throw new Error(`서버 응답 오류 (HTTP ${res.status})`);
    }

    const json = await res.json();
    if (!json || json.ok === false) {
      throw new Error((json && json.error) || 'Google Drive 업로드 실패');
    }

    const qrUrl = json.qrUrl || json.downloadUrl || json.viewUrl;
    if (!qrUrl) {
      throw new Error('응답에 다운로드 링크가 포함되어 있지 않습니다.');
    }

    return {
      isDummy: false,
      qrUrl,
    };
  }

  async function prepareResultAndUploadQr() {
    const runId = ++state.uploadRunId;
    stopAutoReturnTimer();
    revokeResultPreviewUrl();
    clearQrDisplay();

    dom.qrLoading.classList.remove('is-hidden');
    dom.qrErrorBox.classList.add('is-hidden');
    dom.qrLoadingLabel.textContent = '1200×1800 이미지 합성 중...';
    dom.qrModeBadge.textContent = '전송 중';
    dom.qrModeBadge.classList.remove('is-live');
    dom.qrStatusText.textContent = '완성된 누림네컷을 클라우드로 전송하고 있어요...';
    dom.autoReturnText.textContent = 'QR코드가 생성되면 90초 카운트다운이 시작됩니다';
    dom.autoReturnBar.style.width = '100%';

    await composeFinalCanvas(dom.compositeCanvas);
    if (runId !== state.uploadRunId) return;

    // 좌측 미리보기 이미지 바인딩 (Blob URL로 메모리 효율화)
    let dataUrl = '';
    try {
      dataUrl = dom.compositeCanvas.toDataURL('image/jpeg', 0.92);
    } catch (err) {
      console.error('[Export] 캔버스 Base64 변환 실패:', err);
      dom.qrLoading.classList.add('is-hidden');
      dom.qrErrorBox.classList.remove('is-hidden');
      dom.qrErrorMsg.textContent =
        '로컬 file:// 보안 제한으로 변환할 수 없습니다. 로컬 서버 또는 GitHub Pages에서 열어주세요.';
      return;
    }

    dom.compositeCanvas.toBlob(
      (blob) => {
        if (runId !== state.uploadRunId) return;
        if (blob) {
          state.resultPreviewUrl = URL.createObjectURL(blob);
          dom.resultImage.src = state.resultPreviewUrl;
        } else {
          dom.resultImage.src = dataUrl;
        }
      },
      'image/jpeg',
      0.9
    );

    const hasGasUrl = Boolean(getGasWebappUrl());
    dom.qrLoadingLabel.textContent = hasGasUrl
      ? 'Google Drive 업로드 중...'
      : '테스트용 더미 QR 생성 중...';

    try {
      const { isDummy, qrUrl } = await uploadToGoogleAppsScript(dataUrl);
      if (runId !== state.uploadRunId) return;

      renderQrCode(qrUrl);
      dom.qrLoading.classList.add('is-hidden');

      if (isDummy) {
        dom.qrModeBadge.textContent = '테스트 더미 모드';
        dom.qrModeBadge.classList.remove('is-live');
        dom.qrStatusText.textContent =
          'GAS_WEBAPP_URL이 비어 있어 테스트 QR이 표시되었습니다. (상단 ‘누림네컷’ 로고 5회 탭 또는 app.js에서 URL을 설정하세요)';
      } else {
        dom.qrModeBadge.textContent = 'Google Drive 연동 완료';
        dom.qrModeBadge.classList.add('is-live');
        dom.qrStatusText.textContent =
          '스마트폰 기본 카메라로 QR코드를 비추면 방금 찍은 누림네컷을 바로 저장할 수 있어요!';
      }

      // QR코드가 화면에 표시된 순간부터 90초 자동 복귀 타이머 시작
      startAutoReturnTimer();
    } catch (err) {
      if (runId !== state.uploadRunId) return;
      console.error('[GAS Upload Error]', err);
      dom.qrLoading.classList.add('is-hidden');
      dom.qrErrorBox.classList.remove('is-hidden');
      dom.qrModeBadge.textContent = '전송 오류';
      dom.qrErrorMsg.textContent = `업로드 실패: ${err.message}`;
      dom.qrStatusText.textContent = '네트워크 상태 또는 GAS_WEBAPP_URL 배포 권한을 확인해 주세요.';
    }
  }

  /* =========================================================================
     13. CLEAN SESSION RESET (촬영 데이터 & 메모리 완전 초기화 후 홈 복귀)
     ========================================================================= */
  function resetSession(toastMessage = '촬영 데이터가 깔끔하게 초기화되었어요.') {
    state.uploadRunId += 1;
    stopAutoReturnTimer();
    cancelActiveCapture();
    PalmGestureEngine.stopLoop();
    clearAllShots();
    revokeResultPreviewUrl();
    clearQrDisplay();

    dom.resultImage.removeAttribute('src');
    const compCtx = dom.compositeCanvas.getContext('2d');
    if (compCtx) compCtx.clearRect(0, 0, dom.compositeCanvas.width, dom.compositeCanvas.height);

    // 기본 상태 복원
    state.filter = 'original';
    state.timerSec = 3;
    state.showDateStamp = true;
    state.captureMode = 'palm';

    dom.filterButtons.forEach((b) =>
      b.classList.toggle('is-active', b.dataset.filter === 'original')
    );
    dom.timerButtons.forEach((b) => {
      const active = Number(b.dataset.timer) === 3;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-checked', String(active));
    });
    dom.btnDateToggle.classList.add('is-on');
    dom.btnDateToggle.setAttribute('aria-pressed', 'true');
    dom.dateToggleLabel.textContent = '표시';

    goToStep('start');
    if (toastMessage) showToast(toastMessage);
  }

  /* =========================================================================
     14. BUILT-IN PURE JS ISO/IEC 18004 QR FALLBACK (CDN 오프라인 대비)
     ========================================================================= */
  const QRCodeFallback = (() => {
    const GF_EXP = new Uint8Array(512);
    const GF_LOG = new Uint8Array(256);
    (() => {
      let x = 1;
      for (let i = 0; i < 255; i++) {
        GF_EXP[i] = x;
        GF_LOG[x] = i;
        x <<= 1;
        if (x & 0x100) x ^= 0x11d;
      }
      for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
    })();

    const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

    function rsRemainder(data, ecLen) {
      let poly = [1];
      for (let i = 0; i < ecLen; i++) {
        const next = new Array(poly.length + 1).fill(0);
        for (let j = 0; j < poly.length; j++) {
          next[j] ^= poly[j];
          next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
        }
        poly = next;
      }
      const rem = new Uint8Array(ecLen);
      for (let i = 0; i < data.length; i++) {
        const factor = data[i] ^ rem[0];
        for (let j = 0; j < ecLen - 1; j++) rem[j] = rem[j + 1] ^ gfMul(poly[j + 1], factor);
        rem[ecLen - 1] = gfMul(poly[ecLen], factor);
      }
      return rem;
    }

    const SPECS = [
      null,
      [1, 7, 1, 19, 0, 0, []],
      [2, 10, 1, 34, 0, 0, [6, 18]],
      [3, 15, 1, 55, 0, 0, [6, 22]],
      [4, 20, 1, 80, 0, 0, [6, 26]],
      [5, 26, 1, 108, 0, 0, [6, 30]],
      [6, 18, 2, 68, 0, 0, [6, 34]],
      [7, 20, 2, 78, 0, 0, [6, 22, 38]],
      [8, 24, 2, 97, 0, 0, [6, 24, 42]],
      [9, 30, 2, 116, 0, 0, [6, 26, 46]],
      [10, 18, 2, 68, 2, 69, [6, 28, 50]],
    ];

    function createMatrix(text) {
      const bytes = Array.from(new TextEncoder().encode(text));
      let version = 10;
      for (let v = 1; v <= 10; v++) {
        const [, , g1B, g1D, g2B, g2D] = SPECS[v];
        const total = g1B * g1D + g2B * g2D;
        const cap = Math.floor((total * 8 - 4 - (v <= 9 ? 8 : 16)) / 8);
        if (bytes.length <= cap) {
          version = v;
          break;
        }
      }

      const [, ecPerBlock, g1B, g1D, g2B, g2D, alignCoords] = SPECS[version];
      const totalDataCW = g1B * g1D + g2B * g2D;
      const countBits = version <= 9 ? 8 : 16;
      const payload = bytes.slice(0, Math.floor((totalDataCW * 8 - 4 - countBits) / 8));

      const bits = [];
      const pushBits = (val, len) => {
        for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
      };
      pushBits(0b0100, 4);
      pushBits(payload.length, countBits);
      payload.forEach((b) => pushBits(b, 8));
      pushBits(0, Math.min(4, totalDataCW * 8 - bits.length));
      while (bits.length % 8 !== 0) bits.push(0);

      const dataCW = [];
      for (let i = 0; i < bits.length; i += 8) {
        let byte = 0;
        for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b];
        dataCW.push(byte);
      }
      let pad = 0;
      while (dataCW.length < totalDataCW) {
        dataCW.push(pad === 0 ? 0xec : 0x11);
        pad ^= 1;
      }

      const dBlocks = [];
      const eBlocks = [];
      let off = 0;
      for (let i = 0; i < g1B; i++) {
        const blk = dataCW.slice(off, off + g1D);
        off += g1D;
        dBlocks.push(blk);
        eBlocks.push(rsRemainder(blk, ecPerBlock));
      }
      for (let i = 0; i < g2B; i++) {
        const blk = dataCW.slice(off, off + g2D);
        off += g2D;
        dBlocks.push(blk);
        eBlocks.push(rsRemainder(blk, ecPerBlock));
      }

      const codewords = [];
      for (let i = 0; i < Math.max(g1D, g2D); i++) {
        for (let b = 0; b < dBlocks.length; b++) if (i < dBlocks[b].length) codewords.push(dBlocks[b][i]);
      }
      for (let i = 0; i < ecPerBlock; i++) {
        for (let b = 0; b < eBlocks.length; b++) codewords.push(eBlocks[b][i]);
      }

      const size = version * 4 + 17;
      const modules = Array.from({ length: size }, () => new Uint8Array(size));
      const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
      const setFunc = (r, c, v) => {
        if (r < 0 || c < 0 || r >= size || c >= size) return;
        modules[r][c] = v ? 1 : 0;
        isFunc[r][c] = 1;
      };

      const drawFinder = (t, l) => {
        for (let dr = -1; dr <= 7; dr++) {
          for (let dc = -1; dc <= 7; dc++) {
            const inO = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
            const isB = dr === 0 || dr === 6 || dc === 0 || dc === 6;
            const isC = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
            setFunc(t + dr, l + dc, inO && (isB || isC));
          }
        }
      };
      drawFinder(0, 0);
      drawFinder(0, size - 7);
      drawFinder(size - 7, 0);

      for (let i = 8; i < size - 8; i++) {
        setFunc(6, i, i % 2 === 0);
        setFunc(i, 6, i % 2 === 0);
      }

      for (const r of alignCoords) {
        for (const c of alignCoords) {
          if (isFunc[r][c]) continue;
          for (let dr = -2; dr <= 2; dr++) {
            for (let dc = -2; dc <= 2; dc++) {
              setFunc(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
            }
          }
        }
      }

      for (let i = 0; i < 9; i++) {
        if (i !== 6) {
          setFunc(8, i, 0);
          setFunc(i, 8, 0);
        }
      }
      for (let i = 0; i < 8; i++) {
        setFunc(8, size - 1 - i, 0);
        setFunc(size - 1 - i, 8, 0);
      }
      setFunc(size - 8, 8, 1);

      if (version >= 7) {
        let vRem = version << 12;
        for (let i = 17; i >= 12; i--) if ((vRem >>> i) & 1) vRem ^= 0x1f25 << (i - 12);
        const vBits = (version << 12) | vRem;
        for (let i = 0; i < 18; i++) {
          const bit = (vBits >>> i) & 1;
          const a = size - 11 + (i % 3);
          const b = Math.floor(i / 3);
          setFunc(a, b, bit);
          setFunc(b, a, bit);
        }
      }

      let bitIdx = 0;
      const totalBits = codewords.length * 8;
      let up = true;
      for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (let v = 0; v < size; v++) {
          const r = up ? size - 1 - v : v;
          for (let j = 0; j < 2; j++) {
            const c = right - j;
            if (isFunc[r][c]) continue;
            modules[r][c] =
              bitIdx < totalBits ? (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1 : 0;
            bitIdx++;
          }
        }
        up = !up;
      }

      // Mask 0 적용 + Format Info 기록 (ECC Level L = 01)
      const mask = 0;
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!isFunc[r][c] && (r + c) % 2 === 0) modules[r][c] ^= 1;
        }
      }
      const fData = (0b01 << 3) | mask;
      let fRem = fData << 10;
      for (let i = 14; i >= 10; i--) if ((fRem >>> i) & 1) fRem ^= 0x537 << (i - 10);
      const fBits = ((fData << 10) | fRem) ^ 0x5412;

      for (let i = 0; i <= 5; i++) modules[8][i] = (fBits >>> (14 - i)) & 1;
      modules[8][7] = (fBits >>> 8) & 1;
      modules[8][8] = (fBits >>> 7) & 1;
      modules[7][8] = (fBits >>> 6) & 1;
      for (let i = 9; i < 15; i++) modules[14 - i][8] = (fBits >>> (14 - i)) & 1;
      for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = (fBits >>> i) & 1;
      for (let i = 0; i < 7; i++) modules[size - 1 - i][8] = (fBits >>> (14 - i)) & 1;

      return { size, grid: modules };
    }

    function drawToCanvas(canvas, text) {
      const { size, grid } = createMatrix(text);
      const quiet = 4;
      const total = size + quiet * 2;
      const scale = Math.max(4, Math.floor(260 / total));

      canvas.width = total * scale;
      canvas.height = total * scale;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.fillStyle = '#2E2927';
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (grid[r][c]) {
            ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
          }
        }
      }
    }

    return { drawToCanvas };
  })();

  /* =========================================================================
     15. EVENT BINDINGS & iOS SAFARI LIFECYCLE SAFETY
     ========================================================================= */
  function openOperatorModal() {
    dom.inputGasUrl.value = getGasWebappUrl();
    dom.modalOperator.classList.remove('is-hidden');
  }

  function closeOperatorModal() {
    dom.modalOperator.classList.add('is-hidden');
  }

  function bindEvents() {
    // 헤더 '누림네컷' 로고 5회 연속 탭 -> 운영자 GAS_WEBAPP_URL 설정 모달
    let tapCount = 0;
    let tapTimer = null;
    dom.btnBrandSecret.addEventListener('click', () => {
      tapCount += 1;
      clearTimeout(tapTimer);
      if (tapCount >= 5) {
        tapCount = 0;
        openOperatorModal();
      } else {
        tapTimer = setTimeout(() => {
          tapCount = 0;
        }, 1200);
      }
    });

    dom.btnHeaderReset.addEventListener('click', () => resetSession());

    // Step 1 -> Step 2 (최초 터치 시 Web Audio 잠금 해제)
    dom.btnStartShoot.addEventListener('click', () => {
      SoundEngine.unlock();
      goToStep('capture');
    });

    // Step 2: 상단 모드 전환 (손바닥 자동 촬영 <-> 화면 터치 타이머)
    dom.btnModePalm.addEventListener('click', () => {
      setCaptureMode('palm');
      showToast('✋ 손바닥 자동 촬영 모드가 켜졌어요.');
    });
    dom.btnModeTouch.addEventListener('click', () => {
      setCaptureMode('touch');
      showToast('👆 화면 터치 타이머 모드로 전환되었어요.');
    });

    // Step 2: 카메라 오류 폴백
    dom.btnRetryCamera.addEventListener('click', () => {
      CameraManager.start().then((ok) => {
        if (ok && state.captureMode === 'palm') PalmGestureEngine.startLoop();
      });
    });
    dom.btnDemoCamera.addEventListener('click', () => CameraManager.enableDemoMode());

    // Step 2: 타이머 (3초 / 5초)
    dom.timerButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (state.isCapturing) return;
        state.timerSec = Number(btn.dataset.timer);
        dom.timerButtons.forEach((b) => {
          const active = b === btn;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-checked', String(active));
        });
        updateCaptureModeUI();
      });
    });

    // Step 2: 효과음 토글
    dom.btnSoundToggle.addEventListener('click', () => {
      state.soundEnabled = !state.soundEnabled;
      dom.btnSoundToggle.classList.toggle('is-on', state.soundEnabled);
      dom.btnSoundToggle.setAttribute('aria-pressed', String(state.soundEnabled));
      dom.soundToggleLabel.textContent = state.soundEnabled ? '효과음 켜짐' : '효과음 꺼짐';
      if (state.soundEnabled) {
        SoundEngine.unlock();
        SoundEngine.playBeep(false);
      }
    });

    // Step 2: 촬영 시작 / 취소
    dom.btnShootTrigger.addEventListener('click', () => {
      if (state.isCapturing) {
        cancelActiveCapture();
        showToast('촬영이 취소되었어요.');
      } else {
        startAutoSequence();
      }
    });

    // Step 2: 하단 썸네일 터치 시 개별 재촬영
    dom.thumbSlots.forEach((slotBtn) => {
      slotBtn.addEventListener('click', () => {
        const idx = Number(slotBtn.dataset.index);
        if (!state.shots[idx] || state.isCapturing) return;
        retakeSingleCut(idx);
      });
    });

    dom.btnRetakeAll.addEventListener('click', () => {
      clearAllShots();
      showToast('4컷을 모두 비웠어요. 다시 촬영해 보세요!');
    });

    dom.btnToEdit.addEventListener('click', () => {
      if (getCapturedCount() < 4) {
        showToast('4컷을 모두 촬영한 뒤 다음으로 이동할 수 있어요.');
        return;
      }
      goToStep('edit');
    });

    dom.btnBackToStart.addEventListener('click', () => goToStep('start'));

    // Step 3: 필터 & 날짜 스탬프
    dom.filterButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filter = btn.dataset.filter;
        dom.filterButtons.forEach((b) => b.classList.toggle('is-active', b === btn));
        renderCompositePreview();
      });
    });

    dom.btnDateToggle.addEventListener('click', () => {
      state.showDateStamp = !state.showDateStamp;
      dom.btnDateToggle.classList.toggle('is-on', state.showDateStamp);
      dom.btnDateToggle.setAttribute('aria-pressed', String(state.showDateStamp));
      dom.dateToggleLabel.textContent = state.showDateStamp ? '표시' : '숨김';
      renderCompositePreview();
    });

    dom.btnFinishEdit.addEventListener('click', () => goToStep('result'));
    dom.btnBackToCapture.addEventListener('click', () => goToStep('capture'));

    // Step 4: 재전송 & 완료(처음으로)
    dom.btnRetryUpload.addEventListener('click', () => prepareResultAndUploadQr());
    dom.btnResetAll.addEventListener('click', () => resetSession('이용해 주셔서 감사합니다!'));

    // 운영자 모달
    dom.btnCloseOperator.addEventListener('click', closeOperatorModal);
    dom.modalOperator.addEventListener('click', (e) => {
      if (e.target === dom.modalOperator) closeOperatorModal();
    });
    dom.btnSaveOperator.addEventListener('click', () => {
      saveGasWebappUrlOverride(dom.inputGasUrl.value);
      closeOperatorModal();
      showToast('GAS_WEBAPP_URL이 저장되었어요.');
      if (state.step === 'result') {
        prepareResultAndUploadQr();
      }
    });

    // iOS Safari 탭 전환 / 백그라운드 시 카메라 및 AI 루프 누수 방지
    window.addEventListener('pagehide', () => {
      stopAutoReturnTimer();
      PalmGestureEngine.dispose();
      CameraManager.stop();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (state.isCapturing) cancelActiveCapture();
        PalmGestureEngine.stopLoop();
        CameraManager.stop();
      } else if (state.step === 'capture' && !state.demoMode) {
        CameraManager.start().then((ok) => {
          if (ok && state.captureMode === 'palm') PalmGestureEngine.startLoop();
        });
      }
    });

    // iOS Safari 핀치 줌 방지
    document.addEventListener('gesturestart', (e) => e.preventDefault());
  }

  /* =========================================================================
     16. BOOTSTRAP
     ========================================================================= */
  function init() {
    FRAMES.filter((f) => f.type === 'png' && f.src).forEach((f) => loadFrameImage(f.src));
    renderFrameCards();
    selectFrame(state.selectedFrameId);
    bindEvents();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
