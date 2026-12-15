#!/usr/bin/env python3
"""android/scripts/generate-icons.py

client/public/icon-maskable-512.png (সলিড ব্যাকগ্রাউন্ড + সাদা ছবি) থেকে অ্যাপের লঞ্চার আইকন বানায়:
  - mipmap-*dpi/ic_launcher.png             (Android 7.x-এর জন্য পুরো-বর্গ আইকন)
  - drawable-*dpi/ic_launcher_foreground.png (Android 8+ অ্যাডাপ্টিভ আইকনের সামনের স্তর, ৮০% মাপে —
                                              যাতে যেকোনো মাস্ক-আকারে কোনো অংশ কাটা না পড়ে)
  - values/colors.xml                        (ব্যাকগ্রাউন্ডের রং, ছবির কোণ থেকে নেওয়া)
প্রজেক্টের রুট থেকে চালান:  python3 android/scripts/generate-icons.py   (Pillow লাগে: pip install pillow)
"""
import os
from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
SOURCE = os.path.join(ROOT, "client", "public", "icon-maskable-512.png")
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")

LEGACY = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
ADAPTIVE = {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}
FOREGROUND_SCALE = 0.8

art = Image.open(SOURCE).convert("RGBA")
bg = art.getpixel((4, 4))[:3]
if bg[0] >= 255:
    raise SystemExit("আইকনের ব্যাকগ্রাউন্ড সাদা হলে এই স্ক্রিপ্ট কাজ করে না")

# সামনের স্তর: ব্যাকগ্রাউন্ড থেকে যত দূরের পিক্সেল তত অস্বচ্ছ সাদা
foreground = Image.new("RGBA", art.size)
src, dst = art.load(), foreground.load()
for y in range(art.size[1]):
    for x in range(art.size[0]):
        t = max(0.0, min(1.0, (src[x, y][0] - bg[0]) / (255 - bg[0])))
        dst[x, y] = (255, 255, 255, int(round(t * 255)))

for density, size in LEGACY.items():
    folder = os.path.join(RES, f"mipmap-{density}")
    os.makedirs(folder, exist_ok=True)
    art.resize((size, size), Image.LANCZOS).save(os.path.join(folder, "ic_launcher.png"))

for density, size in ADAPTIVE.items():
    folder = os.path.join(RES, f"drawable-{density}")
    os.makedirs(folder, exist_ok=True)
    inner = int(round(size * FOREGROUND_SCALE))
    small = foreground.resize((inner, inner), Image.LANCZOS)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.paste(small, ((size - inner) // 2, (size - inner) // 2), small)
    canvas.save(os.path.join(folder, "ic_launcher_foreground.png"))

os.makedirs(os.path.join(RES, "values"), exist_ok=True)
with open(os.path.join(RES, "values", "colors.xml"), "w", encoding="utf-8") as f:
    f.write(
        '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
        "    <!-- আইকনের ব্যাকগ্রাউন্ড (client/public/icon-maskable-512.png-এর রং) -->\n"
        f'    <color name="ic_launcher_background">#{bg[0]:02X}{bg[1]:02X}{bg[2]:02X}</color>\n</resources>\n'
    )
print("আইকন তৈরি হয়েছে, ব্যাকগ্রাউন্ড", "#%02X%02X%02X" % bg)
