"""Encode a numbered PNG sequence into a web-ready H.264 MP4.

Usage:  python scripts/blender/encode_film.py <frames_dir> <out.mp4> [fps]

Needs `pip install imageio-ffmpeg` (it bundles an ffmpeg binary). Output is yuv420p with the moov atom up
front, so it streams in browsers without a full download.
"""
import subprocess
import sys
from pathlib import Path

import imageio_ffmpeg


def encode(frames_dir: Path, out: Path, fps: int) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    command = [
        imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-framerate", str(fps),
        "-i", str(frames_dir / "f_%04d.png"),
        "-c:v", "libx264", "-preset", "slow", "-crf", "23", "-pix_fmt", "yuv420p",
        "-movflags", "+faststart", "-an", str(out),
    ]
    subprocess.run(command, check=True)


if __name__ == "__main__":
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    encode(Path(sys.argv[1]), Path(sys.argv[2]), int(sys.argv[3]) if len(sys.argv) > 3 else 24)
