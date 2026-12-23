# Twiggy Genie — Voice Hardware & Browser QA Checklist

**Status:** `NOT VERIFIED ON PHYSICAL HARDWARE` *(automated mocked Web Speech API tests are covered in `tests/unit/voice-and-batch-b.test.ts`; do NOT mark hardware QA passed until a human completes this checklist with a real microphone).*

## Prerequisites
- Serve the app over `http://localhost:5173` (secure context) or production `https://` URL.
- Ensure backend (`:3001` or HTTPS Render URL) is running with valid Supabase Auth + Gemini API key.
- Test with a real microphone in a quiet room, then with light background noise.

## Test Matrix

| # | Scenario | Desktop Chrome | Android Chrome | Expected Result | Actual / Notes |
|---:|---|:---:|:---:|---|---|
| 1 | Initial mic permission granted | ☐ | ☐ | Prompt accepted once; red stop button & `"Listening"` banner appear | `NOT RUN` |
| 2 | Mic permission denied | ☐ | ☐ | Clear error banner shown; text input remains usable with zero crash | `NOT RUN` |
| 3 | Unsupported browser (e.g., Firefox without Web Speech) | ☐ | ☐ | Disabled `mic_off` icon w/ tooltip; text chat works normally | `NOT RUN` |
| 4 | Short utterance (`"veg biryani under 300"`) | ☐ | ☐ | Transcript appears in review box; NOT auto-sent; editable | `NOT RUN` |
| 5 | Long utterance with 2-second mid-sentence pause | ☐ | ☐ | Mic stays active across 2s pause (`continuous=true`, `4.5s` silence timeout) | `NOT RUN` |
| 6 | Silence auto-stop after ~4.5s / initial 8s guard | ☐ | ☐ | Mic cleanly stops; transcript preserved for review | `NOT RUN` |
| 7 | Manual Stop & Discard controls | ☐ | ☐ | Recording ends immediately; Discard clears draft without sending | `NOT RUN` |
| 8 | Manual transcript edit + double-click Send guard | ☐ | ☐ | Edited text submitted once; Send button disabled while sending | `NOT RUN` |
| 9 | TTS playback (`Listen`), `Pause`, `Resume`, `Stop` | ☐ | ☐ | Reads clean reply (no `cfm_` tokens or raw `**` markdown); mic disabled while speaking (feedback-loop prevention) | `NOT RUN` |
| 10 | Background tab / route change while listening | ☐ | ☐ | Mic stops cleanly on unmount/visibility change; no leaked audio stream | `NOT RUN` |
| 11 | Safety check: saying `"yes"` with no active preview | ☐ | ☐ | NEVER places an order without a valid server-side confirmation ID & preview | `NOT RUN` |
| 12 | Hindi / Hinglish voice input (`hi-IN` / `en-IN`) | ☐ | ☐ | Correct locale recognition & same MCP guardrails enforced | `NOT RUN` |

## Sign-off
- Tester: `____________________`
- Date: `____________________`
- Device / OS / Browser version: `____________________`
- Verdict: `PENDING MANUAL HARDWARE TEST`
