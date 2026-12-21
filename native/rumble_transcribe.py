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
import os
import re
import signal
import sys
import tempfile
import traceback
import uuid
from typing import List, Optional, Tuple

import numpy as np
import soundfile as sf


MODEL_ID = "cagataydev/rumble-2-flash-mlx-8bit"

INDIC_LANGS = (
    "hindi|urdu|punjabi|marathi|bengali|gujarati|tamil|telugu|kannada|malayalam|nepali|sindhi|assamese|odia"
)
OTHER_LANGS = (
    "chinese|cantonese|mandarin|arabic|german|french|spanish|portuguese|indonesian|italian|korean|russian|thai|"
    "vietnamese|japanese|turkish|malay|dutch|swedish|danish|finnish|polish|czech|filipino|persian|greek|"
    "romanian|hungarian|macedonian|norwegian|ukrainian|hebrew"
)

# Strips Qwen3-ASR / Rumble-2-Flash language prefix tokens (e.g. "language English. ...", "language Auto ...", "language None")
# Only known names count, so speech like "Language models are..." keeps its first words
LANG_PREFIX_RE = re.compile(
    rf"^\s*language\s+(?P<lang>none|auto|english|{INDIC_LANGS}|{OTHER_LANGS})"
    r"(?:\s*<asr_text>\s*|\s*[.,:\-]\s*|\s+|$)",
    re.IGNORECASE,
)

# When in hinglish/en/hi mode, tiny (<1.8s) clips misdetected as unrelated European/CJK languages are almost always coughs/breaths
ALLOWED_SHORT_LANGS = {"english", "auto", "none", ""} | set(INDIC_LANGS.split("|"))
SHORT_REPLIES = {
    "yes", "yeah", "yep", "no", "nope", "ok", "okay", "sure", "right", "haan", "han", "nahi", "ji", "accha",
}

FRAME_MS = 30

# Set by main() to a private copy of stdout, so library prints can't corrupt the event stream
_event_stream = None


def emit_event(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False), file=_event_stream or sys.stdout, flush=True)


def isolate_event_stream() -> None:
    global _event_stream
    sys.stdout.flush()
    _event_stream = os.fdopen(os.dup(1), "w", encoding="utf-8")
    os.dup2(2, 1)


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
    if duration_sec < 1.8 and detected_lang not in ALLOWED_SHORT_LANGS:
        if re.sub(r"[^\w\s]", "", text).strip().lower() not in SHORT_REPLIES:
            return ""
    text = re.sub(r"\s+", " ", text).strip()
    return text


def frame_rms(samples: np.ndarray, frame_len: int) -> np.ndarray:
    num_frames = len(samples) // frame_len
    frames = np.nan_to_num(samples[: num_frames * frame_len]).reshape(num_frames, frame_len)
    # std rather than plain RMS, so a mic's constant DC offset doesn't read as sound
    return np.std(frames, axis=1)


def detect_speech_turns(samples: np.ndarray, sr: int, frame_ms: int = FRAME_MS, **options) -> List[Tuple[float, float]]:
    if len(samples) == 0 or sr <= 0:
        return []
    frame_len = max(1, int(sr * frame_ms / 1000))
    return turns_from_rms(frame_rms(samples, frame_len), frame_len / sr, len(samples) / sr, **options)


def turns_from_rms(
    rms: np.ndarray,
    frame_sec: float,
    total_sec: float,
    min_peak_rms: float = 0.003,
    min_speech_sec: float = 0.24,
    pause_split_sec: float = 1.25,
    max_turn_sec: float = 22.0,
    pad_sec: float = 0.22,
) -> List[Tuple[float, float]]:
    """
    Adaptive energy-based speech turn splitter over per-frame RMS levels:
    - Skips silent recordings cleanly (under min_speech_sec of audio reaches min_peak_rms)
    - Anchors threshold between p10 (noise floor) and p95 (speech peak) so both quiet
      laptop mics and loud system audio split accurately on natural pauses
    - Splits uninterrupted monologues (> max_turn_sec) at their quietest dip
    """
    num_frames = len(rms)
    if num_frames == 0:
        return []

    min_speech_frames = max(1, int(round(min_speech_sec / frame_sec)))

    # Level of the loudest min_speech_sec. Whole-file percentiles alone would discard someone
    # who speaks for only a minute of an hour-long meeting.
    k = min(num_frames, min_speech_frames)
    loudest = float(np.partition(rms, num_frames - k)[num_frames - k])
    if max(float(np.percentile(rms, 98)), loudest) < min_peak_rms:
        return []

    p10 = float(np.percentile(rms, 10))
    p95 = float(np.percentile(rms, 95))

    if p10 > p95 * 0.30 and p95 < loudest * 0.25:
        # p95 is still room noise: rare speech over a steady noise floor
        thresh = max(0.0025, min(0.018, p95 + 0.14 * (loudest - p95)), p95 * 1.2)
    elif p10 > p95 * 0.30:
        # Continuous speech clip with very little silence — keep everything active
        thresh = min(p10 * 0.85, 0.004)
    else:
        thresh = max(0.0025, min(0.018, p10 + 0.14 * (p95 - p10), p95 * 0.35))

    active = rms >= thresh
    if not np.any(active):
        return []

    pause_frames = max(1, int(round(pause_split_sec / frame_sec)))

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
    min_tail = max(1, int(round(2.0 / frame_sec)))

    for s_idx, e_idx in raw_spans:
        # Pad only the outer edges: padding a cut would transcribe the words around it twice
        st = max(0.0, s_idx * frame_sec - pad_sec)
        while e_idx - s_idx > max_frames:
            # Quietest dip (smoothed over ~150ms) between 6s and max_turn_sec into the span
            search_lo = s_idx + target_min_split
            search_hi = min(e_idx - min_tail, s_idx + max_frames)
            if search_lo >= search_hi:
                mid = s_idx + max_frames
            else:
                window = np.pad(rms[search_lo:search_hi], 2, mode="edge")
                mid = search_lo + int(np.argmin(np.convolve(window, np.ones(5) / 5.0, mode="valid")))
            cut = mid * frame_sec
            turns.append((st, cut))
            st = cut
            s_idx = mid
        turns.append((st, min(total_sec, e_idx * frame_sec + pad_sec)))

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


def room_labels(
    probs: np.ndarray,
    frame_sec: float,
    speech: List[Tuple[float, float]],
    sure: float = 0.4,
    faint: float = 0.12,
) -> np.ndarray:
    """
    Who holds the floor in each frame, or -1. One person at a time: transcribing both sides of an
    overlap would write the same words down twice. People far from the mic score low, so where
    there is audible speech a faint match still counts.
    """
    if len(probs) == 0:
        return np.zeros(0, dtype=int)
    best = np.argmax(probs, axis=1)
    top = probs[np.arange(len(probs)), best]
    audible = np.zeros(len(probs), dtype=bool)
    for st, en in speech:
        audible[int(st / frame_sec) : int(en / frame_sec) + 1] = True
    # Someone never clearly heard is more likely noise than one more person
    heard = (probs > sure).sum(axis=0) * frame_sec >= 1.0
    keep = ((top > sure) | (audible & (top > faint))) & heard[best]
    return np.where(keep, best, -1)


def turns_from_labels(
    labels: np.ndarray,
    frame_sec: float,
    min_turn_sec: float = 0.3,
    interjection_sec: float = 0.45,
    pause_split_sec: float = 1.25,
    max_turn_sec: float = 22.0,
    pad_sec: float = 0.15,
) -> List[Tuple[int, float, float]]:
    """Speaker turns (speaker, start, end) in time order, never overlapping."""
    runs: List[List[int]] = []
    edges = np.flatnonzero(np.diff(labels)) + 1
    for st, en in zip(np.r_[0, edges], np.r_[edges, len(labels)]):
        if en > st and labels[st] >= 0:
            runs.append([int(labels[st]), int(st), int(en)])

    pause = pause_split_sec / frame_sec

    def join(items: List[List[int]]) -> List[List[int]]:
        out: List[List[int]] = []
        for run in items:
            if out and out[-1][0] == run[0] and run[1] - out[-1][2] <= pause:
                out[-1][2] = run[2]
            else:
                out.append(list(run))
        return out

    # Join first, so a word broken up by flicker is not dropped piece by piece
    runs = join(runs)
    kept: List[List[int]] = []
    for i, run in enumerate(runs):
        length = (run[2] - run[1]) * frame_sec
        inside = 0 < i < len(runs) - 1 and runs[i - 1][0] == runs[i + 1][0]
        if length < (interjection_sec if inside else min_turn_sec):
            continue
        kept.append(run)
    runs = join(kept)

    turns: List[Tuple[int, float, float]] = []
    limit = int(max_turn_sec / frame_sec)
    for i, (who, st, en) in enumerate(runs):
        # Neighbours share the gap between them, so no sound is transcribed twice
        lo = (runs[i - 1][2] + st) // 2 if i else 0
        hi = (en + runs[i + 1][1]) // 2 if i + 1 < len(runs) else len(labels)
        pad = int(pad_sec / frame_sec)
        st, en = max(lo, st - pad), min(hi, en + pad)
        while en - st > limit:
            # Cut in the longest pause late in the window, or at the limit if there is none
            window = labels[st + limit // 3 : st + limit] == who
            gaps = np.flatnonzero(np.diff(np.r_[1, window.astype(int), 1]))
            cut = st + limit
            if len(gaps):
                pairs = gaps.reshape(-1, 2)
                a, b = pairs[int(np.argmax(pairs[:, 1] - pairs[:, 0]))]
                cut = st + limit // 3 + int(a + b) // 2
            turns.append((who, st * frame_sec, cut * frame_sec))
            st = cut
        turns.append((who, st * frame_sec, en * frame_sec))
    return turns


def find_room_turns(wav_path: str, model_path: str) -> List[Tuple[str, float, float]]:
    """Speaker turns of a single-mic room recording, named person-1, person-2… by first arrival."""
    from mlx_audio.vad import load as load_vad

    with sf.SoundFile(wav_path) as wav:
        speech = scan_turns(wav)
        if not speech:
            return []
        wav.seek(0)
        model = load_vad(model_path)
        total = max(1, len(wav))
        done = 0

        def blocks():
            nonlocal done
            while True:
                data = wav.read(wav.samplerate * 30, dtype="float32", always_2d=True)
                if len(data) == 0:
                    return
                done += len(data)
                yield np.nan_to_num(to_mono(data))
                emit_event({"type": "progress", "speaker": "room", "pct": int(done / total * 100)})

        probs = [np.array(r.speaker_probs) for r in model.generate_stream(blocks(), wav.samplerate)]
    del model
    release_gpu_cache()
    if not probs:
        return []

    frame_sec = 0.01
    turns = turns_from_labels(room_labels(np.concatenate(probs), frame_sec, speech), frame_sec)
    order: dict = {}
    for who, _, _ in turns:
        order.setdefault(who, f"person-{len(order) + 1}")
    return [(order[who], st, en) for who, st, en in turns]


def to_mono(data: np.ndarray) -> np.ndarray:
    return data[:, 0] if data.shape[1] == 1 else np.mean(data, axis=1)


def scan_turns(wav: sf.SoundFile) -> List[Tuple[float, float]]:
    """Reads a minute at a time so hours-long meetings never sit in memory whole."""
    sr = wav.samplerate
    frame_len = max(1, int(sr * FRAME_MS / 1000))
    levels: List[np.ndarray] = []
    total = 0
    while True:
        data = wav.read(frame_len * 2000, dtype="float32", always_2d=True)
        if len(data) == 0:
            break
        total += len(data)
        levels.append(frame_rms(to_mono(data), frame_len))
    if not levels:
        return []
    return turns_from_rms(np.concatenate(levels), frame_len / sr, total / sr)


def release_gpu_cache() -> None:
    try:
        import mlx.core as mx

        mx.clear_cache()
    except Exception:
        pass


def generate_text(model, chunk_path: str, kwargs: dict) -> str:
    try:
        res = model.generate(chunk_path, **kwargs)
    except TypeError:
        if not kwargs:
            raise
        # Fallback if a specific mlx-audio version doesn't accept language kwarg
        res = model.generate(chunk_path)
    return res.text if hasattr(res, "text") else str(res)


def transcribe_stem(
    model,
    wav_path: str,
    speaker: str,
    language: str,
    tmp_dir: str,
    room_turns: Optional[List[Tuple[str, float, float]]] = None,
) -> List[dict]:
    if os.path.getsize(wav_path) == 0:
        return []
    try:
        wav = sf.SoundFile(wav_path)
    except Exception as err:
        raise RuntimeError(f"Could not read the {speaker} audio: {err}") from err
    with wav:
        return transcribe_wav(model, wav, speaker, language, tmp_dir, room_turns)


def transcribe_wav(
    model,
    wav: sf.SoundFile,
    speaker: str,
    language: str,
    tmp_dir: str,
    room_turns: Optional[List[Tuple[str, float, float]]] = None,
) -> List[dict]:
    """`speaker` names the stem in progress events; each room turn carries its own speaker."""
    sr = wav.samplerate
    turns = room_turns if room_turns is not None else [(speaker, st, en) for st, en in scan_turns(wav)]
    if not turns:
        return []

    segments: List[dict] = []
    total = len(turns)
    failed = 0
    last_error = None
    kwargs = {}
    if language == "en":
        kwargs["language"] = "English"
    elif language == "hi":
        kwargs["language"] = "Hindi"

    for idx, (who, st, en) in enumerate(turns):
        wav.seek(int(round(st * sr)))
        chunk = to_mono(wav.read(int(round((en - st) * sr)), dtype="float32", always_2d=True))

        chunk_path = os.path.join(tmp_dir, f"{speaker}_{idx:04d}.wav")
        sf.write(chunk_path, chunk, sr, subtype="PCM_16")

        text = ""
        for attempt in (1, 2):
            try:
                text = clean_rumble_text(generate_text(model, chunk_path, kwargs), duration_sec=(en - st))
                break
            except Exception as err:
                print(f"{speaker} turn at {st:.1f}s failed (attempt {attempt}): {err}", file=sys.stderr)
                if attempt == 2:
                    failed += 1
                    last_error = err
        os.remove(chunk_path)
        release_gpu_cache()

        if text:
            segments.append(
                {
                    "id": str(uuid.uuid4()),
                    "speaker": who,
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

    # One bad turn shouldn't cost the meeting, but a transcript with big holes must not look complete
    if failed == total or failed > max(1, total // 10):
        raise RuntimeError(f"{failed} of {total} {speaker} turns failed to transcribe: {last_error}")

    return segments


def main() -> int:
    parser = argparse.ArgumentParser(description="Rumble-2-Flash MLX transcriber for Oatmeal")
    parser.add_argument("--mic", help="Path to 16kHz mono mic WAV")
    parser.add_argument("--system", help="Path to 16kHz mono system WAV")
    parser.add_argument("--language", default="hinglish", choices=["hinglish", "en", "hi"])
    parser.add_argument("--model", default=MODEL_ID)
    parser.add_argument("--speaker-model", help="Folder of the speaker model; the mic then holds a whole room")
    parser.add_argument("--speakers-only", action="store_true", help="Write the room's speaker turns and stop")
    parser.add_argument("--out", required=True, help="Output JSON path")
    args = parser.parse_args()

    isolate_event_stream()
    # Exit through the normal path on terminate so the temp audio is deleted
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))

    for path in (args.mic, args.system):
        if path and not os.path.exists(path):
            raise RuntimeError(f"Audio file is missing: {path}")

    room_turns = None
    if args.speaker_model and args.mic:
        emit_event({"type": "status", "stage": "finding-speakers", "detail": "Working out who is speaking…"})
        room_turns = find_room_turns(args.mic, args.speaker_model)
    if args.speakers_only:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(
                {"turns": [{"speaker": w, "startSec": round(a, 3), "endSec": round(b, 3)} for w, a, b in room_turns or []]},
                f,
            )
        emit_event({"type": "done"})
        return 0

    emit_event({"type": "status", "stage": "loading", "detail": "Loading Rumble-2-Flash (Metal GPU)…"})

    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    from mlx_audio.stt import load

    model = load(args.model)

    mic_segments: List[dict] = []
    sys_segments: List[dict] = []

    with tempfile.TemporaryDirectory(prefix="oatmeal-rumble-") as tmp_dir:
        if args.mic:
            emit_event(
                {
                    "type": "status",
                    "stage": "transcribing-mic",
                    "detail": "Transcribing the room…"
                    if room_turns is not None
                    else "Transcribing your voice (You) with Rumble-2-Flash…",
                }
            )
            mic_segments = transcribe_stem(model, args.mic, "you", args.language, tmp_dir, room_turns)

        if args.system:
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
    try:
        raise SystemExit(main())
    except Exception as err:
        traceback.print_exc()
        # The app shows only the end of stderr, so finish with the reason
        print(f"\n{type(err).__name__}: {str(err)[:200]}", file=sys.stderr, flush=True)
        raise SystemExit(1)
