"""
PWA 用のアイコンを assets/ の元画像から書き出す。

元画像は Figma のファイル「OneAlarm アプリアイコン」から書き出した 1024x1024 の PNG で、3枚ある。
- assets/icon.png: フレーム icon-1024。時計が一辺の82%を占める
- assets/icon-maskable.png: フレーム icon-maskable-1024。maskable 用に時計を66%に縮めてある
- assets/icon-transparent.png: フレーム icon-transparent-1024。背景が透明で、時計を大きく置いてある。
  ブラウザのタブや、ページの中に出すアイコンに使う

ホーム画面のアイコンは白地のものを使う。iOS は透明な部分を黒で塗るため。

デザインを変えたら Figma で3枚を書き出して差し替え、次を実行して public/ を作り直す。

    python3 scripts/generate-icons.py

Pillow が必要。入っていなければ pip3 install pillow で入れる。
"""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
OUT = ROOT / "public"

# 角を丸めるときの拡大率。角の輪郭のギザギザを抑えるため、大きく描いてから縮小する
SS = 4


def render(source: Image.Image, size: int, corner: float) -> Image.Image:
    """
    size: 書き出す一辺のピクセル数
    corner: 角丸の半径を一辺に対する割合で指定する。0 なら角を丸めない
    """
    img = source.copy()
    if corner > 0:
        big = img.width * SS
        alpha = Image.new("L", (big, big), 0)
        ImageDraw.Draw(alpha).rounded_rectangle(
            [0, 0, big - 1, big - 1], radius=round(big * corner), fill=255
        )
        img.putalpha(alpha.resize(img.size, Image.BOX))

    # 面積平均で縮小する。LANCZOS は輪郭の内外に薄い縞が出て、小さいアイコンで粗く見える
    return img.resize((size, size), Image.BOX)


TARGETS = [
    # 一般の PWA アイコン。角丸の外は透明にする
    ("pwa-192x192.png", "icon.png", 192, 0.22),
    ("pwa-512x512.png", "icon.png", 512, 0.22),
    # maskable は端が円や角丸で切られる。図形が中心の直径80%の円に収まる元画像を使う
    ("maskable-icon-512x512.png", "icon-maskable.png", 512, 0),
    # iOS は自前で角を丸めるため、角丸なしの正方形を渡す
    ("apple-touch-icon-180x180.png", "icon.png", 180, 0),
    # ブラウザのタブに出すアイコン
    ("favicon.png", "icon-transparent.png", 64, 0),
    # ページの中に出すアイコン。onealarm-doc の LP とドキュメントでも使う
    ("icon-transparent-512x512.png", "icon-transparent.png", 512, 0),
]


def main() -> None:
    sources = {}
    for name, source, size, corner in TARGETS:
        if source not in sources:
            sources[source] = Image.open(ASSETS / source).convert("RGBA")
        img = render(sources[source], size, corner)
        # 透明な部分がなければ RGB で保存して容量を抑える
        if img.getchannel("A").getextrema()[0] == 255:
            img = img.convert("RGB")
        img.save(OUT / name, optimize=True)
        print(f"generated public/{name}")


if __name__ == "__main__":
    main()
