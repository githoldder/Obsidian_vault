import math
import os
import subprocess
import numpy as np
from PIL import Image, ImageDraw, ImageFont

W, H = 1080, 1920
FPS = 30

BG = (11, 15, 23)
PANEL = (20, 27, 41)
PANEL_LIGHT = (30, 41, 59)
CYAN = (0, 245, 212)
CORAL = (255, 94, 91)
AMBER = (255, 190, 11)
PURPLE = (155, 93, 229)
WHITE = (244, 247, 251)
MUTED = (148, 163, 184)
GRID = (26, 35, 52)

FONT_BOLD_PATH = "/System/Library/Fonts/Hiragino Sans GB.ttc"
FONT_FALLBACK = "/System/Library/Fonts/STHeiti Medium.ttc"


def load_font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont:
    idx = 2 if bold else 0
    for path, i in [(FONT_BOLD_PATH, idx), (FONT_BOLD_PATH, 0), (FONT_FALLBACK, 0)]:
        try:
            return ImageFont.truetype(path, size, index=i)
        except Exception:
            continue
    return ImageFont.load_default()


FONTS = {
    "badge": load_font(28, True),
    "h1": load_font(62, True),
    "h2": load_font(44, True),
    "h3": load_font(34, True),
    "body": load_font(30, False),
    "small": load_font(25, False),
    "code": load_font(28, True),
    "big_num": load_font(112, True),
    "caption": load_font(46, True),
}


def ease_out(x: float) -> float:
    x = max(0.0, min(1.0, x))
    return 1.0 - (1.0 - x) ** 3


def _build_base_canvas() -> Image.Image:
    y = np.linspace(0, 1, H)[:, None]
    x = np.linspace(0, 1, W)[None, :]
    r = np.full((H, W), BG[0], dtype=np.float32)
    g = np.full((H, W), BG[1], dtype=np.float32)
    b = np.full((H, W), BG[2], dtype=np.float32)

    d1 = np.sqrt((x - 0.18) ** 2 + (y - 0.16) ** 2)
    glow1 = np.exp(-d1 * 4.5)
    r += glow1 * 0
    g += glow1 * 55
    b += glow1 * 62

    d2 = np.sqrt((x - 0.85) ** 2 + (y - 0.72) ** 2)
    glow2 = np.exp(-d2 * 4.0)
    r += glow2 * 38
    g += glow2 * 22
    b += glow2 * 68

    arr = np.stack([r, g, b], axis=-1).clip(0, 255).astype(np.uint8)
    img = Image.fromarray(arr, mode="RGB")
    draw = ImageDraw.Draw(img)
    for gx in range(0, W, 72):
        draw.line([(gx, 0), (gx, H)], fill=GRID, width=1)
    for gy in range(0, H, 72):
        draw.line([(0, gy), (W, gy)], fill=GRID, width=1)
    return img


BASE_BG = _build_base_canvas()


def _draw_centered_text(draw: ImageDraw.ImageDraw, text: str, y: int, font, fill, cx: int = W // 2):
    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    draw.text((cx - tw // 2, y), text, font=font, fill=fill)


def _draw_header(draw: ImageDraw.ImageDraw, tag: str, badge: str, headline: str, progress: float, accent):
    draw.rounded_rectangle([64, 72, W - 64, 134], radius=16, fill=PANEL, outline=PANEL_LIGHT, width=2)
    draw.ellipse([92, 95, 110, 113], fill=accent)
    draw.text((126, 89), tag, font=FONTS["small"], fill=MUTED)
    bar_x0, bar_x1 = 680, W - 96
    draw.rounded_rectangle([bar_x0, 99, bar_x1, 109], radius=5, fill=PANEL_LIGHT)
    fill_w = int((bar_x1 - bar_x0) * max(0.02, min(1.0, progress)))
    draw.rounded_rectangle([bar_x0, 99, bar_x0 + fill_w, 109], radius=5, fill=accent)

    bbox = draw.textbbox((0, 0), badge, font=FONTS["badge"])
    bw = bbox[2] - bbox[0] + 44
    bx0 = (W - bw) // 2
    draw.rounded_rectangle([bx0, 182, bx0 + bw, 234], radius=26, fill=(22, 34, 48), outline=accent, width=2)
    _draw_centered_text(draw, badge, 193, FONTS["badge"], accent)

    _draw_centered_text(draw, headline, 268, FONTS["h1"], WHITE)


def _draw_caption(draw: ImageDraw.ImageDraw, text: str, highlights: list[str], accent):
    if not text:
        return
    box_y0, box_y1 = 1525, 1715
    draw.rounded_rectangle([54, box_y0, W - 54, box_y1], radius=28, fill=(14, 20, 32), outline=PANEL_LIGHT, width=2)
    if len(text) > 15:
        mid = (len(text) + 1) // 2
        for sep in ["，", "、", "：", "；"]:
            pos = text.find(sep)
            if 4 <= pos <= len(text) - 4:
                mid = pos + 1
                break
        lines = [text[:mid], text[mid:]]
    else:
        lines = [text]
    start_y = box_y0 + (box_y1 - box_y0 - len(lines) * 62) // 2 + 4
    for idx, line in enumerate(lines[:2]):
        y = start_y + idx * 64
        has_hl = any(w in line for w in highlights)
        color = accent if has_hl else WHITE
        _draw_centered_text(draw, line, y, FONTS["caption"], color)


def _render_scene_crash(draw: ImageDraw.ImageDraw, p: float, t: float):
    todos = [
        ("回复18条未读工作消息", "已逾期 2天"),
        ("整理本周学习笔记与复盘", "进度 10%"),
        ("背完今天200个英语单词", "已推迟 4次"),
        ("写完下周项目架构方案", "严重阻塞"),
        ("研究AI工具与副业变现", "卡死中..."),
    ]
    for i, (title, status) in enumerate(todos):
        appear = ease_out((p - i * 0.08) / 0.25)
        if appear <= 0:
            continue
        shake = int(math.sin(t * 28 + i) * 5) if p > 0.55 else 0
        y0 = 420 + i * 138 + int((1 - appear) * 50)
        x0 = 84 + shake
        x1 = W - 84 + shake
        draw.rounded_rectangle([x0, y0, x1, y0 + 112], radius=22, fill=PANEL, outline=CORAL if i >= 2 else PANEL_LIGHT, width=2)
        draw.rounded_rectangle([x0 + 26, y0 + 36, x0 + 66, y0 + 76], radius=10, outline=CORAL, width=3)
        draw.text((x0 + 92, y0 + 36), title, font=FONTS["h3"], fill=WHITE)
        draw.rounded_rectangle([x1 - 210, y0 + 34, x1 - 24, y0 + 78], radius=14, fill=(65, 22, 28))
        draw.text((x1 - 190, y0 + 42), status, font=FONTS["small"], fill=CORAL)

    if p > 0.48:
        mp = ease_out((p - 0.48) / 0.22)
        cy = 1240 + int((1 - mp) * 60)
        pulse = 1 if int(t * 6) % 2 == 0 else 0
        draw.rounded_rectangle([96, cy, W - 96, cy + 205], radius=26, fill=(45, 14, 20), outline=CORAL, width=4 if pulse else 2)
        _draw_centered_text(draw, "ERROR: LIFE_SYSTEM_CRASH", cy + 34, FONTS["h2"], CORAL)
        _draw_centered_text(draw, "CPU 占用 99%  |  任务队列死锁  |  进度卡死 12%", cy + 104, FONTS["body"], WHITE)
        draw.rounded_rectangle([156, cy + 158, W - 156, cy + 178], radius=10, fill=(80, 26, 32))
        draw.rounded_rectangle([156, cy + 158, 156 + int((W - 312) * 0.12), cy + 178], radius=10, fill=CORAL)


def _render_scene_compare(draw: ImageDraw.ImageDraw, p: float, t: float):
    a1 = ease_out(p / 0.35)
    y_top = 430 + int((1 - a1) * 50)
    draw.rounded_rectangle([84, y_top, W - 84, y_top + 410], radius=30, fill=(36, 18, 24), outline=CORAL, width=3)
    draw.text((130, y_top + 42), "× 传统记事本模式", font=FONTS["h2"], fill=CORAL)
    bad_items = ["• 所有杂事堆在一张长列表里", "• 大脑单线程硬扛，随时被打断", "• 一旦完不成，瞬间陷入自责内耗"]
    for i, b in enumerate(bad_items):
        draw.text((130, y_top + 130 + i * 74), b, font=FONTS["h3"], fill=WHITE)

    a2 = ease_out((p - 0.32) / 0.38)
    if a2 > 0:
        y_bot = 920 + int((1 - a2) * 60)
        draw.rounded_rectangle([84, y_bot, W - 84, y_bot + 470], radius=30, fill=(14, 34, 38), outline=CYAN, width=3)
        draw.text((130, y_bot + 42), "● 程序员防崩溃生活架构", font=FONTS["h2"], fill=CYAN)
        good_items = [
            "01  读写分离（PARA） → 大脑零过载",
            "02  消息队列（GTD）  → 每日仅跑3任务",
            "03  脚本 + AI Agent → 接管重复劳动",
        ]
        for i, g in enumerate(good_items):
            draw.rounded_rectangle([126, y_bot + 132 + i * 98, W - 126, y_bot + 206 + i * 98], radius=16, fill=PANEL, outline=PANEL_LIGHT, width=2)
            draw.text((156, y_bot + 150 + i * 98), g, font=FONTS["h3"], fill=WHITE)


def _render_scene_para(draw: ImageDraw.ImageDraw, p: float, t: float):
    draw.rounded_rectangle([180, 415, W - 180, 565], radius=28, fill=PANEL, outline=CYAN, width=3)
    _draw_centered_text(draw, "BRAIN RAM（仅运行当前项目）", 450, FONTS["h3"], CYAN)
    _draw_centered_text(draw, "算力释放 +80%  |  零冗余记忆", 502, FONTS["small"], MUTED)

    nodes = [
        ("00-Projects", "正在冲刺的项目", "高频读取 / 核心行动", CYAN),
        ("01-Areas", "长期维护的领域", "健康 / 成长 / 财务", PURPLE),
        ("02-Resources", "按需调用的资料", "书籍 / SOP / 灵感", AMBER),
        ("03-Archives", "已完成历史归档", "冷存储 / 随时可检索", MUTED),
    ]
    positions = [(84, 700), (564, 700), (84, 1080), (564, 1080)]
    for i, ((code, title, desc, col), (x0, y0)) in enumerate(zip(nodes, positions)):
        ap = ease_out((p - 0.12 - i * 0.15) / 0.25)
        if ap <= 0:
            continue
        cx = x0 + 216
        mid_y = 632 if i < 2 else 1040
        if i < 2:
            draw.line([(W // 2, 565), (W // 2, mid_y), (cx, mid_y), (cx, y0)], fill=col, width=3)
        else:
            side_x = 46 if i == 2 else W - 46
            draw.line([(W // 2, 565), (W // 2, 608), (side_x, 608), (side_x, y0 + 150), (x0 if i == 2 else x0 + 432, y0 + 150)], fill=col, width=3)
    for i, ((code, title, desc, col), (x0, y0)) in enumerate(zip(nodes, positions)):
        ap = ease_out((p - 0.12 - i * 0.15) / 0.25)
        if ap <= 0:
            continue
        oy = int((1 - ap) * 40)
        draw.rounded_rectangle([x0, y0 + oy, x0 + 432, y0 + 310 + oy], radius=28, fill=PANEL, outline=col, width=3)
        draw.text((x0 + 32, y0 + 34 + oy), code, font=FONTS["h3"], fill=col)
        draw.text((x0 + 32, y0 + 112 + oy), title, font=FONTS["h2"], fill=WHITE)
        draw.text((x0 + 32, y0 + 206 + oy), desc, font=FONTS["small"], fill=MUTED)


def _render_scene_queue(draw: ImageDraw.ImageDraw, p: float, t: float):
    raw_tasks = ["突发灵感", "临时杂事", "群聊消息", "待查资料", "账单提醒"]
    draw.text((88, 410), "杂乱输入流（禁止直接打断大脑）", font=FONTS["body"], fill=CORAL)
    for i, rt in enumerate(raw_tasks):
        offset = int(((t * 140 + i * 210) % 940))
        x = 70 + offset
        if x < W - 210:
            draw.rounded_rectangle([x, 470, x + 175, 534], radius=18, fill=(52, 22, 28), outline=CORAL, width=2)
            _draw_centered_text(draw, rt, 486, FONTS["small"], WHITE, cx=x + 87)

    draw.line([(W // 2, 545), (W // 2, 650)], fill=AMBER, width=4)
    draw.rounded_rectangle([110, 650, W - 110, 840], radius=30, fill=(38, 30, 14), outline=AMBER, width=3)
    _draw_centered_text(draw, "INBOX 缓冲收集箱（Message Queue）", 690, FONTS["h2"], AMBER)
    _draw_centered_text(draw, "先记录、后处理 · 零上下文切换成本", 760, FONTS["body"], WHITE)

    draw.line([(W // 2, 840), (W // 2, 945)], fill=CYAN, width=4)
    draw.text((88, 955), "今日仅出队 TOP 3 核心任务：", font=FONTS["h3"], fill=CYAN)
    top3 = [
        "TASK 01  完成 EP01 首期视频渲染发布",
        "TASK 02  上架 Obsidian 效率模板引流品",
        "TASK 03  深度复盘与明日队列排期",
    ]
    for i, item in enumerate(top3):
        ap = ease_out((p - 0.35 - i * 0.14) / 0.25)
        if ap <= 0:
            continue
        y0 = 1025 + i * 135 + int((1 - ap) * 40)
        draw.rounded_rectangle([84, y0, W - 84, y0 + 108], radius=22, fill=(14, 34, 38), outline=CYAN, width=2)
        draw.ellipse([116, y0 + 34, 156, y0 + 74], fill=CYAN)
        draw.text((124, y0 + 38), "OK", font=FONTS["small"], fill=BG)
        draw.text((184, y0 + 36), item, font=FONTS["h3"], fill=WHITE)


def _render_scene_sop(draw: ImageDraw.ImageDraw, p: float, t: float):
    draw.rounded_rectangle([74, 415, W - 74, 1020], radius=28, fill=(13, 17, 26), outline=PANEL_LIGHT, width=3)
    draw.rounded_rectangle([74, 415, W - 74, 480], radius=28, fill=PANEL)
    for idx, col in enumerate([CORAL, AMBER, CYAN]):
        draw.ellipse([108 + idx * 34, 437, 128 + idx * 34, 457], fill=col)
    draw.text((230, 434), "life-os-agent — zsh", font=FONTS["small"], fill=MUTED)

    logs = [
        ("$ load --workflows ./sop_32_pack", WHITE),
        ("[OK] 32 套学习/写作/复盘 SOP 已挂载", CYAN),
        ("$ agent run --task=daily_automate", WHITE),
        ("[OK] AI 智能体已接管资料检索与初稿", CYAN),
        ("[OK] 视频动效与多平台分发管线就绪", PURPLE),
        ("[DONE] 重复耗时 -82% | 专注决策 +300%", AMBER),
    ]
    visible = max(1, int(p * (len(logs) + 1.5)))
    for i, (line, col) in enumerate(logs[:visible]):
        draw.text((112, 524 + i * 76), line, font=FONTS["code"], fill=col)

    gp = ease_out((p - 0.35) / 0.55)
    mult = 1.0 + 9.0 * gp
    draw.rounded_rectangle([74, 1075, W - 74, 1435], radius=30, fill=PANEL, outline=CYAN, width=3)
    _draw_centered_text(draw, "个人系统杠杆倍率", 1118, FONTS["h3"], MUTED)
    _draw_centered_text(draw, f"{mult:.1f}x", 1178, FONTS["big_num"], CYAN)
    draw.rounded_rectangle([140, 1345, W - 140, 1375], radius=15, fill=PANEL_LIGHT)
    fw = int((W - 280) * max(0.08, gp))
    draw.rounded_rectangle([140, 1345, 140 + fw, 1375], radius=15, fill=CYAN)


def _render_scene_healthy(draw: ImageDraw.ImageDraw, p: float, t: float):
    ap = ease_out(p / 0.45)
    cx, cy, r = W // 2, 660, 210
    draw.ellipse([cx - r, cy - r, cx + r, cy + r], outline=PANEL_LIGHT, width=22)
    end_angle = -90 + int(355 * ap)
    draw.arc([cx - r, cy - r, cx + r, cy + r], start=-90, end=end_angle, fill=CYAN, width=22)
    _draw_centered_text(draw, f"{80 + 19.8 * ap:.1f}%", cy - 70, FONTS["big_num"], CYAN)
    _draw_centered_text(draw, "SYSTEM HEALTHY", cy + 68, FONTS["h3"], WHITE)

    cards = [
        "01  读写分离（PARA）  清空大脑内存",
        "02  消息队列（GTD）   每日仅跑3任务",
        "03  自动化 SOP + AI   接管重复劳动",
    ]
    for i, c in enumerate(cards):
        y0 = 935 + i * 114
        draw.rounded_rectangle([92, y0, W - 92, y0 + 92], radius=20, fill=PANEL, outline=PANEL_LIGHT, width=2)
        draw.text((134, y0 + 27), c, font=FONTS["h3"], fill=WHITE)

    pulse = int(math.sin(t * 6) * 4)
    draw.rounded_rectangle([92 - pulse, 1315, W - 92 + pulse, 1445], radius=32, fill=CYAN)
    _draw_centered_text(draw, "评论区扣「系统」领取同款生活架构模板", 1358, FONTS["h2"], BG)


RENDERERS = {
    "crash": (_render_scene_crash, CORAL),
    "compare": (_render_scene_compare, CYAN),
    "para": (_render_scene_para, CYAN),
    "queue": (_render_scene_queue, AMBER),
    "sop": (_render_scene_sop, PURPLE),
    "healthy": (_render_scene_healthy, CYAN),
}


def render_xhs_cards(cfg: dict, out_dir: str) -> list[str]:
    cw, ch = 1080, 1440
    cards_spec = [
        (
            "xhs_card_1_cover.png",
            "SYS.ARCH // LIFE_OS",
            "废掉普通待办清单！",
            "程序员的 3 层「生活防崩溃系统」",
            ["× 记事本堆任务 → CPU 99% 焦虑躺平", "● 读写分离 + 消息队列 + AI 自动化", "→ 左滑看完整架构图（附自用模板）"],
            CORAL,
        ),
        (
            "xhs_card_2_para.png",
            "LAYER 01 // READ-WRITE SPLIT",
            "第一层：读写分离（PARA）",
            "脑子用来计算，不是用来存杂事",
            ["00-Projects：只放当下正在跑的核心项目", "01-Areas：健康/学习/财务长期领域", "02-Resources：资料库 & 32套SOP按需调用", "03-Archives：冷归档，彻底消除信息过载"],
            CYAN,
        ),
        (
            "xhs_card_3_queue.png",
            "LAYER 02 // MESSAGE QUEUE",
            "第二层：消息队列（GTD）",
            "防止大脑并发阻塞的缓冲池",
            ["1. 灵感/杂事统一丢进 Inbox 收集箱", "2. 严禁随时打断当前深度工作流", "3. 每天只出队 TOP 3 核心必做任务", "4. 睡前3分钟清空队列，明天轻装上阵"],
            AMBER,
        ),
        (
            "xhs_card_4_sop_cta.png",
            "LAYER 03 // AI AUTOMATION",
            "第三层：把高频动作写成脚本",
            "用系统托底，而不是靠意志力硬扛",
            ["• 学习/复盘/写作全部沉淀为标准 SOP", "• 用 AI Agent 接管资料整理与重复劳动", "• 精力 100% 留给高价值判断与决策", "→ 评论区扣「系统」获取同款架构清单"],
            PURPLE,
        ),
    ]
    paths = []
    for fname, badge, h1, sub, bullets, accent in cards_spec:
        img = BASE_BG.crop((0, 0, cw, ch)).copy()
        draw = ImageDraw.Draw(img)
        draw.rounded_rectangle([64, 72, cw - 64, ch - 72], radius=40, outline=accent, width=4)
        draw.rounded_rectangle([110, 130, 580, 192], radius=24, fill=PANEL, outline=accent, width=2)
        draw.text((140, 146), badge, font=FONTS["badge"], fill=accent)
        draw.text((110, 250), h1, font=FONTS["h1"], fill=WHITE)
        draw.text((110, 345), sub, font=FONTS["h2"], fill=accent)
        draw.line([(110, 430), (cw - 110, 430)], fill=PANEL_LIGHT, width=3)
        for i, b in enumerate(bullets):
            y0 = 490 + i * 190
            draw.rounded_rectangle([110, y0, cw - 110, y0 + 148], radius=24, fill=PANEL, outline=PANEL_LIGHT, width=2)
            draw.text((150, y0 + 52), b, font=FONTS["h3"], fill=WHITE)
        draw.text((110, ch - 140), "关注我 · 用工程师思维 + AI 重构高效生活", font=FONTS["small"], fill=MUTED)
        p = os.path.join(out_dir, fname)
        img.save(p)
        paths.append(p)
    return paths


def render_mp4(cfg: dict, audio_info: dict, base_dir: str) -> str:
    out_dir = os.path.join(base_dir, cfg["output_dir"])
    out_mp4 = os.path.join(out_dir, f"{cfg['episode_id']}_{cfg['title']}_9x16.mp4")
    total_dur = audio_info["total_duration"]
    total_frames = int(math.ceil(total_dur * FPS))
    timeline = audio_info["timeline"]

    cmd = [
        "ffmpeg",
        "-y",
        "-f",
        "rawvideo",
        "-vcodec",
        "rawvideo",
        "-s",
        f"{W}x{H}",
        "-pix_fmt",
        "rgb24",
        "-r",
        str(FPS),
        "-i",
        "-",
        "-i",
        audio_info["master_audio"],
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "copy",
        "-shortest",
        "-movflags",
        "+faststart",
        out_mp4,
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    preview_path = os.path.join(out_dir, f"{cfg['episode_id']}_preview_frame.png")
    preview_saved = False

    for fidx in range(total_frames):
        t = fidx / FPS
        cur = timeline[-1]
        for item in timeline:
            if item["start"] <= t < item["end"]:
                cur = item
                break
        sc = cur["scene"]
        local_p = max(0.0, min(1.0, (t - cur["start"]) / max(cur["duration"], 0.01)))
        cap_text = ""
        for cap in cur["captions"]:
            if cap["start"] <= t <= cap["end"]:
                cap_text = cap["text"]
                break

        img = BASE_BG.copy()
        draw = ImageDraw.Draw(img)
        fn, accent = RENDERERS.get(sc["type"], (_render_scene_healthy, CYAN))
        _draw_header(draw, cfg["subtitle_tag"], sc["badge"], sc["headline"], t / max(total_dur, 0.01), accent)
        fn(draw, local_p, t)
        _draw_caption(draw, cap_text, sc.get("highlight_words", []), accent)

        if not preview_saved and sc["type"] == "para" and local_p > 0.72:
            img.save(preview_path)
            preview_saved = True

        proc.stdin.write(img.tobytes())

    proc.stdin.close()
    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(f"FFmpeg exited with code {ret}")
    return out_mp4
