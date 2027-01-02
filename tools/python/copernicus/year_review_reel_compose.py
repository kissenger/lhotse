"""Joins the Reel's opening clip, the dissolve and the chart frames into the finished video.

Run after year_review_reel.py (whose output folder this reads), on a machine with ffmpeg and
the original clip. The clip is only read, never changed.

    python tools/python/copernicus/year_review_reel_compose.py --render /tmp/reel \
        --clip "D:/Videos/20260626 Spidercrabs Newquay/GX011568.MP4" --start 4.0 --crop-x 1914 --pan-x 2147 \
        --video reel-v5.mp4 --cover cover-v5.png

Every frame gets the same question and footer layers, so they never move between the clip
and the chart. Over the clip: a light navy fade behind the question, a darker one behind the
footer, and a soft shadow under the question. The clip then deepens smoothly to navy while the
chart fades up through it, the clip playing on underneath; only the shadow fades, never the
question or footer. The clip's own sound plays first, fading out slowly, then silence to the end.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

SOUND_SECONDS = 4.3     # the clip's sound fades out slowly from 2.8 s to 4.3 s
SOUND_FADE_START = 2.8
PAN = (1.2, 1.9)        # seconds into the clip: the crop slides across while the water blurs the picture
PEAK_DB = -3.5        # keep the loudest point below about -3 dB
CROP_WIDTH = 1680


def hex_rgb(value: str) -> np.ndarray:
    value = value.lstrip("#")
    return np.array([int(value[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float32) / 255


def load_layer(path: Path) -> np.ndarray:
    return np.asarray(Image.open(path).convert("RGBA"), dtype=np.float32) / 255


def over(base: np.ndarray, layer: np.ndarray, alpha: float = 1.0) -> np.ndarray:
    if alpha <= 0:
        return base
    a = layer[..., 3:4] * alpha
    return base * (1 - a) + layer[..., :3] * a


def smoothstep(t: float) -> float:
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)


class Composer:
    def __init__(self, render: Path, clip: Path, start: float, crop_x: int, pan_x: int) -> None:
        self.render = render
        self.t = json.loads((render / "timeline.json").read_text())
        self.w, self.h = self.t["width"], self.t["height"]
        self.navy = hex_rgb(self.t["background"])
        layers = render / "layers"
        self.question = load_layer(layers / "question.png")
        self.question_cover = load_layer(layers / "question-cover.png")
        self.footer = load_layer(layers / "footer.png")
        self.footer2 = load_layer(layers / "footer-line2.png")
        self.footer2_red = load_layer(layers / "footer-line2-red.png")
        self.clip_path, self.start, self.crop_x, self.pan_x = clip, start, crop_x, pan_x
        y = np.arange(self.h, dtype=np.float32)[:, None, None]
        # A light navy fade behind the question (40% at the top, gone by y = 520) and a darker one
        # behind the footer (nothing at y = 1230, 80% from y = 1400).
        self.top_fade = 0.4 * np.clip(1 - y / 520, 0, 1)
        self.footer_fade = 0.8 * np.clip((y - 1230) / 170, 0, 1)

    def shadow(self, layer: np.ndarray) -> np.ndarray:
        """A soft dark shadow under a text layer, for reading it over sky and water."""
        alpha = Image.fromarray((layer[..., 3] * 255).astype(np.uint8))
        alpha = alpha.transform(alpha.size, Image.AFFINE, (1, 0, 0, 0, 1, -4)).filter(ImageFilter.GaussianBlur(9))
        out = np.zeros_like(layer)
        out[..., :3] = hex_rgb("#08131d")
        out[..., 3] = np.asarray(alpha, dtype=np.float32) / 255 * 0.7
        return out

    def clip_frames(self, frames_needed: int | None = None) -> list[np.ndarray]:
        frames_needed = frames_needed or self.t["clip_end"]
        seconds = frames_needed / self.t["fps"]
        # The crop's left edge eases from crop_x to pan_x across PAN (t counts from the cut's start).
        p = f"clip((t-{PAN[0]})/{PAN[1] - PAN[0]},0,1)"
        x = f"{self.crop_x}+{self.pan_x - self.crop_x}*{p}*{p}*(3-2*{p})"
        vf = (f"fps={self.t['fps']},crop=w={CROP_WIDTH}:h=ih:x='{x}':y=0,"
              f"scale={self.w}:{self.h}:flags=lanczos:in_color_matrix=bt709:in_range=pc:out_range=pc,format=rgb24")
        raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(self.start), "-t", str(seconds + 0.2),
                              "-i", str(self.clip_path), "-vf", vf, "-frames:v", str(frames_needed),
                              "-f", "rawvideo", "-"], check=True, capture_output=True).stdout
        size = self.w * self.h * 3
        frames = [np.frombuffer(raw[i:i + size], dtype=np.uint8).reshape(self.h, self.w, 3).astype(np.float32) / 255
                  for i in range(0, len(raw) - size + 1, size)]
        if len(frames) < frames_needed:
            raise SystemExit(f"Only {len(frames)} of {frames_needed} clip frames could be read")
        return frames

    def dress_clip(self, frame: np.ndarray, question_shadow: np.ndarray, footer: bool = True,
                   shadow_alpha: float = 1.0) -> np.ndarray:
        out = frame * (1 - self.top_fade) + self.navy * self.top_fade
        if footer:
            out = out * (1 - self.footer_fade) + self.navy * self.footer_fade
        return over(out, question_shadow, shadow_alpha)

    def chart(self, frame: int) -> np.ndarray:
        return np.asarray(Image.open(self.render / "chart" / f"{frame:04d}.png").convert("RGB"), dtype=np.float32) / 255

    def frames(self):
        fps, fade = self.t["fps"], self.t["fade"]
        clips = self.clip_frames()
        shadow = self.shadow(self.question)
        (d0, d1), (c0, c1) = self.t["deepen"], self.t["chart_in"]
        for frame in range(self.t["total"]):
            chart_in = smoothstep((frame - c0) / (c1 - c0))
            if frame < self.t["clip_end"]:
                # The clip deepens to navy, with a gentle start and finish, and its shadow goes with it.
                deepen = smoothstep((frame - d0) / (d1 - d0))
                picture = self.dress_clip(clips[frame], shadow, shadow_alpha=1 - max(deepen, chart_in))
                picture = picture * (1 - deepen) + self.navy * deepen
                if chart_in > 0:
                    picture = picture * (1 - chart_in) + self.chart(frame) * chart_in
            else:
                picture = self.chart(frame)
            q_end = self.t["question_end"]
            picture = over(picture, self.question, smoothstep((q_end - frame) / fade))
            picture = over(picture, self.footer)
            red = smoothstep((frame - self.t["footer_red_start"]) / fade)
            picture = over(picture, self.footer2, 1 - red)
            picture = over(picture, self.footer2_red, red)
            yield frame, (np.clip(picture, 0, 1) * 255 + 0.5).astype(np.uint8)

    def cover(self, path: Path) -> None:
        first = self.clip_frames(1)[0]
        picture = self.dress_clip(first, self.shadow(self.question_cover), footer=False)
        picture = over(picture, self.question_cover)
        Image.fromarray((np.clip(picture, 0, 1) * 255 + 0.5).astype(np.uint8)).save(path)

    def sound(self, path: Path) -> None:
        """The clip's sound, fading out, then silence to the end; turned down if its peak is above PEAK_DB."""
        total = self.t["total"] / self.t["fps"]
        fade = f"afade=t=out:st={SOUND_FADE_START}:d={SOUND_SECONDS - SOUND_FADE_START}"
        probe = subprocess.run(["ffmpeg", "-hide_banner", "-ss", str(self.start), "-t", str(SOUND_SECONDS),
                                "-i", str(self.clip_path), "-vn", "-af", f"{fade},volumedetect", "-f", "null", "-"],
                               capture_output=True, text=True).stderr
        peak = float(re.search(r"max_volume: (-?[\d.]+) dB", probe).group(1))
        gain = min(0.0, PEAK_DB - peak)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(self.start), "-t", str(SOUND_SECONDS),
                        "-i", str(self.clip_path), "-vn",
                        "-af", f"{fade},volume={gain:.2f}dB,apad=whole_dur={total}", "-ar", "48000", "-ac", "2",
                        "-t", str(total), str(path)], check=True)
        print(f"Sound: clip peak {peak:.1f} dB, gain {gain:.1f} dB")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--render", type=Path, required=True, help="year_review_reel.py's output folder")
    parser.add_argument("--clip", type=Path, required=True)
    parser.add_argument("--start", type=float, required=True, help="where the clip's cut starts, in seconds")
    parser.add_argument("--crop-x", type=int, required=True, help="left edge of the 1680 px wide crop at the start")
    parser.add_argument("--pan-x", type=int, help="left edge the crop slides to during PAN (default: no slide)")
    parser.add_argument("--video", type=Path, required=True)
    parser.add_argument("--cover", type=Path, required=True)
    args = parser.parse_args()
    for path in (args.video, args.cover):
        if path.exists():
            raise SystemExit(f"{path} exists: choose a new name rather than overwrite it")

    composer = Composer(args.render, args.clip, args.start, args.crop_x,
                        args.crop_x if args.pan_x is None else args.pan_x)
    composer.cover(args.cover)
    with tempfile.TemporaryDirectory() as tmp:
        sound = Path(tmp) / "sound.wav"
        composer.sound(sound)
        t = composer.t
        encoder = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{t['width']}x{t['height']}",
             "-r", str(t["fps"]), "-i", "-", "-i", str(sound), "-map", "0:v", "-map", "1:a",
             "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
             "-c:v", "libx264", "-preset", "slow", "-crf", "17",
             "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
             "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
             "-t", str(t["total"] / t["fps"]), "-movflags", "+faststart", str(args.video)],
            stdin=subprocess.PIPE)
        for frame, pixels in composer.frames():
            encoder.stdin.write(pixels.tobytes())
        encoder.stdin.close()
        if encoder.wait() != 0:
            raise SystemExit("ffmpeg failed to encode the video")
    print(f"Wrote {args.video} and {args.cover}")


if __name__ == "__main__":
    main()
