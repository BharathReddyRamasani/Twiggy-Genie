import React from 'react';
import {
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  pauseSpeaking,
  resumeSpeaking,
  stopSpeaking,
} from '../lib/speech';

export type VoiceState = 'idle' | 'listening' | 'processing' | 'ready' | 'speaking' | 'error';

export function VoiceInputButton({
  state,
  onToggle,
  disabled = false,
}: {
  state: VoiceState;
  onToggle: () => void;
  disabled?: boolean;
}) {
  const supported = isSpeechRecognitionSupported();
  const isListening = state === 'listening';

  if (!supported) {
    return (
      <span
        title="Voice input not supported in this browser; use text chat"
        className="inline-flex items-center justify-center w-9 h-9 rounded-[8px] text-muted-gray-green opacity-50 cursor-not-allowed"
      >
        <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
          mic_off
        </span>
      </span>
    );
  }

  return (
    <button
      type="button"
      disabled={disabled || state === 'speaking'}
      onClick={onToggle}
      aria-label={isListening ? 'Stop voice recording' : 'Start voice input'}
      title={isListening ? 'Stop listening' : state === 'speaking' ? 'Stop speech playback to listen' : 'Voice input (review before sending)'}
      className={`inline-flex items-center justify-center w-9 h-9 rounded-[8px] border transition-colors ${
        isListening
          ? 'bg-error text-white border-error'
          : 'bg-surface-container text-deep-forest-green border-soft-neutral-border hover:border-deep-forest-green'
      } disabled:opacity-50`}
    >
      <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
        {isListening ? 'stop' : 'mic'}
      </span>
    </button>
  );
}

export function VoiceRecordingIndicator({
  state,
  locale,
  error,
}: {
  state: VoiceState;
  locale: 'en-IN' | 'hi-IN';
  error: string | null;
}) {
  if (state === 'idle' && !error) return null;
  if (error) {
    return (
      <div role="alert" className="text-[12px] bg-error-container text-on-error-container px-3 py-1.5 rounded-[8px]">
        Voice error: {error}. You can continue typing below.
      </div>
    );
  }
  if (state === 'listening') {
    return (
      <div className="flex items-center gap-2 text-[12px] font-semibold bg-warning-container text-on-warning-container px-3 py-1.5 rounded-[8px]">
        <span className="inline-block w-2 h-2 rounded-full bg-error animate-pulse" />
        Listening ({locale === 'hi-IN' ? 'Hindi' : 'English / Hinglish'}) — auto-stops after 4.5s silence. Click stop when done. No raw audio is stored.
      </div>
    );
  }
  return null;
}

export function SpeechTranscript({
  transcript,
  onChange,
  onSubmit,
  onDiscard,
}: {
  transcript: string;
  onChange: (val: string) => void;
  onSubmit: () => void;
  onDiscard: () => void;
}) {
  if (!transcript.trim()) return null;
  return (
    <div className="bg-primary-container/60 border border-deep-forest-green/30 rounded-[8px] p-3 flex flex-col gap-2">
      <div className="flex items-center justify-between text-[12px] font-semibold text-on-primary-container">
        <span>Review voice transcript before sending</span>
        <button type="button" onClick={onDiscard} className="text-muted-gray-green hover:text-error">
          Discard
        </button>
      </div>
      <div className="flex items-center gap-2">
        <input
          value={transcript}
          onChange={(e) => onChange(e.target.value)}
          aria-label="Edit voice transcript"
          className="flex-1 bg-surface-container border border-soft-neutral-border rounded-[8px] px-3 py-1.5 text-[13px]"
        />
        <button
          type="button"
          onClick={onSubmit}
          className="bg-deep-forest-green text-white px-3 py-1.5 rounded-[8px] text-[12px] font-semibold"
        >
          Send
        </button>
      </div>
    </div>
  );
}

export function VoicePlaybackControls({
  isSpeaking,
  onSpeak,
  onStop,
}: {
  isSpeaking: boolean;
  onSpeak: () => void;
  onStop: () => void;
}) {
  if (!isSpeechSynthesisSupported()) return null;
  return (
    <div className="inline-flex items-center gap-1">
      {!isSpeaking ? (
        <button
          type="button"
          onClick={onSpeak}
          aria-label="Read response aloud"
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-muted-gray-green hover:text-deep-forest-green px-2 py-0.5 rounded-[6px] border border-soft-neutral-border bg-surface-container"
        >
          <span className="material-symbols-outlined text-[14px]" aria-hidden="true">volume_up</span>
          Listen
        </button>
      ) : (
        <>
          <button
            type="button"
            onClick={pauseSpeaking}
            aria-label="Pause speech"
            className="text-[11px] font-semibold text-deep-forest-green px-2 py-0.5 rounded-[6px] border border-soft-neutral-border"
          >
            Pause
          </button>
          <button
            type="button"
            onClick={resumeSpeaking}
            aria-label="Resume speech"
            className="text-[11px] font-semibold text-deep-forest-green px-2 py-0.5 rounded-[6px] border border-soft-neutral-border"
          >
            Resume
          </button>
          <button
            type="button"
            onClick={() => {
              stopSpeaking();
              onStop();
            }}
            aria-label="Stop speech"
            className="text-[11px] font-semibold text-error px-2 py-0.5 rounded-[6px] border border-error/40"
          >
            Stop
          </button>
        </>
      )}
    </div>
  );
}
