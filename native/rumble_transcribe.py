#!/usr/bin/env python3
"""
Rumble-2-Flash (Apple Silicon MLX) dual-stem speech-turn transcriber for Oatmeal.

Splits each 16kHz mono PCM WAV stem into natural speech turns using an energy-based
pause/VAD detector (skipping silence and capping chunks at <= 22s so Rumble-2-Flash
stays in its peak accuracy window with crisp clickable per-turn timestamps), then
transcribes each turn on Metal GPU via `mlx-audio` and emits JSON.
"""

import argparse
import json
import math
import os
import re
import sys
import tempfile
import uuid
import wave
from typing import List, Tuple

import numpy as np
import soundfile as sf


MODEL_ID = "cagataydev/rumble-2-flash-mlx-8bit"

# Strips Qwen3-ASR / Rumble-2-Flash language prefix tokens (e.g. "language English. ...", "language Auto ...", "language None")
LANG_PREFIX_RE = re.compile(
    r"^\s*language\s+(?P<lang>none|auto|[a-zA-Z]+)(?:\s*[.,:\-]\s*|\s+|$)",
    re.IGNORECASE,
)

# When in hinglish/en/hi mode, tiny (<1.6s) clips misdetected as unrelated European/CJK languages are almost always coughs/breaths
ALLOWED_SHORT_LANGS = {"english", "hindi", "urdu", "auto", "none", ""}


def emit_event(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def clean_rumble_text(raw: str, duration_sec: float = 10.0) -> str:
    text = (raw or "").strip()
    if not text:
        return ""
    m = LANG_PREFIX_RE.match(text)
    detected_lang = ""
    if m:
        detected_lang = (m.group("lang") or "").lower()
        text = text[m.end() :].strip()
    if not text or text.lower() in {"none", "null", "language none"}:
        return ""
    if duration_sec < 1.8 and detected_lang and detected_lang not in ALLOWED_SHORT_LANGS:
        return ""
    text = re.sub(r"\s+", " ", text).strip()
    return text


def detect_speech_turns(
    samples: np.ndarray,
    sr: int,
    frame_ms: int = 30,
    min_peak_rms: float = 0.003,
    min_speech_sec: float = 0.40,
    pause_split_sec: float = 1.25,
    max_turn_sec: float = 22.0,
    pad_sec: float = 0.22,
) -> List[Tuple[float, float]]:
    """
    Adaptive energy-based speech turn splitter:
    - Computes per-frame RMS over 30ms frames
    - Skips silent recordings cleanly (p98 < min_peak_rms)
    - Anchors threshold between p10 (noise floor) and p95 (speech peak) so both quiet
      laptop mics and loud system audio split accurately on natural pauses
    - Splits uninterrupted monologues (> max_turn_sec) at their quietest dip
    """
    total_samples = len(samples)
    if total_samples == 0 or sr <= 0:
        return []

    total_sec = total_samples / sr
    frame_len = max(1, int(sr * frame_ms / 1000))
    num_frames = total_samples // frame_len
    if num_frames == 0:
        return []

    trimmed = samples[: num_frames * frame_len].reshape(num_frames, frame_len)
    rms = np.sqrt(np.mean(trimmed * trimmed, axis=1))

    p98 = float(np.percentile(rms, 98))
    if p98 < min_peak_rms:
        return []

    p10 = float(np.percentile(rms, 10))
    p95 = float(np.percentile(rms, 95))

    if p10 > p95 * 0.30:
        # Continuous speech clip with very little silence — keep everything active
        thresh = min(p10 * 0.85, 0.004)
    else:
        thresh = max(0.0025, min(0.018, p10 + 0.14 * (p95 - p10), p95 * 0.35))

    active = rms >= thresh
    if not np.any(active):
        return []

    frame_sec = frame_len / sr
    pause_frames = max(1, int(round(pause_split_sec / frame_sec)))
    min_speech_frames = max(1, int(round(min_speech_sec / frame_sec)))

    # Bridge short gaps (< pause_frames) between active speech frames
    raw_spans: List[Tuple[int, int]] = []
    i = 0
    while i < num_frames:
        if not active[i]:
            i += 1
            continue
        start = i
        last_active = i
        i += 1
        while i < num_frames:
            if active[i]:
                last_active = i
                i += 1
            elif i - last_active <= pause_frames:
                i += 1
            else:
                break
        if (last_active - start + 1) >= min_speech_frames:
            raw_spans.append((start, last_active + 1))

    # Split any span longer than max_turn_sec at its quietest interior frame
    turns: List[Tuple[float, float]] = []
    max_frames = max(1, int(round(max_turn_sec / frame_sec)))
    target_min_split = max(1, int(round(6.0 / frame_sec)))

    def split_span(s_idx: int, e_idx: int) -> None:
        if (e_idx - s_idx) <= max_frames:
            st = max(0.0, s_idx * frame_sec - pad_sec)
            en = min(total_sec, e_idx * frame_sec + pad_sec)
            if en - st >= 0.25:
                turns.append((st, en))
            return

        # Search for lowest-energy frame in the middle window [s + 6s, s + max_turn_sec]
        search_lo = s_idx + target_min_split
        search_hi = min(e_idx - 1, s_idx + max_frames)
        if search_lo >= search_hi:
            mid = s_idx + max_frames
        else:
            # Smooth RMS over 5 frames (~150ms) to pick a genuine breath/dip
            window = rms[search_lo:search_hi]
            if len(window) >= 5:
                kernel = np.ones(5) / 5.0
                smoothed = np.convolve(window, kernel, mode="same")
                rel = int(np.argmin(smoothed))
            else:
                rel = int(np.argmin(window))
            mid = search_lo + rel

        split_span(s_idx, mid)
        split_span(mid, e_idx)

    for s_idx, e_idx in raw_spans:
        split_span(s_idx, e_idx)

    # Merge tiny neighboring turns (<2.2s gap) if combined length stays <= max_turn_sec
    # so Rumble-2-Flash always gets full conversational context for Hinglish accuracy
    coalesced: List[Tuple[float, float]] = []
    for st, en in turns:
        if coalesced:
            prev_st, prev_en = coalesced[-1]
            if (st - prev_en) <= 2.2 and (en - prev_st) <= max_turn_sec and (
                (prev_en - prev_st) < 3.5 or (en - st) < 3.5
            ):
                coalesced[-1] = (prev_st, en)
                continue
        coalesced.append((st, en))

    return coalesced


def load_mono_16k(wav_path: str) -> Tuple[np.ndarray, int]:
    data, sr = sf.read(wav_path, dtype="float32", always_2d=False)
    if data.ndim > 1:
        data = np.mean(data, axis=1)
    return data, sr


def transcribe_stem(
    model,
    wav_path: str,
    speaker: str,
    language: str,
    tmp_dir: str,
) -> List[dict]:
    samples, sr = load_mono_16k(wav_path)
    turns = detect_speech_turns(samples, sr)
    if not turns:
        return []

    segments: List[dict] = []
    total = len(turns)
    lang_arg = None
    if language == "en":
        lang_arg = "English"
    elif language == "hi":
        lang_arg = "Hindi"

    for idx, (st, en) in enumerate(turns):
        s_i = max(0, int(round(st * sr)))
        e_i = min(len(samples), int(round(en * sr)))
        chunk = samples[s_i:e_i]
        if len(chunk) < int(0.2 * sr):
            continue

        chunk_path = os.path.join(tmp_dir, f"{speaker}_{idx:04d}.wav")
        sf.write(chunk_path, chunk, sr, subtype="PCM_16")

        kwargs = {}
        if lang_arg:
            kwargs["language"] = lang_arg

        try:
            res = model.generate(chunk_path, **kwargs)
        except TypeError:
            # Fallback if a specific mlx-audio version doesn't accept language kwarg
            res = model.generate(chunk_path)

        raw_text = res.text if hasattr(res, "text") else str(res)
        text = clean_rumble_text(raw_text, duration_sec=(en - st))
        if text:
            segments.append(
                {
                    "id": str(uuid.uuid4()),
                    "speaker": speaker,
                    "startSec": round(float(st), 3),
                    "endSec": round(float(en), 3),
                    "text": text,
                }
            )

        if total >= 4 and (idx % 3 == 0 or idx == total - 1):
            pct = int(round(((idx + 1) / total) * 100))
            emit_event(
                {
                    "type": "progress",
                    "speaker": speaker,
                    "done": idx + 1,
                    "total": total,
                    "pct": pct,
                }
            )

    return segments


def main() -> int:
    parser = argparse.ArgumentParser(description="Rumble-2-Flash MLX transcriber for Oatmeal")
    parser.add_argument("--mic", help="Path to 16kHz mono mic WAV")
    parser.add_argument("--system", help="Path to 16kHz mono system WAV")
    parser.add_argument("--language", default="hinglish", choices=["hinglish", "en", "hi"])
    parser.add_argument("--model", default=MODEL_ID)
    parser.add_argument("--out", required=True, help="Output JSON path")
    args = parser.parse_args()

    emit_event({"type": "status", "stage": "loading", "detail": "Loading Rumble-2-Flash (Metal GPU)…"})

    # Suppress noisy HF progress bars on stdout so NDJSON stays spotless
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    from mlx_audio.stt import load

    model = load(args.model)

    mic_segments: List[dict] = []
    sys_segments: List[dict] = []

    with tempfile.TemporaryDirectory(prefix="oatmeal-rumble-") as tmp_dir:
        if args.mic and os.path.exists(args.mic):
            emit_event(
                {
                    "type": "status",
                    "stage": "transcribing-mic",
                    "detail": "Transcribing your voice (You) with Rumble-2-Flash…",
                }
            )
            mic_segments = transcribe_stem(model, args.mic, "you", args.language, tmp_dir)

        if args.system and os.path.exists(args.system):
            emit_event(
                {
                    "type": "status",
                    "stage": "transcribing-system",
                    "detail": "Transcribing meeting audio (Them) with Rumble-2-Flash…",
                }
            )
            sys_segments = transcribe_stem(model, args.system, "them", args.language, tmp_dir)

    result = {
        "model": args.model,
        "micSegments": mic_segments,
        "systemSegments": sys_segments,
    }
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    emit_event(
        {
            "type": "done",
            "micCount": len(mic_segments),
            "systemCount": len(sys_segments),
        }
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
