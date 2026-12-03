"""重排自编题卡。需要 Pillow 和思源黑体或 Noto CJK；日常回放直接读随附的图片。"""
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

root = Path(__file__).resolve().parent
font_path = sys.argv[1] if len(sys.argv) > 1 else "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
for card in json.loads((root / "photos.json").read_text()):
    canvas = Image.new("L", (800, 290), "white")
    pen = ImageDraw.Draw(canvas)
    for index, line in enumerate(card["lines"]):
        font = ImageFont.truetype(font_path, size=34 if index == 0 else 28, index=2)
        pen.text((40, 24 + index * 62), line, fill="black", font=font)
    canvas.save(root / (card["id"] + ".jpg"), quality=88, optimize=True)
