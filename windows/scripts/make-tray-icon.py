"""Build the monochrome tray mark from original vector faces at each DPI."""
from pathlib import Path
from PIL import Image, ImageDraw

assets = Path(__file__).resolve().parents[1] / 'assets'
sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]


def render(size):
    # The outer silver lip and black rim keep the silhouette visible on both taskbars.
    scale = 16
    side = 32 * scale
    image = Image.new('RGBA', (side, side))
    pen = ImageDraw.Draw(image)
    def path(points):
        return [(round(x * scale), round(y * scale)) for x, y in points]

    def edge(points, value, width):
        if points[0] == points[-1]:
            points = points + [points[1]]
        pen.line(path(points), (value, value, value), round(width * scale), joint='curve')

    def face(points, stops):
        mask = Image.new('L', image.size)
        ImageDraw.Draw(mask).polygon(path(points), 255)
        ramp = Image.new('L', (1, side))
        for (a, u), (b, v) in zip(stops, stops[1:]):
            for y in range(a * scale, b * scale):
                ramp.putpixel((0, y), round(u + (v - u) * (y / scale - a) / (b - a)))
        image.paste(ramp.resize(image.size).convert('RGBA'), mask=mask)

    outline = [(15, 2), (17, 2), (28.5, 8), (29.5, 9.5), (29.5, 22),
               (28.5, 23.6), (17, 30), (15, 30), (3.5, 23.6), (2.5, 22),
               (2.5, 9.5), (3.5, 8), (15, 2)]
    small = size <= 24
    edge(outline, 245, 3.8 if small else 3)
    face(outline, [(0, 255), (6, 249), (16, 155), (32, 100)])
    face([(2.5, 9), (16, 16), (16, 30), (3, 23), (2.5, 22)],
         [(0, 20), (10, 73), (18, 34), (30, 7), (32, 7)])
    face([(16, 16), (29.5, 9), (29.5, 22), (29, 23), (16, 30)],
         [(0, 240), (9, 239), (17, 175), (25, 99), (32, 60)])
    if not small:
        edge([(3.6, 9), (16, 15.4), (28.4, 9)], 255, 1.3)
        edge([(17, 16), (17, 29)], 219, 0.9)
        edge([(4, 8.7), (15.5, 3), (17, 3), (28, 8.7)], 255, 1)
    edge([(2.5, 9), (16, 16), (29.5, 9)], 18, 1.9 if small else 1.25)
    edge([(16, 16), (16, 30)], 14, 1.6 if small else 1.25)
    edge(outline, 15, 1.8 if small else 1.4)
    # A white T cut into the dark face, following its perspective.
    pen.polygon(path([(4.6, 12.7), (14, 17.6), (14, 20.7), (10.9, 19.1),
                      (10.9, 25.3), (7.6, 23.6), (7.6, 17.4), (4.6, 15.8)]), 'white')
    return image.resize((size, size), Image.Resampling.LANCZOS)


if __name__ == '__main__':
    marks = {size: render(size) for size in sizes}
    marks[128].save(assets / 'tray.png')
    marks[256].save(assets / 'tray.ico', sizes=[(n, n) for n in sizes],
                    append_images=list(marks.values()))
