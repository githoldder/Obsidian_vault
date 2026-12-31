import json
import os
import subprocess
import sys


def main():
    base_dir = os.path.dirname(os.path.abspath(__file__))
    cfg_path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(base_dir, "ep01_config.json")
    with open(cfg_path, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    tmp_dir = os.path.join(base_dir, cfg["output_dir"], "tmp_audio")
    os.makedirs(tmp_dir, exist_ok=True)
    voice = cfg.get("voice", "Tingting")
    rate = str(cfg.get("speech_rate", 225))

    for sc in cfg["scenes"]:
        if sc.get("audio_file"):
            continue
        out_aiff = os.path.join(tmp_dir, f"{sc['id']}.aiff")
        subprocess.run(["say", "-v", voice, "-r", rate, "-o", out_aiff, sc["narration"]], check=True)
        size_kb = os.path.getsize(out_aiff) / 1024.0
        print(f"TTS {sc['id']}: {size_kb:.1f} KB")


if __name__ == "__main__":
    main()
