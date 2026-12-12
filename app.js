/**
 * 누림네컷 (NURIM 4CUT) — iPad Safari Fullscreen Photo Booth Kiosk (3-Step Flow)
 * ---------------------------------------------------------------------------
 * - 1단계: 프레임 선택 (red.png / green.png / black.png)
 * - 2단계: 100vw × 100dvh 풀스크린 전용 촬영 (손바닥 0.6초 모션 + 하단 원형 버튼 동시 지원)
 * - 3단계: 편집(프레임·필터 즉시 전환) & 실제 Google Drive QR 다운로드 + 90초 자동 홈 복귀
 * - 1200×1800px 고정 좌표 4컷 합성 (좌우 반전 사진 object-fit: cover + 정방향 PNG 프레임 최상단 오버레이)
 */

(() => {
  'use strict';

  /* =========================================================================
     1. GOOGLE APPS SCRIPT ENDPOINT & CONSTANTS
     -------------------------------------------------------------------------
     Code.gs를 웹앱으로 배포한 뒤 발급된 URL을 아래에 붙여넣으세요.
     비워 두면 3단계 QR 영역에 설정 필요 안내가 표시됩니다(가짜 QR 미생성).
     (현장에서는 상단 '누림네컷' 로고를 5번 연속 터치해 입력할 수도 있습니다)
     ========================================================================= */
  const GAS_WEBAPP_URL = 'https://script.google.com/macros/s/AKfycbyNnYVKl0EnlGObxPCiNNM2n8bH3z8kxMbFTWZiIjqNnp2zqB-EkxT4RRWQmfMoFW96/exec';
  const GAS_STORAGE_KEY = 'nurim_4cut_gas_url_v1';

  const AUTO_RETURN_SECONDS = 90; // QR 생성 후 자동 홈 복귀 시간 (초)
  const COUNTDOWN_SECONDS = 3;    // 컷당 카운트다운 (초)
  const PALM_HOLD_MS = 600;       // Open_Palm 제스처 유지 기준 (0.6초)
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
     2. FRAME CONFIGURATION & EXACT 4-CUT SLOTS (1200 × 1800 px)
     ========================================================================= */
  const CANVAS_WIDTH = 1200;
  const CANVAS_HEIGHT = 1800;

  // 고정 2×2 사진 슬롯 좌표 (1px 오차 없이 정확히 적용, 각 510×680 = 3:4)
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
     3. APPLICATION STATE
     ========================================================================= */
  const state = {
    step: 'start', // 'start' | 'capture' | 'result'
    selectedFrameId: FRAMES[0].id,
    filter: 'original', // 'original' | 'bright' | 'bw'

    // 카메라 상태
    stream: null,
    demoMode: false,

    // 촬영 상태
    isCapturing: false,
    captureRunId: 0,
    activeTimerHandle: null,
    shots: [null, null, null, null],

    // QR 업로드 & 90초 자동 복귀 상태
    uploadRunId: 0,
    qrState: 'idle', // 'idle' | 'loading' | 'ready' | 'unconfigured' | 'error'
    autoReturnInterval: null,
    autoReturnRemaining: AUTO_RETURN_SECONDS,
  };

  const frameImageCache = new Map();

  /* =========================================================================
     4. DOM REFERENCES
     ========================================================================= */
  const $ = (id) => document.getElementById(id);

  const dom = {
    kioskApp: $('kiosk-app'),
    screens: {
      start: $('screen-start'),
      capture: $('screen-capture'),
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

    // Step 2 (Fullscreen Capture)
    cameraVideo: $('camera-video'),
    btnBackToStart: $('btn-back-to-start'),
    captureCutPill: $('capture-cut-pill'),
    palmStatusPill: $('palm-status-pill'),
    palmStatusText: $('palm-status-text'),
    palmProgressTrack: $('palm-progress-track'),
    palmProgressFill: $('palm-progress-fill'),
    countdownOverlay: $('countdown-overlay'),
    countdownNumber: $('countdown-number'),
    countdownHint: $('countdown-hint'),
    shotDots: Array.from(document.querySelectorAll('.shot-dot')),
    btnShootTrigger: $('btn-shoot-trigger'),
    shutterHint: $('shutter-hint'),
    cameraFallback: $('camera-fallback'),
    cameraErrorTitle: $('camera-error-title'),
    cameraErrorDesc: $('camera-error-desc'),
    btnRetryCamera: $('btn-retry-camera'),
    btnDemoCamera: $('btn-demo-camera'),
    btnFallbackBack: $('btn-fallback-back'),

    // Step 3 (Unified Edit & QR)
    compositeCanvas: $('composite-canvas'),
    quickFrameRow: $('quick-frame-row'),
    filterButtons: Array.from(document.querySelectorAll('.filter-btn[data-filter]')),
    qrStatusBadge: $('qr-status-badge'),
    qrRenderTarget: $('qr-render-target'),
    qrFallbackCanvas: $('qr-fallback-canvas'),
    qrLoadingOverlay: $('qr-loading-overlay'),
    qrLoadingLabel: $('qr-loading-label'),
    qrConfigOverlay: $('qr-config-overlay'),
    btnOpenOperatorInline: $('btn-open-operator-inline'),
    qrErrorOverlay: $('qr-error-overlay'),
    qrErrorMsg: $('qr-error-msg'),
    btnRetryUpload: $('btn-retry-upload'),
    qrGuideText: $('qr-guide-text'),
    autoReturnText: $('auto-return-text'),
    autoReturnBar: $('auto-return-bar'),
    btnRetakeAll: $('btn-retake-all'),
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
     5. WEB AUDIO API SOUND ENGINE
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

    function updateStatusUI() {
      const pill = dom.palmStatusPill;
      const text = dom.palmStatusText;

      if (state.demoMode) {
        pill.className = 'fs-palm-pill is-off';
        text.textContent = '샘플 모드 · 하단 버튼 터치';
        dom.palmProgressTrack.classList.add('is-hidden');
        return;
      }

      if (state.isCapturing) {
        pill.className = 'fs-palm-pill is-ready';
        text.textContent = '📸 자동 촬영 진행 중';
        dom.palmProgressTrack.classList.add('is-hidden');
        return;
      }

      if (status === 'loading') {
        pill.className = 'fs-palm-pill';
        text.textContent = '✋ 손바닥 AI 로딩 중...';
      } else if (status === 'ready') {
        pill.className = 'fs-palm-pill is-ready';
        text.textContent = '✋ 손바닥 인식 대기 중';
      } else if (status === 'error') {
        pill.className = 'fs-palm-pill is-off';
        text.textContent = '터치 버튼으로 촬영하세요';
      } else {
        pill.className = 'fs-palm-pill';
        text.textContent = '✋ 손바닥 인식 준비 중...';
      }
    }

    function resetHoldUI() {
      palmStartMs = null;
      lastSeenPalmMs = 0;
      dom.palmProgressFill.style.width = '0%';
      dom.palmProgressTrack.classList.add('is-hidden');
      updateStatusUI();
    }

    async function ensureLoaded() {
      if (recognizer) {
        status = 'ready';
        updateStatusUI();
        return true;
      }
      if (initPromise) return initPromise;

      status = 'loading';
      updateStatusUI();

      initPromise = (async () => {
        try {
          const vision = await import(MEDIAPIPE_BUNDLE_URL);
          const { FilesetResolver, GestureRecognizer } = vision;
          const fileset = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);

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
          updateStatusUI();
          return true;
        } catch (err) {
          console.warn('[MediaPipe] GestureRecognizer 로드 실패:', err);
          status = 'error';
          initPromise = null;
          updateStatusUI();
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
    }

    async function startLoop() {
      stopLoop();
      updateStatusUI();

      if (state.step !== 'capture' || state.isCapturing || state.demoMode) {
        return;
      }

      const loaded = await ensureLoaded();
      if (!loaded) return;

      if (state.step !== 'capture' || state.isCapturing || state.demoMode) {
        return;
      }

      const tick = () => {
        if (state.step !== 'capture' || state.isCapturing || state.demoMode) {
          stopLoop();
          return;
        }

        const now = performance.now();
        const video = dom.cameraVideo;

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
              dom.palmStatusPill.className = 'fs-palm-pill is-detecting';
              dom.palmStatusText.textContent = `✋ 손바닥 인식 중 (${(
                Math.min(heldMs, PALM_HOLD_MS) / 1000
              ).toFixed(1)}s)`;
              dom.palmProgressTrack.classList.remove('is-hidden');
              dom.palmProgressFill.style.width = `${pct}%`;

              if (heldMs >= PALM_HOLD_MS) {
                stopLoop();
                SoundEngine.playPalmRecognized();
                showToast('✋ 손바닥 인식! 4컷 자동 촬영을 시작합니다.');
                startAutoSequence();
                return;
              }
            } else if (palmStartMs !== null && now - lastSeenPalmMs > 160) {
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

    return { startLoop, stopLoop, updateStatusUI, dispose };
  })();

  /* =========================================================================
     7. UTILITIES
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

  function getSelectedFrame() {
    return FRAMES.find((f) => f.id === state.selectedFrameId) || FRAMES[0];
  }

  function releaseCanvasMemory(canvas) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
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
     8. 3-STEP NAVIGATION ('start' -> 'capture' -> 'result')
     ========================================================================= */
  const STEP_ORDER = ['start', 'capture', 'result'];

  function goToStep(nextStep) {
    cancelActiveCapture();
    cancelPendingAutoQr();
    PalmGestureEngine.stopLoop();
    stopAutoReturnTimer();
    state.step = nextStep;

    dom.kioskApp.classList.toggle('is-capture-fullscreen', nextStep === 'capture');

    Object.entries(dom.screens).forEach(([key, el]) => {
      el.classList.toggle('is-active', key === nextStep);
    });

    const currentIdx = STEP_ORDER.indexOf(nextStep);
    dom.stepPills.forEach((pill) => {
      const idx = STEP_ORDER.indexOf(pill.dataset.step);
      pill.classList.toggle('is-active', idx === currentIdx);
      pill.classList.toggle('is-done', idx < currentIdx);
    });

    dom.btnHeaderReset.classList.toggle('is-hidden', nextStep !== 'result');

    if (nextStep === 'start') {
      CameraManager.stop();
    } else if (nextStep === 'capture') {
      updateCaptureHUD(0);
      if (!state.demoMode && !state.stream) {
        CameraManager.start().then((ok) => {
          if (ok && state.step === 'capture') {
            PalmGestureEngine.startLoop();
          }
        });
      } else {
        PalmGestureEngine.startLoop();
      }
    } else if (nextStep === 'result') {
      CameraManager.stop();
      renderQuickFrameChips();
      updateFilterButtonsUI();
      renderCompositePreview();
      scheduleAutoQrUpload(0);
    }
  }

  /* =========================================================================
     9. STEP 1: FRAME SELECTION & PREVIEW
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

    // 1) 4컷 사진 칸 플레이스홀더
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

    // 2) 선택된 투명 PNG 프레임 정방향 오버레이
    if (overlayImg) {
      ctx.drawImage(overlayImg, 0, 0, frame.width, frame.height);
    } else {
      drawMissingPngFallback(ctx, frame);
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
     10. STEP 2: FULLSCREEN CAMERA & 4-CUT AUTO SHOOTING
     ========================================================================= */
  const CameraManager = (() => {
    async function start() {
      stop();
      state.demoMode = false;
      dom.cameraFallback.classList.add('is-hidden');

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showError(
          '카메라를 사용할 수 없는 환경이에요',
          '아이패드 Safari에서는 HTTPS(GitHub Pages 등) 주소로 접속해야 전면 카메라가 동작합니다.'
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
            : '전면 카메라가 없거나 다른 앱이 사용 중입니다. 아래 샘플 모드로 테스트할 수 있어요.'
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
      PalmGestureEngine.updateStatusUI();
      showToast('샘플 모드가 켜졌어요! 하단 원형 버튼을 눌러 촬영해 보세요.');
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

  function getCapturedCount() {
    return state.shots.filter(Boolean).length;
  }

  function updateCaptureHUD(activeIndex = -1) {
    const count = getCapturedCount();
    const displayCut = activeIndex >= 0 ? activeIndex + 1 : Math.min(count + 1, 4);
    dom.captureCutPill.textContent = `${displayCut} / 4`;

    dom.shotDots.forEach((dot, idx) => {
      dot.classList.toggle('is-done', Boolean(state.shots[idx]));
      dot.classList.toggle('is-current', idx === activeIndex);
    });

    dom.btnShootTrigger.classList.toggle('is-capturing', state.isCapturing);
    dom.btnShootTrigger.setAttribute(
      'aria-label',
      state.isCapturing ? '촬영 취소' : '4컷 자동 촬영 시작'
    );
    dom.btnBackToStart.disabled = state.isCapturing;
    dom.shutterHint.textContent = state.isCapturing
      ? '촬영 중이에요! 빨간 버튼을 누르면 취소됩니다'
      : '버튼을 터치하거나 ✋ 손바닥을 0.6초 펴면 4컷 자동 촬영이 시작돼요';

    PalmGestureEngine.updateStatusUI();
  }

  function clearAllShots() {
    for (let i = 0; i < 4; i++) {
      if (state.shots[i]) {
        releaseCanvasMemory(state.shots[i]);
        state.shots[i] = null;
      }
    }
  }

  function cancelActiveCapture() {
    state.captureRunId += 1;
    state.isCapturing = false;
    if (state.activeTimerHandle) {
      clearTimeout(state.activeTimerHandle);
      state.activeTimerHandle = null;
    }
    dom.countdownOverlay.classList.add('is-hidden');
    updateCaptureHUD(-1);
    if (state.step === 'capture' && !state.demoMode) {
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

  async function startAutoSequence() {
    if (state.isCapturing) return;
    if (!state.demoMode && !state.stream) {
      const ok = await CameraManager.start();
      if (!ok) return;
    }

    SoundEngine.unlock();
    PalmGestureEngine.stopLoop();
    clearAllShots();

    const runId = ++state.captureRunId;
    state.isCapturing = true;
    updateCaptureHUD(0);

    for (let idx = 0; idx < 4; idx++) {
      if (state.captureRunId !== runId) return;

      updateCaptureHUD(idx);
      dom.countdownHint.textContent = `${idx + 1}번째 컷! 카메라를 보고 웃어주세요`;
      dom.countdownOverlay.classList.remove('is-hidden');

      for (let sec = COUNTDOWN_SECONDS; sec >= 1; sec--) {
        if (state.captureRunId !== runId) return;
        dom.countdownNumber.textContent = String(sec);
        SoundEngine.playBeep(sec === 1);
        const ok = await waitWithCancel(1000, runId);
        if (!ok) return;
      }

      dom.countdownOverlay.classList.add('is-hidden');
      triggerShutterFlash();
      SoundEngine.playShutter();

      state.shots[idx] = CameraManager.captureMirroredShot(idx);
      updateCaptureHUD(idx);

      if (idx < 3) {
        const cont = await waitWithCancel(750, runId);
        if (!cont) return;
      }
    }

    if (state.captureRunId !== runId) return;
    state.isCapturing = false;
    updateCaptureHUD(3);

    // 4컷 완료 직후 3단계(편집 & QR 통합 화면)로 자동 이동
    const proceed = await waitWithCancel(450, runId);
    if (!proceed) return;
    goToStep('result');
  }

  /* =========================================================================
     11. STEP 3: 1200×1800 COMPOSITOR & PIXEL-LEVEL FILTERS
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

  function drawMissingPngFallback(ctx, frame) {
    ctx.strokeStyle = frame.accentColor || '#BEB0F5';
    ctx.lineWidth = 8;
    ctx.strokeRect(24, 24, frame.width - 48, frame.height - 48);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 36px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PNG FRAME NOT FOUND', frame.width / 2, 1630);
    ctx.font = '600 22px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(frame.src || '', frame.width / 2, 1685);
  }

  /**
   * 1200×1800px 최종 4컷 합성 파이프라인
   * - 1단계: 좌우 반전 촬영된 4컷 사진을 정확한 좌표에 object-fit: cover 크롭 + 필터 적용
   * - 2단계: 선택된 투명 PNG 프레임을 맨 위에 정방향으로 덮어씌우기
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

    ctx.fillStyle = frame.bgColor || '#FFFFFF';
    ctx.fillRect(0, 0, canvasW, canvasH);

    // 1) 4컷 사진(좌우 반전 유지)을 정확한 좌표에 먼저 그리기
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

    // 2) 투명 PNG 프레임을 맨 위에 정방향으로 덮어씌우기
    if (overlayImg) {
      ctx.drawImage(overlayImg, 0, 0, canvasW, canvasH);
    } else {
      drawMissingPngFallback(ctx, frame);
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
        if (state.selectedFrameId === frame.id) return;
        selectFrame(frame.id);
        renderQuickFrameChips();
        renderCompositePreview();
        onEditOptionsChanged();
      });

      dom.quickFrameRow.appendChild(chip);
    });
  }

  function updateFilterButtonsUI() {
    dom.filterButtons.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.filter === state.filter);
    });
  }

  /* =========================================================================
     12. STEP 3: AUTOMATIC GOOGLE DRIVE QR UPLOAD & 90s AUTO HOME RETURN
     ========================================================================= */
  let autoQrDebounceHandle = null;

  function cancelPendingAutoQr() {
    if (autoQrDebounceHandle !== null) {
      clearTimeout(autoQrDebounceHandle);
      autoQrDebounceHandle = null;
    }
    state.uploadRunId += 1;
  }

  function clearQrDisplay() {
    dom.qrRenderTarget.innerHTML = '';
    dom.qrFallbackCanvas.classList.add('is-hidden');
    const ctx = dom.qrFallbackCanvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, dom.qrFallbackCanvas.width, dom.qrFallbackCanvas.height);
  }

  function hideAllQrOverlays() {
    dom.qrLoadingOverlay.classList.add('is-hidden');
    dom.qrConfigOverlay.classList.add('is-hidden');
    dom.qrErrorOverlay.classList.add('is-hidden');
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

  function showUnconfiguredQrState() {
    cancelPendingAutoQr();
    stopAutoReturnTimer();
    clearQrDisplay();
    hideAllQrOverlays();

    state.qrState = 'unconfigured';
    dom.qrConfigOverlay.classList.remove('is-hidden');
    dom.qrStatusBadge.className = 'qr-status-badge is-warn';
    dom.qrStatusBadge.textContent = '연동 설정 필요';
    dom.qrGuideText.textContent =
      '구글 드라이브 연동 URL(GAS_WEBAPP_URL) 설정이 필요합니다. 상단 로고를 5번 연속 터치하거나 위 버튼으로 URL을 입력해 주세요.';
    dom.autoReturnText.textContent = '연동 URL 설정 후 자동 QR 생성이 시작됩니다';
    dom.autoReturnBar.style.width = '100%';
  }

  function scheduleAutoQrUpload(delayMs = 0) {
    cancelPendingAutoQr();
    stopAutoReturnTimer();

    if (!getGasWebappUrl()) {
      showUnconfiguredQrState();
      return;
    }

    clearQrDisplay();
    hideAllQrOverlays();
    state.qrState = 'loading';
    dom.qrLoadingOverlay.classList.remove('is-hidden');
    dom.qrLoadingLabel.textContent =
      delayMs > 0 ? '변경된 디자인으로 QR 다시 생성 중...' : '자동으로 QR코드를 생성하고 있어요...';
    dom.qrStatusBadge.className = 'qr-status-badge';
    dom.qrStatusBadge.textContent = '자동 생성 중';
    dom.qrGuideText.textContent =
      '잠시만 기다려 주세요! 프레임·필터를 바꾸면 QR코드도 자동으로 갱신돼요.';
    dom.autoReturnText.textContent = 'QR 생성 후 90초 뒤 첫 화면으로 자동 이동';
    dom.autoReturnBar.style.width = '100%';

    if (delayMs <= 0) {
      generateRealQrCode();
    } else {
      autoQrDebounceHandle = setTimeout(() => {
        autoQrDebounceHandle = null;
        if (state.step === 'result') {
          generateRealQrCode();
        }
      }, delayMs);
    }
  }

  function onEditOptionsChanged() {
    if (state.step === 'result') {
      // 빠른 연속 탭 시 마지막 선택만 1회 업로드되도록 0.7초 디바운스 후 자동 QR 갱신
      scheduleAutoQrUpload(700);
    }
  }

  function renderQrCode(url) {
    clearQrDisplay();

    if (typeof window.QRCode === 'function') {
      try {
        new window.QRCode(dom.qrRenderTarget, {
          text: url,
          width: 220,
          height: 220,
          colorDark: '#2E2927',
          colorLight: '#FFFFFF',
          correctLevel: window.QRCode.CorrectLevel ? window.QRCode.CorrectLevel.M : 0,
        });
        return;
      } catch (err) {
        console.warn('[QRCode] qrcode.js 렌더링 실패, 내장 인코더로 폴백:', err);
      }
    }

    dom.qrFallbackCanvas.classList.remove('is-hidden');
    QRCodeFallback.drawToCanvas(dom.qrFallbackCanvas, url);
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

  function buildMobileSavePageUrl(fileId, fallbackDownloadUrl) {
    if (fileId && /^https?:$/i.test(window.location.protocol)) {
      try {
        const pageUrl = new URL('./download.html', window.location.href);
        pageUrl.searchParams.set('id', fileId);
        return pageUrl.href;
      } catch (_) {
        // 폴백 사용
      }
    }
    return fallbackDownloadUrl;
  }

  /**
   * Google Apps Script(Code.gs)로 완성된 1200×1800 이미지 POST 업로드
   * - 반환된 fileId로 스마트폰 전용 사진 저장 페이지(download.html?id=...) QR 링크 생성
   */
  async function uploadToGoogleAppsScript(dataUrl) {
    const endpoint = getGasWebappUrl();
    if (!endpoint) {
      throw new Error('구글 드라이브 연동 URL(GAS_WEBAPP_URL) 설정이 필요합니다.');
    }

    const base64Body = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
    const payload = {
      fileName: buildFileName(),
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

    const fileId = json.fileId ? String(json.fileId).trim() : '';
    const downloadUrl =
      json.downloadUrl ||
      json.qrUrl ||
      (fileId ? `https://drive.google.com/uc?export=download&id=${fileId}` : '');

    if (!downloadUrl) {
      throw new Error('응답에 Google Drive 다운로드 URL이 없습니다.');
    }

    return {
      fileId,
      qrUrl: buildMobileSavePageUrl(fileId, downloadUrl),
    };
  }

  async function generateRealQrCode() {
    if (!getGasWebappUrl()) {
      showUnconfiguredQrState();
      return;
    }

    const runId = ++state.uploadRunId;
    state.qrState = 'loading';
    stopAutoReturnTimer();
    clearQrDisplay();
    hideAllQrOverlays();

    dom.qrLoadingOverlay.classList.remove('is-hidden');
    dom.qrLoadingLabel.textContent = '1200×1800 이미지 합성 중...';
    dom.qrStatusBadge.className = 'qr-status-badge';
    dom.qrStatusBadge.textContent = '자동 생성 중';

    await composeFinalCanvas(dom.compositeCanvas);
    if (runId !== state.uploadRunId || state.step !== 'result') return;

    let dataUrl = '';
    try {
      dataUrl = dom.compositeCanvas.toDataURL('image/jpeg', 0.92);
    } catch (err) {
      console.error('[Export] 캔버스 Base64 변환 실패:', err);
      state.qrState = 'error';
      hideAllQrOverlays();
      dom.qrErrorOverlay.classList.remove('is-hidden');
      dom.qrErrorMsg.textContent =
        '로컬 file:// 환경에서는 내보낼 수 없습니다. GitHub Pages(HTTPS)에서 실행해 주세요.';
      dom.qrStatusBadge.className = 'qr-status-badge is-error';
      dom.qrStatusBadge.textContent = '변환 오류';
      return;
    }

    dom.qrLoadingLabel.textContent = '구글 드라이브 업로드 중...';

    try {
      const { qrUrl } = await uploadToGoogleAppsScript(dataUrl);
      if (runId !== state.uploadRunId || state.step !== 'result') return;

      renderQrCode(qrUrl);
      hideAllQrOverlays();
      state.qrState = 'ready';

      dom.qrStatusBadge.className = 'qr-status-badge is-live';
      dom.qrStatusBadge.textContent = '스캔 가능';
      dom.qrGuideText.textContent =
        '휴대폰 카메라로 QR을 스캔한 뒤 사진을 꾹 누르거나 저장 버튼을 눌러 앨범에 저장하세요!';

      // QR코드가 표시된 순간부터 90초 자동 홈 복귀 시작
      startAutoReturnTimer();
    } catch (err) {
      if (runId !== state.uploadRunId || state.step !== 'result') return;
      console.error('[GAS Upload Error]', err);
      state.qrState = 'error';
      hideAllQrOverlays();
      dom.qrErrorOverlay.classList.remove('is-hidden');
      dom.qrErrorMsg.textContent = `업로드 실패: ${err.message}`;
      dom.qrStatusBadge.className = 'qr-status-badge is-error';
      dom.qrStatusBadge.textContent = '업로드 실패';
    }
  }

  /* =========================================================================
     13. SESSION RESET (90초 자동 복귀 및 완료 버튼)
     ========================================================================= */
  function resetSession(toastMessage = '첫 화면으로 돌아왔어요.') {
    cancelPendingAutoQr();
    stopAutoReturnTimer();
    cancelActiveCapture();
    PalmGestureEngine.stopLoop();
    clearAllShots();
    clearQrDisplay();

    const compCtx = dom.compositeCanvas.getContext('2d');
    if (compCtx) compCtx.clearRect(0, 0, dom.compositeCanvas.width, dom.compositeCanvas.height);

    state.filter = 'original';
    updateFilterButtonsUI();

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
        for (let b = 0; b < dBlocks.length; b++) {
          if (i < dBlocks[b].length) codewords.push(dBlocks[b][i]);
        }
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
      const scale = Math.max(4, Math.floor(220 / total));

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

    // Step 1 -> Step 2 (풀스크린 촬영)
    dom.btnStartShoot.addEventListener('click', () => {
      SoundEngine.unlock();
      clearAllShots();
      goToStep('capture');
    });

    // Step 2: 뒤로가기 / 원형 촬영 버튼 / 카메라 폴백
    dom.btnBackToStart.addEventListener('click', () => {
      clearAllShots();
      goToStep('start');
    });
    dom.btnFallbackBack.addEventListener('click', () => {
      clearAllShots();
      goToStep('start');
    });

    dom.btnShootTrigger.addEventListener('click', () => {
      if (state.isCapturing) {
        cancelActiveCapture();
        clearAllShots();
        updateCaptureHUD(0);
        showToast('촬영이 취소되었어요.');
      } else {
        startAutoSequence();
      }
    });

    dom.btnRetryCamera.addEventListener('click', () => {
      CameraManager.start().then((ok) => {
        if (ok && state.step === 'capture') PalmGestureEngine.startLoop();
      });
    });
    dom.btnDemoCamera.addEventListener('click', () => CameraManager.enableDemoMode());

    // Step 3: 필터 즉시 전환
    dom.filterButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextFilter = btn.dataset.filter;
        if (state.filter === nextFilter) return;
        state.filter = nextFilter;
        updateFilterButtonsUI();
        renderCompositePreview();
        onEditOptionsChanged();
      });
    });

    // Step 3: 오류 시 재시도 / 설정 열기 / 다시 찍기 / 완료
    dom.btnRetryUpload.addEventListener('click', () => scheduleAutoQrUpload(0));
    dom.btnOpenOperatorInline.addEventListener('click', () => openOperatorModal());

    dom.btnRetakeAll.addEventListener('click', () => {
      clearAllShots();
      goToStep('capture');
    });

    dom.btnResetAll.addEventListener('click', () =>
      resetSession('이용해 주셔서 감사합니다!')
    );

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
        scheduleAutoQrUpload(0);
      }
    });

    // iOS Safari 백그라운드 전환 시 카메라·AI 리소스 안전 정리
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
          if (ok && state.step === 'capture') PalmGestureEngine.startLoop();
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
    FRAMES.forEach((f) => loadFrameImage(f.src));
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
