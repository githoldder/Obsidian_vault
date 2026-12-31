import json
import os
import subprocess
import wave
import numpy as np

SR = 44100


def _write_wav(path: str, samples: np.ndarray, sr: int = SR) -> None:
    clipped = np.clip(samples, -1.0, 1.0)
    pcm = (clipped * 32767.0).astype(np.int16)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


def _probe_duration(path: str) -> float:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            path,
        ]
    ).decode().strip()
    return float(out)


def _generate_tts(text: str, out_wav: str, voice: str, rate: int) -> float:
    tmp_aiff = out_wav.replace(".wav", ".aiff")
    if not (os.path.exists(tmp_aiff) and os.path.getsize(tmp_aiff) > 10000):
        subprocess.run(["say", "-v", voice, "-r", str(rate), "-o", tmp_aiff, text], check=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            tmp_aiff,
            "-af",
            "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_silence=0.08:start_threshold=-45dB,areverse,apad=pad_dur=0.35",
            "-ar",
            str(SR),
            "-ac",
            "1",
            out_wav,
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=True,
    )
    return _probe_duration(out_wav)


def _prepare_custom_audio(src_path: str, out_wav: str) -> float:
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            src_path,
            "-af",
            "loudnorm=I=-16:TP=-1.5:LRA=11,apad=pad_dur=0.30",
            "-ar",
            str(SR),
            "-ac",
            "1",
            out_wav,
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=True,
    )
    return _probe_duration(out_wav)


def _synth_sfx(kind: str, sr: int = SR) -> np.ndarray:
    if kind == "alert":
        t = np.linspace(0, 0.35, int(sr * 0.35), endpoint=False)
        sig = 0.25 * np.sin(2 * np.pi * 880 * t) * np.exp(-8 * t)
        sig += 0.20 * np.sin(2 * np.pi * 660 * t) * np.exp(-5 * np.maximum(t - 0.12, 0)) * (t >= 0.12)
        return sig
    if kind == "swoosh":
        t = np.linspace(0, 0.30, int(sr * 0.30), endpoint=False)
        freq = np.linspace(220, 740, len(t))
        phase = 2 * np.pi * np.cumsum(freq) / sr
        env = np.sin(np.pi * t / 0.30) ** 2
        return 0.18 * np.sin(phase) * env
    if kind == "success":
        t = np.linspace(0, 0.55, int(sr * 0.55), endpoint=False)
        notes = [(523.25, 0.0), (659.25, 0.09), (783.99, 0.18), (1046.5, 0.27)]
        sig = np.zeros_like(t)
        for f, start in notes:
            mask = t >= start
            dt = np.maximum(t - start, 0)
            sig += mask * 0.18 * np.sin(2 * np.pi * f * dt) * np.exp(-7 * dt)
        return sig
    t = np.linspace(0, 0.28, int(sr * 0.28), endpoint=False)
    sig = 0.20 * np.sin(2 * np.pi * 784 * t) * np.exp(-10 * t)
    sig += 0.15 * np.sin(2 * np.pi * 1174.66 * np.maximum(t - 0.06, 0)) * np.exp(-9 * np.maximum(t - 0.06, 0)) * (t >= 0.06)
    return sig


def _synth_ambient_bgm(total_dur: float, sr: int = SR) -> np.ndarray:
    n = int(total_dur * sr)
    t = np.linspace(0, total_dur, n, endpoint=False)
    chord_freqs = [130.81, 164.81, 196.00, 246.94, 293.66]
    pad = np.zeros(n, dtype=np.float64)
    for i, f in enumerate(chord_freqs):
        lfo = 0.5 + 0.5 * np.sin(2 * np.pi * (0.12 + 0.03 * i) * t + i)
        pad += (0.018 / (i * 0.35 + 1)) * lfo * np.sin(2 * np.pi * f * t)
    bpm = 112.0
    beat_sec = 60.0 / bpm
    beat_pos = (t % beat_sec) / beat_sec
    pulse = np.exp(-14.0 * beat_pos) * np.sin(2 * np.pi * 65.41 * t) * 0.035
    hihat_pos = (t % (beat_sec / 2.0)) / (beat_sec / 2.0)
    rng = np.random.default_rng(42)
    hihat = np.exp(-45.0 * hihat_pos) * rng.normal(0, 0.004, n)
    bgm = pad + pulse + hihat
    fade_in = np.minimum(t / 1.2, 1.0)
    fade_out = np.minimum(np.maximum((total_dur - t) / 1.5, 0.0), 1.0)
    return bgm * fade_in * fade_out


def _fmt_srt_time(sec: float) -> str:
    ms = int(round(sec * 1000))
    h = ms // 3600000
    m = (ms % 3600000) // 60000
    s = (ms % 60000) // 1000
    r = ms % 1000
    return f"{h:02d}:{m:02d}:{s:02d},{r:03d}"


def build_audio_and_timeline(cfg: dict, base_dir: str) -> dict:
    out_dir = os.path.join(base_dir, cfg["output_dir"])
    tmp_dir = os.path.join(out_dir, "tmp_audio")
    os.makedirs(tmp_dir, exist_ok=True)

    timeline = []
    voice_wavs = []
    cursor = 0.0
    srt_lines = []
    srt_idx = 1

    for sc in cfg["scenes"]:
        wav_path = os.path.join(tmp_dir, f"{sc['id']}.wav")
        if sc.get("audio_file"):
            src = sc["audio_file"]
            if not os.path.isabs(src):
                src = os.path.join(base_dir, src)
            dur = _prepare_custom_audio(src, wav_path)
        else:
            dur = _generate_tts(sc["narration"], wav_path, cfg.get("voice", "Tingting"), cfg.get("speech_rate", 225))

        start = cursor
        end = cursor + dur
        caps = sc.get("captions", [sc["narration"]])
        total_chars = sum(len(c) for c in caps) or 1
        cap_cursor = start
        cap_segments = []
        for c in caps:
            c_dur = dur * (len(c) / total_chars)
            c_end = min(end, cap_cursor + c_dur)
            cap_segments.append({"text": c, "start": cap_cursor, "end": c_end})
            srt_lines.append(f"{srt_idx}\n{_fmt_srt_time(cap_cursor)} --> {_fmt_srt_time(c_end)}\n{c}\n")
            srt_idx += 1
            cap_cursor = c_end

        timeline.append(
            {
                "scene": sc,
                "start": start,
                "end": end,
                "duration": dur,
                "captions": cap_segments,
            }
        )
        voice_wavs.append(wav_path)
        cursor = end

    total_dur = cursor + 0.4
    concat_txt = os.path.join(tmp_dir, "concat.txt")
    with open(concat_txt, "w", encoding="utf-8") as f:
        for wp in voice_wavs:
            f.write(f"file '{wp}'\n")

    voice_full = os.path.join(tmp_dir, "voice_full.wav")
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            concat_txt,
            "-af",
            "apad=pad_dur=0.4,loudnorm=I=-15:TP=-1.5:LRA=9",
            "-ar",
            str(SR),
            "-ac",
            "1",
            voice_full,
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=True,
    )

    bgm_arr = _synth_ambient_bgm(total_dur, SR)
    for item in timeline:
        sfx_arr = _synth_sfx(item["scene"].get("sfx", "chime"), SR)
        idx = int(item["start"] * SR)
        end_idx = min(len(bgm_arr), idx + len(sfx_arr))
        if end_idx > idx:
            bgm_arr[idx:end_idx] += sfx_arr[: end_idx - idx]

    bgm_wav = os.path.join(tmp_dir, "bgm_sfx.wav")
    _write_wav(bgm_wav, bgm_arr, SR)

    master_audio = os.path.join(out_dir, f"{cfg['episode_id']}_master_audio.m4a")
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            voice_full,
            "-i",
            bgm_wav,
            "-filter_complex",
            "[0:a]volume=1.15[v];[1:a]volume=0.85[b];[v][b]amix=inputs=2:duration=first:dropout_transition=2,alimiter=limit=0.95[out]",
            "-map",
            "[out]",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            master_audio,
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=True,
    )

    srt_path = os.path.join(out_dir, f"{cfg['episode_id']}_字幕.srt")
    with open(srt_path, "w", encoding="utf-8") as f:
        f.write("\n".join(srt_lines))

    return {
        "total_duration": total_dur,
        "timeline": timeline,
        "master_audio": master_audio,
        "srt_path": srt_path,
    }
