#!/usr/bin/env python3
"""
Generate Android mipmap launcher icons & iOS AppIcon.appiconset from 未来Ai's master 1024x1024 icon.
Run after `npx cap add android` and/or `npx cap add ios`.
"""
import json
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT.parent / 'packages/experimental/weilai/assets/app-icon-1024.png'

if not SRC.exists():
    raise FileNotFoundError(f'Master icon not found: {SRC}')

src = Image.open(SRC).convert('RGBA')

# Android mipmap sizes
ANDROID_RES = ROOT / 'android/app/src/main/res'
if ANDROID_RES.exists():
    legacy = {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}
    fg_sizes = {'mdpi': 108, 'hdpi': 162, 'xhdpi': 216, 'xxhdpi': 324, 'xxxhdpi': 432}

    for density, sz in legacy.items():
        d = ANDROID_RES / f'mipmap-{density}'
        d.mkdir(parents=True, exist_ok=True)
        sq = src.resize((sz, sz), Image.Resampling.LANCZOS)
        sq.save(d / 'ic_launcher.png')

        # Round icon
        mask = Image.new('L', (sz * 4, sz * 4), 0)
        ImageDraw.Draw(mask).ellipse([0, 0, sz * 4 - 1, sz * 4 - 1], fill=255)
        round_im = sq.copy()
        round_im.putalpha(mask.resize((sz, sz), Image.Resampling.LANCZOS))
        round_im.save(d / 'ic_launcher_round.png')

        # Adaptive foreground (with 66% safe zone on deep indigo bg)
        fsz = fg_sizes[density]
        fg = Image.new('RGBA', (fsz, fsz), (11, 6, 59, 255))
        inner = int(fsz * 0.72)
        off = (fsz - inner) // 2
        fg.paste(src.resize((inner, inner), Image.Resampling.LANCZOS), (off, off))
        fg.save(d / 'ic_launcher_foreground.png')
    print(f'Synced Android icons into {ANDROID_RES}')
else:
    print('Skipped Android icons (run `npm run cap:add:android` first)')

# iOS AppIcon.appiconset
IOS_ICONSET = ROOT / 'ios/App/App/Assets.xcassets/AppIcon.appiconset'
if IOS_ICONSET.exists():
    ios_1024 = src.convert('RGB').resize((1024, 1024), Image.Resampling.LANCZOS)
    ios_1024.save(IOS_ICONSET / 'AppIcon-512@2x.png')
    contents = {
        'images': [
            {
                'filename': 'AppIcon-512@2x.png',
                'idiom': 'universal',
                'platform': 'ios',
                'size': '1024x1024',
            }
        ],
        'info': {'author': 'weilai-ai', 'version': 1},
    }
    (IOS_ICONSET / 'Contents.json').write_text(json.dumps(contents, indent=2), encoding='utf-8')
    print(f'Synced iOS AppIcon into {IOS_ICONSET}')
else:
    print('Skipped iOS icons (run `npm run cap:add:ios` first)')
