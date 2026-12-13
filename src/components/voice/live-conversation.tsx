"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveConnectConfig, LiveServerMessage, Session } from "@google/genai";
import { isNativeShell } from "@/native/native-bridge";
import { Modal } from "@/components/modal";
import { Button } from "@/components/ui";
import { optionalAuthHeaders } from "@/lib/client/api";
import { decodePcm16, pcm16Base64 } from "@/lib/voice/live-audio";

type Resources = {
  context: AudioContext;
  controller: AbortController;
  session?: Session;
  stream?: MediaStream;
  source?: MediaStreamAudioSourceNode;
  worklet?: AudioWorkletNode;
  silent?: GainNode;
  timers: ReturnType<typeof setTimeout>[];
  frames?: ReturnType<typeof setInterval>;
  sources: Set<AudioBufferSourceNode>;
  nextAt: number;
  ready: boolean;
  muted: boolean;
  discardOutput: boolean;
};

export function LiveConversation({ open, onClose, language }: { open: boolean; onClose: () => void; language: string }) {
  const [state, setState] = useState<"idle" | "connecting" | "listening" | "speaking" | "local-recording" | "local-working" | "local-speaking">("idle");
  const [error, setError] = useState("");
  const [camera, setCamera] = useState(false);
  const [geminiAvailable, setGeminiAvailable] = useState(false);
  const [localVoiceAvailable, setLocalVoiceAvailable] = useState(true);
  const [localModeStarted, setLocalModeStarted] = useState(false);
  const [voiceIntroDone, setVoiceIntroDone] = useState(false);
  const [selectedVoice, setSelectedVoice] = useState<"auto" | "bn" | "en">("auto");
  const [muted, setMuted] = useState(false);
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const current = useRef<Resources | null>(null);
  const localStream = useRef<MediaStream | null>(null);
  const localRecorder = useRef<MediaRecorder | null>(null);
  const localAudio = useRef<HTMLAudioElement | null>(null);
  const vadContext = useRef<AudioContext | null>(null);
  const vadTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const localCancelled = useRef(false);
  const localController = useRef<AbortController | null>(null);
  const localMessages = useRef<Array<{ role: "user" | "assistant"; content: string }>>([]);

  const clearPlayback = useCallback((run: Resources) => {
    for (const source of run.sources) {
      source.onended = null;
      try { source.stop(); } catch { /* already ended */ }
      source.disconnect();
    }
    run.sources.clear();
    run.nextAt = 0;
  }, []);

  const stop = useCallback(() => {
    setLocalModeStarted(false);
    localCancelled.current = true;
    localController.current?.abort(); localController.current = null;
    localRecorder.current?.stop();
    localRecorder.current = null;
    if (vadTimer.current) clearInterval(vadTimer.current);
    vadTimer.current = null;
    void vadContext.current?.close().catch(() => {});
    vadContext.current = null;
    if (localAudio.current) {
      localAudio.current.pause();
      localAudio.current.src = "";
      localAudio.current = null;
    }
    localStream.current?.getTracks().forEach((track) => track.stop());
    localStream.current = null;
    if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    const run = current.current;
    current.current = null; // Invalidate every async continuation before cleanup.
    if (run) {
      run.ready = false;
      run.controller.abort();
      run.timers.forEach(clearTimeout);
      clearInterval(run.frames);
      run.stream?.getTracks().forEach((track) => { track.onended = null; track.stop(); });
      if (run.worklet) { run.worklet.port.onmessage = null; run.worklet.port.close(); run.worklet.disconnect(); }
      run.source?.disconnect();
      run.silent?.disconnect();
      clearPlayback(run);
      try { run.session?.close(); } catch { /* socket already closed */ }
      void run.context.close().catch(() => {});
    }
    if (video.current) video.current.srcObject = null;
    setState("idle");
    setMuted(false);
  }, [clearPlayback]);

  useEffect(() => {
    if (!open) stop();
    return stop;
  }, [open, stop]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/voice/status", { credentials: "same-origin", headers: await optionalAuthHeaders(), signal: controller.signal, cache: "no-store" });
        if (!response.ok) return;
        const status = await response.json() as { localVoiceAvailable?: boolean; geminiLiveAvailable?: boolean };
        setLocalVoiceAvailable(status.localVoiceAvailable === true);
        setGeminiAvailable(status.geminiLiveAvailable === true);
      } catch { if (!controller.signal.aborted) { setLocalVoiceAvailable(false); setGeminiAvailable(false); } }
    })();
    return () => controller.abort();
  }, [open]);
  useEffect(() => {
    const hidden = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", stop);
    return () => { document.removeEventListener("visibilitychange", hidden); window.removeEventListener("pagehide", stop); };
  }, [stop]);

  async function start() {
    if (current.current) return;
    if (isNativeShell()) {
      setError("Live voice/video is currently available on the web. Open QORVYNA in your browser; the installed app keeps its existing voice assistant.");
      return;
    }
    setError(""); setInput(""); setOutput("");
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") {
      setError("Live audio needs HTTPS and a browser supporting microphone access and AudioWorklet. Try a current Chrome, Edge, Safari or Firefox browser.");
      return;
    }
    let context: AudioContext;
    try { context = new AudioContext(); } catch {
      setError("Audio output could not start. Check your browser's audio settings."); return;
    }
    const run: Resources = { context, controller: new AbortController(), sources: new Set(), timers: [], nextAt: 0, ready: false, muted: false, discardOutput: false };
    current.current = run;
    setState("connecting");
    const active = () => current.current === run;
    const fail = (message: string) => { if (active()) { stop(); setError(message); } };
    run.timers.push(setTimeout(() => fail("Connection timed out. Check permissions and try again."), 30000));
    const receive = (message: LiveServerMessage) => {
      if (!active()) return;
      try {
        if (message.setupComplete) run.ready = true;
        const content = message.serverContent;
        if (!content) return;
        if (content.interrupted) { clearPlayback(run); run.discardOutput = false; setState("listening"); }
        if (content.inputTranscription?.text) setInput((text) => (text + content.inputTranscription!.text).slice(-4000));
        if (content.outputTranscription?.text) setOutput((text) => (text + content.outputTranscription!.text).slice(-6000));
        for (const part of content.modelTurn?.parts ?? []) {
          const data = part.inlineData;
          if (!data?.data || !data.mimeType?.startsWith("audio/pcm") || run.discardOutput) continue;
          const rate = Number(data.mimeType.match(/rate=(\d+)/)?.[1] ?? 24000);
          if (rate < 8000 || rate > 96000) throw new Error("Unsupported sample rate");
          const samples = decodePcm16(data.data);
          if (!samples.length) continue;
          if (run.nextAt - context.currentTime > 30) throw new Error("Playback queue exceeded");
          const buffer = context.createBuffer(1, samples.length, rate);
          buffer.copyToChannel(new Float32Array(samples), 0);
          const source = context.createBufferSource();
          source.buffer = buffer;
          source.connect(context.destination);
          run.sources.add(source);
          source.onended = () => {
            run.sources.delete(source); source.disconnect();
            if (active() && run.sources.size === 0) setState("listening");
          };
          const at = Math.max(context.currentTime, run.nextAt);
          source.start(at); run.nextAt = at + buffer.duration;
          setState("local-speaking");
        }
        if (content.turnComplete) { run.discardOutput = false; if (!run.sources.size) setState("listening"); }
      } catch { fail("Live audio playback failed. Ended the session safely; please retry."); }
    };
    try {
      await context.resume();
      if (!active()) return;
      const response = await fetch("/api/voice/live-token", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json", ...(await optionalAuthHeaders()) },
        body: JSON.stringify({ language }), signal: run.controller.signal,
      });
      const grant = await response.json() as { token?: string; model: string; config: LiveConnectConfig; expiresAt: number; error?: string };
      if (!active()) return;
      if (!response.ok || !grant.token) throw new Error(grant.error || "Live session could not be authorized.");
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: camera ? { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "environment" } : false,
      });
      if (!active()) { stream.getTracks().forEach((track) => track.stop()); return; }
      run.stream = stream;
      stream.getTracks().forEach((track) => { track.onended = () => fail("Microphone or camera disconnected. Session ended."); });
      if (video.current && camera) { video.current.srcObject = stream; await video.current.play(); }
      await context.audioWorklet.addModule("/audio/live-capture.js");
      if (!active()) return;
      const { GoogleGenAI } = await import("@google/genai");
      if (!active()) return;
      const ai = new GoogleGenAI({ apiKey: grant.token, httpOptions: { apiVersion: "v1alpha" } });
      const session = await ai.live.connect({
        model: grant.model, config: grant.config,
        callbacks: {
          onmessage: receive,
          onerror: () => fail("Gemini Live connection failed. Check model availability, network and quota."),
          onclose: () => fail("Live session ended. Start a new session to continue."),
        },
      });
      if (!active()) { session.close(); return; }
      run.session = session;
      run.ready = true;
      clearTimeout(run.timers[0]);
      run.timers.push(setTimeout(() => fail("The 10-minute session limit was reached. Start a new session to continue."), Math.max(0, grant.expiresAt - Date.now())));
      const source = context.createMediaStreamSource(stream);
      const worklet = new AudioWorkletNode(context, "live-capture");
      const silent = context.createGain(); silent.gain.value = 0;
      run.source = source; run.worklet = worklet; run.silent = silent;
      source.connect(worklet); worklet.connect(silent); silent.connect(context.destination);
      worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (!active() || !run.ready || run.muted) return;
        // Keep one stream alive, but never feed the assistant's reply back in.
        const samples = run.sources.size ? new Float32Array(event.data.length) : event.data;
        try { session.sendRealtimeInput({ audio: { data: pcm16Base64(samples), mimeType: "audio/pcm;rate=16000" } }); }
        catch { fail("The audio connection was lost. Session ended."); }
      };
      if (camera) {
        const canvas = document.createElement("canvas"); canvas.width = 640; canvas.height = 480;
        run.frames = setInterval(() => {
          if (!active() || !run.ready || !stream.getVideoTracks().some((track) => track.readyState === "live")) return;
          const element = video.current;
          if (!element || element.readyState < 2) return;
          try {
            canvas.getContext("2d")?.drawImage(element, 0, 0, 640, 480);
            session.sendRealtimeInput({ video: { data: canvas.toDataURL("image/jpeg", 0.6).split(",")[1], mimeType: "image/jpeg" } });
          } catch { fail("Camera streaming failed. Session ended."); }
        }, 1000);
      }
      setState("listening");
    } catch (err) {
      fail(err instanceof Error && err.name === "NotAllowedError" ? "Microphone/camera permission was denied. Enable access in browser settings and try again." : err instanceof Error ? err.message : "Could not start Live.");
    }
  }

  async function startLocalVoice(continueConversation = false) {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("Local voice recording needs a current browser with microphone support over HTTPS."); return;
    }
    try {
      setError("");
      if (!continueConversation) {
        setInput(""); setOutput(""); localCancelled.current = false; localMessages.current = []; localController.current = new AbortController();
        // Load Gemma while the user is speaking. The warm-up sends no audio.
        void optionalAuthHeaders().then((headers) => fetch("/api/voice/warm", {
          method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", ...headers }, body: "{}",
        })).catch(() => {});
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (!open || localCancelled.current) { stream.getTracks().forEach((track) => track.stop()); return; }
      const recorder = new MediaRecorder(stream);
      const chunks: BlobPart[] = [];
      localStream.current = stream; localRecorder.current = recorder;
      const audioContext = new AudioContext();
      vadContext.current = audioContext;
      await audioContext.resume();
      const analyser = audioContext.createAnalyser(); analyser.fftSize = 1024;
      audioContext.createMediaStreamSource(stream).connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      let heardSpeech = false; let lastSpeechAt = Date.now(); const recordingStartedAt = Date.now();
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => { void (async () => {
        if (vadTimer.current) clearInterval(vadTimer.current);
        vadTimer.current = null;
        void audioContext.close().catch(() => {});
        if (vadContext.current === audioContext) vadContext.current = null;
        stream.getTracks().forEach((track) => track.stop());
        localStream.current = null; localRecorder.current = null;
        if (localCancelled.current || !chunks.length) { setState("idle"); return; }
        setState("local-working");
        try {
          const audioBlob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
          // Auto mode must leave Whisper's language hint empty. Passing the UI
          // locale (often English) forces Bengali speech into English text.
          const speechLanguage = selectedVoice === "auto" ? "" : selectedVoice === "bn" ? "bn-BD" : "en-US";
          const form = new FormData(); form.append("audio", audioBlob, "local-voice.webm"); form.append("store", "0"); form.append("local_only", "1"); form.append("language", speechLanguage);
          const signal = localController.current?.signal;
          const transcribed = await fetch("/api/voice/transcribe", { method: "POST", credentials: "same-origin", headers: await optionalAuthHeaders(), body: form, signal });
          if (localCancelled.current) return;
          const transcript = await transcribed.json() as { transcript?: string; error?: string; detected_language?: string | null };
          if (!transcribed.ok || !transcript.transcript) throw new Error(transcript.error || "Speech transcription failed.");
          const transcriptText = transcript.transcript;
          setInput(transcriptText);
          const nextMessages = [...localMessages.current, { role: "user" as const, content: transcriptText }].slice(-10);
          const detectedLanguage = transcript.detected_language === "bn" || /[\u0980-\u09FF]/u.test(transcriptText) ? "bn" : transcript.detected_language === "en" ? "en" : "";
          const answered = await fetch("/api/voice/answer", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", ...(await optionalAuthHeaders()) }, body: JSON.stringify({ messages: nextMessages, detected_language: detectedLanguage }), signal });
          if (localCancelled.current) return;
          const answer = await answered.json() as { reply?: string; error?: string; language?: string };
          const reply = answer.reply;
          if (!answered.ok || !reply) throw new Error(answer.error || "Local voice reply failed.");
          setOutput(reply);
          localMessages.current = [...nextMessages, { role: "assistant" as const, content: reply }].slice(-10);
          setState("local-speaking");
          const speech = await fetch("/api/voice/speech", {
            method: "POST", credentials: "same-origin",
            headers: { "Content-Type": "application/json", ...(await optionalAuthHeaders()) },
            body: JSON.stringify({ text: reply, language: selectedVoice === "auto" ? answer.language || detectedLanguage || "auto" : speechLanguage }), signal,
          });
          if (!speech.ok) throw new Error("The local speech model is unavailable. Check that QORVYNA voice service is running.");
          const audioUrl = URL.createObjectURL(await speech.blob());
          const audio = new Audio(audioUrl); localAudio.current = audio;
          try { await audio.play(); await new Promise<void>((resolve, reject) => { audio.onended = () => resolve(); audio.onerror = () => reject(new Error("Speech playback failed.")); }); }
          finally { URL.revokeObjectURL(audioUrl); if (localAudio.current === audio) localAudio.current = null; }
          if (!localCancelled.current && open) {
            setState("listening");
            void startLocalVoice(true);
          } else setState("idle");
        } catch (cause) {
          setState("idle"); setError(cause instanceof Error ? cause.message : "Local voice could not complete.");
        }
      })(); };
      recorder.start(250); setState("local-recording");
      vadTimer.current = setInterval(() => {
        if (recorder.state !== "recording") return;
        analyser.getByteTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) { const value = (sample - 128) / 128; energy += value * value; }
        const rms = Math.sqrt(energy / samples.length);
        if (rms > 0.018) { heardSpeech = true; lastSpeechAt = Date.now(); }
        const silenceAfterSpeech = heardSpeech && Date.now() - lastSpeechAt > 750;
        const maxUtterance = Date.now() - recordingStartedAt > 25000;
        if ((silenceAfterSpeech || maxUtterance) && heardSpeech) recorder.stop();
      }, 120);
    } catch (cause) {
      setState("idle"); setError(cause instanceof Error && cause.name === "NotAllowedError" ? "Microphone permission was denied." : "Could not start local voice recording.");
    }
  }

  const statusLabel = state === "speaking" || state === "local-speaking" ? "Speaking" : state === "listening" ? muted ? "Microphone muted" : "Listening" : state === "connecting" ? "Connecting" : state === "local-recording" ? "Listening — finish when you are ready" : state === "local-working" ? "Thinking" : "Ready when you are";
  const orbActive = ["connecting", "listening", "speaking", "local-recording", "local-working", "local-speaking"].includes(state);

  const modalTitle = localModeStarted ? "Voice conversation" : voiceIntroDone ? "Choose a voice" : "QORVYNA voice";
  return <Modal open={open} onClose={() => { stop(); setVoiceIntroDone(false); onClose(); }} title={modalTitle} size="lg">
    <div className="mx-auto flex min-h-[390px] max-w-lg flex-col items-center justify-center gap-5 text-center">
      <div className={`voice-orb relative grid h-40 w-40 place-items-center ${orbActive ? "voice-orb-active" : ""} ${state === "local-working" || state === "connecting" ? "voice-orb-thinking" : ""}`} aria-label="QORVYNA voice orb">
        <span className="voice-orb-ring absolute inset-2 rounded-full border border-blue-300/20" />
        <span className="voice-orb-ring voice-orb-ring-delayed absolute inset-5 rounded-full border border-indigo-300/20" />
        <span className="voice-orb-core h-24 w-24 rounded-full shadow-[0_0_65px_rgba(58,145,255,0.5)]" style={{ background: "radial-gradient(circle at 34% 27%, #e7fbff 0%, #8de2ff 16%, #338bff 42%, #4b61ed 68%, #6b45cf 100%)" }} />
      </div>

      {!localModeStarted ? !voiceIntroDone ? <>
        <div><h3 className="text-xl font-semibold text-ink">Say hello to QORVYNA voice</h3><p className="mt-1 text-sm text-ink-3">A private voice assistant, powered by models on this PC</p></div>
        <div className="w-full space-y-3 rounded-2xl border border-line bg-surface-2 p-4 text-left">
          <div><p className="text-sm font-semibold text-ink">Speak one turn at a time</p><p className="text-xs text-ink-3">Record your message, send it, then hear QORVYNA's reply.</p></div>
          <div><p className="text-sm font-semibold text-ink">Bengali and English</p><p className="text-xs text-ink-3">Choose a language or let the voice follow your speech.</p></div>
          <div><p className="text-sm font-semibold text-ink">Your recording is not saved</p><p className="text-xs text-ink-3">Whisper, Gemma and Piper run on the QORVYNA server PC.</p></div>
        </div>
        {!localVoiceAvailable && <p role="alert" className="text-sm text-warning">The local voice model is offline. Restart QORVYNA voice service on this PC.</p>}
        <Button disabled={!localVoiceAvailable} onClick={() => setVoiceIntroDone(true)}>Continue</Button>
      </> : <>
        <div><h3 className="text-xl font-semibold text-ink">Choose a voice</h3><p className="mt-1 text-sm text-ink-3">Local speech, generated on this PC</p></div>
        <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-3" role="group" aria-label="Choose spoken language">
          {([
            ["auto", "Adaptive", "বাংলা + English"],
            ["bn", "বাংলা", "Bengali voice"],
            ["en", "English", "English voice"],
          ] as const).map(([value, title, description]) => <button key={value} type="button" aria-pressed={selectedVoice === value} onClick={() => setSelectedVoice(value)} className={`rounded-xl border px-3 py-3 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400 ${selectedVoice === value ? "border-blue-400/70 bg-blue-500/10" : "border-line bg-surface-2 hover:border-blue-300/40"}`}>
            <span className="block text-sm font-semibold text-ink">{title}</span><span className="mt-1 block text-xs text-ink-3">{description}</span>
          </button>)}
        </div>
        <p className="text-xs text-ink-3">Whisper listens · Gemma replies · Piper speaks. Audio is processed locally and recordings are not saved.</p>
        {!localVoiceAvailable && <p role="alert" className="text-sm text-warning">The local voice model is offline. Restart QORVYNA voice service on this PC.</p>}
        {error && <p role="alert" className="text-sm text-warning">{error}</p>}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button disabled={!localVoiceAvailable} onClick={() => { setLocalModeStarted(true); void startLocalVoice(); }}>Start voice</Button>
          <Button variant="ghost" onClick={() => setVoiceIntroDone(false)}>Back</Button>
          {geminiAvailable && <Button variant="ghost" onClick={() => { setLocalModeStarted(true); void start(); }}>Gemini Live</Button>}
        </div>
      </> : <>
        {geminiAvailable && <label className="flex gap-2 text-xs text-ink-3"><input type="checkbox" checked={camera} disabled={state !== "idle"} onChange={(event) => setCamera(event.target.checked)} />Share camera</label>}
        <video ref={video} autoPlay playsInline muted className={camera ? "max-h-48 w-full rounded-xl bg-black" : "hidden"} aria-label="Your camera preview" />
        <div><h3 className="text-lg font-semibold text-ink">{statusLabel}</h3><p role="status" aria-live="polite" className="mt-1 text-sm text-ink-3">{state === "local-working" ? "Preparing your reply" : state === "local-recording" ? "Speak naturally — QORVYNA sends after you pause" : output ? "QORVYNA voice" : "Your voice stays on this PC"}</p></div>
        {input && <p className="max-h-20 w-full overflow-auto text-sm text-ink-2" dir="auto">{input}</p>}
        {output && <p className="max-h-28 w-full overflow-auto rounded-xl border border-line bg-surface-2 px-4 py-3 text-sm text-ink" dir="auto">{output}</p>}
        {error && <p role="alert" className="text-sm text-warning">{error}</p>}
        <div className="flex flex-wrap justify-center gap-2">
          {state === "idle" ? <><Button onClick={() => void startLocalVoice()}>Resume voice</Button><Button variant="ghost" onClick={() => { stop(); }}>End</Button></> : state === "local-recording" ? <Button variant="ghost" onClick={stop}>End conversation</Button> : state === "local-working" || state === "local-speaking" ? <Button variant="danger" onClick={stop}>Stop</Button> : <>
          <Button variant="danger" onClick={stop}>End session</Button>
          {state !== "connecting" && <>
            <Button variant="ghost" onClick={() => {
              const run = current.current; if (!run) return;
              run.muted = !run.muted;
              run.stream?.getAudioTracks().forEach((track) => { track.enabled = !run.muted; });
              if (run.muted) { try { run.session?.sendRealtimeInput({ audioStreamEnd: true }); } catch { stop(); } }
              setMuted(run.muted);
            }}>{muted ? "Unmute" : "Mute microphone"}</Button>
            <Button variant="ghost" onClick={() => {
              const run = current.current; if (!run) return;
              clearPlayback(run); run.discardOutput = true; setState("listening");
            }}>Interrupt reply</Button>
            {camera && <Button variant="ghost" onClick={() => {
              const run = current.current;
              clearInterval(run?.frames);
              run?.stream?.getVideoTracks().forEach((track) => { track.onended = null; track.stop(); });
              if (video.current) video.current.srcObject = null;
              setCamera(false);
            }}>Stop camera</Button>}
          </>}
        </>}
        </div>
      </>}
    </div>
  </Modal>;
}
