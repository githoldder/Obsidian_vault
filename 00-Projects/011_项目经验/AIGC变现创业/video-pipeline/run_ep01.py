import json
import os
import sys
from audio_engine import build_audio_and_timeline
from render_video import render_mp4, render_xhs_cards


def main():
    base_dir = os.path.dirname(os.path.abspath(__file__))
    cfg_path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(base_dir, "ep01_config.json")
    with open(cfg_path, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    out_dir = os.path.join(base_dir, cfg["output_dir"])
    os.makedirs(out_dir, exist_ok=True)

    print("[1/3] Generating audio tracks, BGM/SFX mix & SRT subtitles...")
    audio_info = build_audio_and_timeline(cfg, base_dir)
    print(f"      Duration: {audio_info['total_duration']:.2f}s | SRT: {audio_info['srt_path']}")

    print("[2/3] Rendering 1080x1920 30fps Vibe motion-graphics MP4...")
    mp4_path = render_mp4(cfg, audio_info, base_dir)
    print(f"      MP4 ready: {mp4_path}")

    print("[3/3] Exporting 4 Xiaohongshu 3:4 carousel cards...")
    cards = render_xhs_cards(cfg, out_dir)
    for c in cards:
        print(f"      Card ready: {c}")

    print("\nALL DONE.")


if __name__ == "__main__":
    main()
