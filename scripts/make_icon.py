from pathlib import Path
import math
import struct
import zlib


def chunk(kind, data):
    body = kind + data
    return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))


def render(size):
    rows = bytearray()
    for row in range(size):
        rows.append(0)
        for column in range(size):
            horizontal = (column + 0.5) / size - 0.5
            vertical = (row + 0.5) / size - 0.5
            radius = math.hypot(horizontal, vertical)
            wave = 0.09 * math.sin(horizontal * 11)
            if abs(vertical - wave) < 0.058 and abs(horizontal) < 0.32:
                color = (216, 248, 167, 255)
            elif radius < 0.45:
                color = (20, 63, 67, 255)
            else:
                color = (0, 0, 0, 0)
            rows.extend(color)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


if __name__ == "__main__":
    destination = Path(__file__).resolve().parents[1] / "src-tauri" / "icons" / "icon.ico"
    destination.parent.mkdir(parents=True, exist_ok=True)
    image = render(64)
    destination.write_bytes(struct.pack("<HHHBBBBHHII", 0, 1, 1, 64, 64, 0, 0, 1, 32, len(image), 22) + image)
