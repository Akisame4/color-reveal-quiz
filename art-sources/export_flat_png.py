"""Rasterize the authored flag vectors while keeping their RGB palette exact."""
import io
import json
import subprocess
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ART = ROOT / "art-sources"
ASSETS = ROOT / "dist" / "assets"
CANDIDATES = json.loads((ROOT / "dist" / "candidates.json").read_text())

for candidate in CANDIDATES:
    if candidate.get("category") != "flag" or "palette" not in candidate:
        continue
    source = ART / f"{candidate['id']}.svg"
    result = subprocess.run(
        ["inkscape", str(source), "--export-type=png",
         "--export-filename=-"],
        capture_output=True, check=True,
    )
    image = Image.open(io.BytesIO(result.stdout)).convert("RGBA")
    palette = [tuple(bytes.fromhex(item[0][1:])) for item in candidate["palette"]]
    pixels = image.load()
    for y in range(image.height):
        for x in range(image.width):
            r, g, b, a = pixels[x, y]
            if a:
                nearest = min(palette, key=lambda color:
                              (color[0]-r)**2 + (color[1]-g)**2 + (color[2]-b)**2)
                pixels[x, y] = (*nearest, a)
    target = ASSETS / f"{candidate['id']}.png"
    image.save(target, optimize=True)
    print(f"{target.name}: {image.width}×{image.height}, {len(palette)} RGB colors")
