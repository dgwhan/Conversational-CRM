/**
 * Trình phát âm thanh chuông báo tin nhắn thời gian thực (Ting ting synthesizer)
 * Sử dụng Web Audio API để tổng hợp sóng âm thanh trong trẻo, không phụ thuộc file mp3 ngoài.
 */

let audioCtx: AudioContext | null = null;
let soundEnabled = true;
let unlockListenersAttached = false;

// Khôi phục cài đặt âm thanh từ LocalStorage nếu có
try {
  const saved = localStorage.getItem('polarisx_crm_sound_enabled') || localStorage.getItem('cusc_crm_sound_enabled');
  if (saved !== null) {
    soundEnabled = saved === 'true';
  }
} catch {
  // Bỏ qua nếu môi trường không có localStorage
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;

  if (!audioCtx) {
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

    if (AudioContextClass) {
      audioCtx = new AudioContextClass();
    }
  }

  return audioCtx;
}

/**
 * Mở khóa AudioContext ngay khi người dùng có tương tác đầu tiên (click / gõ phím)
 * để các thông báo đến hạn nhận qua WebSocket/SSE sau đó phát âm thanh ổn định không bị trình duyệt chặn.
 */
export function unlockAudioContext(): void {
  const ctx = getAudioContext();
  if (ctx && ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
}

function attachAudioUnlockListeners(): void {
  if (typeof window === 'undefined' || unlockListenersAttached) return;
  unlockListenersAttached = true;

  const handleUnlock = () => {
    unlockAudioContext();
    if (audioCtx && audioCtx.state === 'running') {
      window.removeEventListener('pointerdown', handleUnlock);
      window.removeEventListener('keydown', handleUnlock);
      window.removeEventListener('touchstart', handleUnlock);
    }
  };

  window.addEventListener('pointerdown', handleUnlock, { passive: true });
  window.addEventListener('keydown', handleUnlock, { passive: true });
  window.addEventListener('touchstart', handleUnlock, { passive: true });
}

attachAudioUnlockListeners();

function withAudioContext(play: (ctx: AudioContext) => void): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    if (ctx.state === 'suspended') {
      ctx
        .resume()
        .then(() => {
          if (ctx.state === 'running') {
            play(ctx);
          }
        })
        .catch(() => {});
      return;
    }

    play(ctx);
  } catch (err) {
    console.debug('[Audio] Could not play notification sound:', err);
  }
}

/**
 * Phát chuông báo 2 nốt "Ting ting" thánh thót đặc trưng khi có tin nhắn từ FB/Zalo
 */
export function playTingTingSound(): void {
  if (!soundEnabled) return;

  withAudioContext((ctx) => {
    const now = ctx.currentTime;

    // NỐT 1: "Ting" thứ nhất (Tần số ~1318.5 Hz - E6, thanh thoát)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(1318.5, now);
    osc1.frequency.exponentialRampToValueAtTime(1325, now + 0.15);

    gain1.gain.setValueAtTime(0.001, now);
    gain1.gain.linearRampToValueAtTime(0.28, now + 0.015);
    gain1.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);

    osc1.connect(gain1);
    gain1.connect(ctx.destination);

    osc1.start(now);
    osc1.stop(now + 0.36);

    // NỐT 2: "Ting" thứ hai (Tần số ~1975.5 Hz - B6, ngân vang cao hơn sau 110ms)
    const delay = 0.11;
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();

    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(1975.5, now + delay);
    osc2.frequency.exponentialRampToValueAtTime(1980, now + delay + 0.25);

    gain2.gain.setValueAtTime(0.001, now + delay);
    gain2.gain.linearRampToValueAtTime(0.35, now + delay + 0.015);
    gain2.gain.exponentialRampToValueAtTime(0.0001, now + delay + 0.55);

    osc2.connect(gain2);
    gain2.connect(ctx.destination);

    osc2.start(now + delay);
    osc2.stop(now + delay + 0.56);
  });
}

/**
 * Phát chuông nhắc lịch biểu khi đến hạn (hợp âm 3 nốt E5 - G#5 - B5 êm dịu, dễ nhận biết).
 * Nếu là lịch khẩn cấp (`urgent: true`), phát kèm âm cảnh báo khẩn cấp.
 */
export function playScheduleReminderSound(options?: { urgent?: boolean; force?: boolean }): void {
  if (!options?.force && !soundEnabled) return;

  if (options?.urgent) {
    playUrgentAlertSound(options.force);
    return;
  }

  withAudioContext((ctx) => {
    const now = ctx.currentTime;

    // Nốt 1 (E5 - 659.25 Hz)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(659.25, now);
    gain1.gain.setValueAtTime(0.001, now);
    gain1.gain.linearRampToValueAtTime(0.18, now + 0.015);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.52);

    // Nốt 2 (G#5 - 830.61 Hz)
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(830.61, now + 0.12);
    gain2.gain.setValueAtTime(0.001, now + 0.12);
    gain2.gain.linearRampToValueAtTime(0.22, now + 0.135);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.7);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.12);
    osc2.stop(now + 0.72);

    // Nốt 3 (B5 - 987.77 Hz) kết thúc ngân vang
    const osc3 = ctx.createOscillator();
    const gain3 = ctx.createGain();
    osc3.type = 'sine';
    osc3.frequency.setValueAtTime(987.77, now + 0.25);
    gain3.gain.setValueAtTime(0.001, now + 0.25);
    gain3.gain.linearRampToValueAtTime(0.25, now + 0.265);
    gain3.gain.exponentialRampToValueAtTime(0.0001, now + 1.2);
    osc3.connect(gain3);
    gain3.connect(ctx.destination);
    osc3.start(now + 0.25);
    osc3.stop(now + 1.22);
  });
}

/**
 * Phát chuông cảnh báo khẩn cấp (URGENT / CRITICAL alert)
 * 3 nhịp âm cảnh báo sắc nét, dồn dập
 */
export function playUrgentAlertSound(force = false): void {
  if (!force && !soundEnabled) return;

  withAudioContext((ctx) => {
    const now = ctx.currentTime;
    const beeps = [0, 0.15, 0.3];

    beeps.forEach((startOffset) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(880, now + startOffset); // A5
      osc.frequency.setValueAtTime(1046.5, now + startOffset + 0.05); // C6

      gain.gain.setValueAtTime(0.001, now + startOffset);
      gain.gain.linearRampToValueAtTime(0.4, now + startOffset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + 0.12);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + startOffset);
      osc.stop(now + startOffset + 0.13);
    });
  });
}

/**
 * Kiểm tra trạng thái bật/tắt âm thanh
 */
export function isSoundEnabled(): boolean {
  return soundEnabled;
}

/**
 * Thay đổi trạng thái bật/tắt âm thanh chuông báo
 */
export function setSoundEnabled(enabled: boolean): void {
  soundEnabled = enabled;
  try {
    localStorage.setItem('polarisx_crm_sound_enabled', String(enabled));
  } catch {
    // ignore
  }
}
