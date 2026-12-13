// Browser speech for Chat mode (never Agent). Uses the Web Speech API so
// replies can be read aloud without a server TTS key. Chrome historically
// cuts utterances after ~15s — we chunk and keep the synth alive.

export const AUTO_SPEAK_STORAGE_KEY = "matrix.chat.autoSpeak";

export function speechTextFromMarkdown(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*>\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/\|/g, " ")
    // Do not let Web Speech pronounce pictographs as their platform-specific
    // accessibility names (for example, “smiling face with …”).
    .replace(/(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})(?:\uFE0F|\p{Emoji_Modifier}|\u200D(?:\p{Extended_Pictographic}|\p{Emoji_Presentation}))*|\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3/gu, " ")
    .replace(/[\uFE0E\uFE0F\u200D\u{E0020}-\u{E007F}]/gu, "")
    .replace(/\n{2,}/g, ". ")
    .replace(/\n/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function preferredSpeechLang(text: string, uiLocale = "en"): string {
  if (/[\u0980-\u09FF]/.test(text)) return "bn-BD";
  if (/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(text)) return "ar";
  if (/[\u0900-\u097F]/.test(text)) return "hi-IN";
  if (/[\u0A00-\u0A7F]/.test(text)) return "pa-IN";
  if (/[\u0B80-\u0BFF]/.test(text)) return "ta-IN";
  if (/[\u0C00-\u0C7F]/.test(text)) return "te-IN";
  if (/[\u0C80-\u0CFF]/.test(text)) return "kn-IN";
  if (/[\u0D00-\u0D7F]/.test(text)) return "ml-IN";
  if (/[\u0E00-\u0E7F]/.test(text)) return "th-TH";
  if (/[\u0E80-\u0EFF]/.test(text)) return "lo-LA";
  if (/[\u1000-\u109F]/.test(text)) return "my-MM";
  if (/[\u3040-\u30FF]/.test(text)) return "ja-JP";
  if (/[\uAC00-\uD7AF]/.test(text)) return "ko-KR";
  if (/[\u4E00-\u9FFF]/.test(text)) return "zh-CN";
  if (/[\u0400-\u052F]/.test(text)) return "ru-RU";
  if (/[\u0590-\u05FF]/.test(text)) return "he-IL";
  const latin = text.toLocaleLowerCase();
  if (/[ãõ]/.test(latin) || /\b(?:você|vocês|obrigado|obrigada|não|isso|estou|também)\b/.test(latin)) return "pt-BR";
  if (/[áéíóúñ¿¡]/.test(latin) || /\b(?:el|ella|ellos|ellas|usted|ustedes|pero|porque|gracias|hola|está|también)\b/.test(latin)) return "es-ES";
  if (/[àâçéèêëîïôûùüÿœ]/.test(latin) || /\b(?:bonjour|merci|avec|pour|vous|nous|mais|dans|est|une|des|les|je|suis|pas)\b/.test(latin)) return "fr-FR";
  if (/[äöüß]/.test(latin) || /\b(?:und|der|die|das|nicht|ist|ich|sie|wir|mit|für|danke)\b/.test(latin)) return "de-DE";
  if (/\b(?:ciao|grazie|buongiorno|perché|sono|questo|questa|della|nella|anche|non)\b/.test(latin)) return "it-IT";
  if (/\b(?:yang|dan|untuk|dengan|tidak|saya|kami|anda|terima kasih|selamat)\b/.test(latin)) return "id-ID";
  if (/\b(?:the|and|is|are|with|from|this|that|you|your|please|what|how|we|can|will|have|for|of|to|not|because)\b/.test(latin)) return "en-US";
  if (uiLocale === "bn") return "bn-BD";
  return uiLocale === "en" ? "en-US" : uiLocale;
}

export function readAutoSpeakPreference(defaultValue = true): boolean {
  if (typeof window === "undefined") return defaultValue;
  try {
    const raw = window.localStorage.getItem(AUTO_SPEAK_STORAGE_KEY);
    if (raw === "0" || raw === "false") return false;
    if (raw === "1" || raw === "true") return true;
  } catch {
    /* private mode */
  }
  return defaultValue;
}

export function writeAutoSpeakPreference(on: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AUTO_SPEAK_STORAGE_KEY, on ? "1" : "0");
  } catch {
    /* private mode */
  }
}

export function isSpeechSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function";
}

let speakToken = 0;
let cancelActive: (() => void) | null = null;
let keepAliveTimer: ReturnType<typeof setInterval> | null = null;

function clearKeepAlive() {
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
}

export function stopSpeech(): void {
  const cancelled = cancelActive;
  cancelActive = null;
  cancelled?.();
  speakToken += 1;
  clearKeepAlive();
  if (typeof window !== "undefined" && window.speechSynthesis) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }
}

/** Call during a user gesture (Send / Listen) so later auto-read is allowed. */
export function primeSpeech(): void {
  if (!isSpeechSupported()) return;
  try {
    const silent = new SpeechSynthesisUtterance(" ");
    silent.volume = 0;
    silent.rate = 1;
    window.speechSynthesis.speak(silent);
    window.speechSynthesis.cancel();
  } catch {
    /* ignore */
  }
}

function pickVoice(lang: string, preferredVoiceName?: string): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  if (preferredVoiceName) {
    const chosen = voices.find((v) => v.name === preferredVoiceName);
    if (chosen && chosen.lang.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase())) return chosen;
  }
  const exact = voices.find((v) => v.lang === lang);
  if (exact) return exact;
  const prefix = lang.slice(0, 2).toLowerCase();
  return voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) ?? null;
}

export function listSpeechVoices(): Array<{ name: string; lang: string; localService: boolean }> {
  if (!isSpeechSupported()) return [];
  try {
    return window.speechSynthesis.getVoices().map((v) => ({
      name: v.name,
      lang: v.lang,
      localService: v.localService,
    }));
  } catch {
    return [];
  }
}

function chunkText(text: string, max = 220): string[] {
  const parts: string[] = [];
  let remaining = text.trim();
  while (remaining.length > max) {
    const slice = remaining.slice(0, max);
    const breakAt = Math.max(
      slice.lastIndexOf(". "),
      slice.lastIndexOf("? "),
      slice.lastIndexOf("! "),
      slice.lastIndexOf("; "),
      slice.lastIndexOf(", "),
      slice.lastIndexOf(" "),
    );
    const take = breakAt > 40 ? breakAt + 1 : max;
    parts.push(remaining.slice(0, take).trim());
    remaining = remaining.slice(take).trim();
  }
  if (remaining) parts.push(remaining);
  return parts;
}

export function speakPlainText(
  text: string,
  opts: { lang?: string; voiceName?: string; rate?: number; onend?: () => void; onerror?: () => void } = {},
): boolean {
  if (!isSpeechSupported()) {
    opts.onerror?.();
    return false;
  }
  const cleaned = text.trim();
  if (!cleaned) {
    opts.onend?.();
    return false;
  }

  stopSpeech();
  const token = speakToken;
  const lang = opts.lang ?? "en-US";
  const chunks = chunkText(cleaned);
  let index = 0;
  let started = false;
  let settled = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  let voicesListener: (() => void) | undefined;

  keepAliveTimer = setInterval(() => {
    if (token !== speakToken || !window.speechSynthesis.speaking) {
      clearKeepAlive();
      return;
    }
    try {
      window.speechSynthesis.pause();
      window.speechSynthesis.resume();
    } catch {
      /* ignore */
    }
  }, 8000);

  const finish = (error: boolean) => {
    if (settled || token !== speakToken) return;
    settled = true;
    clearTimeout(watchdog);
    clearTimeout(startTimer);
    if (voicesListener) window.speechSynthesis.removeEventListener("voiceschanged", voicesListener);
    clearKeepAlive();
    cancelActive = null;
    if (error) opts.onerror?.(); else opts.onend?.();
  };
  const finishOk = () => finish(false);
  const finishErr = () => finish(true);
  cancelActive = finishOk;

  const speakNext = () => {
    if (settled || token !== speakToken) return;
    clearTimeout(watchdog);
    if (index >= chunks.length) {
      finishOk();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(chunks[index++]);
    utterance.lang = lang;
    const voice = pickVoice(lang, opts.voiceName);
    if (!voice && window.speechSynthesis.getVoices().length) {
      // Never pretend an English fallback can speak the requested language.
      finishErr();
      return;
    }
    if (voice) utterance.voice = voice;
    utterance.rate = typeof opts.rate === "number" && Number.isFinite(opts.rate) ? opts.rate : 1.02;
    utterance.pitch = 1;
    utterance.onend = speakNext;
    utterance.onerror = finishErr;
    try {
      // Some engines omit end/error (device loss, blocked autoplay). Bound the
      // state even then; cancel prevents a stale chunk speaking afterwards.
      watchdog = setTimeout(() => {
        finishErr();
        try { window.speechSynthesis.cancel(); } catch { /* unavailable */ }
      }, Math.max(15000, utterance.text.length * 180));
      window.speechSynthesis.speak(utterance);
    } catch {
      finishErr();
    }
  };

  const start = () => {
    if (started || token !== speakToken) return;
    started = true;
    speakNext();
  };

  if (window.speechSynthesis.getVoices().length === 0) {
    voicesListener = start;
    window.speechSynthesis.addEventListener("voiceschanged", start, { once: true });
    startTimer = setTimeout(start, 300);
  } else {
    start();
  }
  return true;
}

export function speakMarkdown(
  md: string,
  opts: { lang?: string; locale?: string; voiceName?: string; rate?: number; onend?: () => void; onerror?: () => void } = {},
): boolean {
  const text = speechTextFromMarkdown(md);
  const lang = opts.lang && opts.lang !== "auto" ? opts.lang : preferredSpeechLang(text, opts.locale ?? "en");
  return speakPlainText(text, { lang, voiceName: opts.voiceName, rate: opts.rate, onend: opts.onend, onerror: opts.onerror });
}
