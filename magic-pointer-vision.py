#!/usr/bin/env python3
"""Local Glint inference. stdout is exclusively the JSON-lines protocol."""

import argparse
import glob
import hashlib
import json
import math
import os
from pathlib import Path
import stat
import struct
import sys
import tempfile
import threading
import time
import urllib.request
import zlib


MODELS = (
    ("mobile_sam_image_encoder.onnx",
     "https://huggingface.co/Acly/MobileSAM/resolve/main/mobile_sam_image_encoder.onnx",
     "580f5fb648ea1062c0aabc26217aed56921985f03f0cbbd852bba81d760cc749", 28157093),
    ("sam_mask_decoder_single.onnx",
     "https://huggingface.co/Acly/MobileSAM/resolve/main/sam_mask_decoder_single.onnx",
     "93915fc7c993ab9d59ab8c9ccd3bce37f7509c81ab4150a74abd4d2abbd8570d", 16501323),
    ("ch_PP-OCRv4_det_infer.onnx",
     "https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx",
     "d2a7720d45a54257208b1e13e36a8479894cb74155a5efe29462512d42f49da9", 4745517),
)


CLASSIFIER_MODEL = (
    "clip-vit-base-patch32_vision_int8.onnx",
    "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/vision_model_int8.onnx",
    "0ab0c1b3ace708e539633af1744d5a95247fe4e14d3e08ff197ef82a6cb9bd93", 88648877,
)


def gpu_compile_properties(device):
    """Extra GPU compile properties for hybrid CPUs whose low-power cores have no L3 cache.

    OpenVINO 2026.4's GPU plugin segfaults in IStreamsExecutor::Config::update_executor_config
    when it compiles with more than one thread while the process may only use such cores, which
    intel_lpmd causes at low load on Intel Wildcat Lake (cpuset 2-5). Measured with
    `taskset -c 2-5`: default, 4 and 2 threads crash 5/5; one thread 0/5. Compile with one
    thread on such machines (later loads come from CACHE_DIR); elsewhere change nothing.
    """
    if not str(device).upper().startswith("GPU"):
        return {}
    cpus = glob.glob("/sys/devices/system/cpu/cpu[0-9]*")
    with_l3 = glob.glob("/sys/devices/system/cpu/cpu[0-9]*/cache/index3")
    return {"COMPILATION_NUM_THREADS": 1} if with_l3 and len(with_l3) < len(cpus) else {}


# OpenVINO never deletes a compiled blob: a model, device or OpenVINO change leaves the old one behind.
CACHE_UNUSED_SECONDS = 14 * 24 * 3600


def prune_cache(cache):
    # relatime refreshes the access time of a blob read at least once a day, so every blob
    # this helper compiled from or wrote stays; blobs not read for 14 days go.
    unused = time.time() - CACHE_UNUSED_SECONDS
    for path in cache.iterdir():
        try:
            info = path.lstat()
            if stat.S_ISREG(info.st_mode) and max(info.st_atime, info.st_mtime) < unused:
                path.unlink()
        except OSError:
            continue


def model_path(model):
    # Tests can use predownloaded models; never download into an override directory.
    override = os.environ.get("ANDROMEDA_VISION_MODELS")
    directory = Path(override) if override else Path(os.environ.get(
        "XDG_DATA_HOME", Path.home() / ".local/share")) / "andromeda/models"
    directory.mkdir(parents=True, exist_ok=True)
    name, url, digest, size = model
    path = directory / name
    if not path.exists():
        if override:
            raise RuntimeError(f"Missing test model: {name}")
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(dir=directory, prefix=f".{name}.",
                                             delete=False) as output:
                temporary = Path(output.name)
                sha = hashlib.sha256()
                received = 0
                with urllib.request.urlopen(url, timeout=60) as response:
                    while chunk := response.read(1024 * 1024):
                        received += len(chunk)
                        if received > size:
                            raise RuntimeError(f"Model size mismatch: {name}")
                        sha.update(chunk)
                        output.write(chunk)
                if received != size or sha.hexdigest() != digest:
                    raise RuntimeError(f"Model SHA-256 mismatch: {name}")
            temporary.replace(path)
        finally:
            if temporary:
                temporary.unlink(missing_ok=True)
    # Also verify existing files, including models supplied by tests.
    if path.stat().st_size != size or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise RuntimeError(f"Model SHA-256 mismatch: {name}")
    return path


def model_paths():
    return [model_path(model) for model in MODELS]


def read_png(path):
    try:
        from PIL import Image
    except ImportError:
        pass
    else:
        with Image.open(path) as image:
            return np.asarray(image.convert("RGB"))
    # GNOME's noninterlaced 8-bit PNGs also work without Pillow or python-gobject.
    data = Path(path).read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("Capture must be a PNG")
    offset, compressed, palette = 8, bytearray(), None
    while offset < len(data):
        length = struct.unpack_from(">I", data, offset)[0]
        kind, payload = data[offset + 4:offset + 8], data[offset + 8:offset + 8 + length]
        offset += length + 12
        if kind == b"IHDR":
            width, height, depth, color, _, _, interlace = struct.unpack(">IIBBBBB", payload)
        elif kind == b"IDAT":
            compressed.extend(payload)
        elif kind == b"PLTE":
            palette = np.frombuffer(payload, np.uint8).reshape(-1, 3)
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(color)
    if depth != 8 or interlace or not channels:
        raise ValueError("Install Pillow to read this PNG format")
    raw = zlib.decompress(compressed)
    stride = width * channels
    pixels = np.zeros((height, stride), np.uint8)
    for y in range(height):
        start = y * (stride + 1)
        mode = raw[start]
        row = np.frombuffer(raw[start + 1:start + 1 + stride], np.uint8).astype(np.int32)
        previous = pixels[y - 1] if y else np.zeros(stride, np.uint8)
        if mode == 2:
            row += previous
        elif mode in (1, 3, 4):
            for x in range(stride):
                a = int(row[x - channels]) % 256 if x >= channels else 0
                b = int(previous[x])
                c = int(previous[x - channels]) if x >= channels else 0
                if mode == 1:
                    prediction = a
                elif mode == 3:
                    prediction = (a + b) // 2
                else:
                    p = a + b - c
                    distances = [abs(p - a), abs(p - b), abs(p - c)]
                    prediction = (a, b, c)[distances.index(min(distances))]
                row[x] += prediction
        elif mode != 0:
            raise ValueError("Invalid PNG filter")
        pixels[y] = row % 256
    pixels = pixels.reshape(height, width, channels)
    if color == 3:
        return palette[pixels[:, :, 0]]
    if color in (0, 4):
        return np.repeat(pixels[:, :, :1], 3, axis=2)
    return pixels[:, :, :3]


def resize(array, height, width):
    """Bilinear, half-pixel centers, for both RGB and floating point mask logits."""
    ys = np.clip((np.arange(height) + .5) * array.shape[0] / height - .5, 0, array.shape[0] - 1)
    xs = np.clip((np.arange(width) + .5) * array.shape[1] / width - .5, 0, array.shape[1] - 1)
    y0, x0 = ys.astype(int), xs.astype(int)
    y1, x1 = np.minimum(y0 + 1, array.shape[0] - 1), np.minimum(x0 + 1, array.shape[1] - 1)
    wy, wx = (ys - y0).astype(np.float32), (xs - x0).astype(np.float32)
    if array.ndim == 3:
        wy, wx = wy[:, None, None], wx[None, :, None]
    else:
        wy, wx = wy[:, None], wx[None, :]
    top = array[y0[:, None], x0] * (1 - wx) + array[y0[:, None], x1] * wx
    bottom = array[y1[:, None], x0] * (1 - wx) + array[y1[:, None], x1] * wx
    return top * (1 - wy) + bottom * wy


def resize_rgb(image, height, width):
    try:
        from PIL import Image
    except ImportError:
        return resize(image, height, width)
    return np.asarray(Image.fromarray(image).resize((width, height), Image.BILINEAR), np.float32)


def resize_logits(logits, height, width):
    try:
        from PIL import Image
    except ImportError:
        return resize(logits, height, width)
    image = Image.fromarray(np.asarray(logits, np.float32))
    return np.asarray(image.resize((width, height), Image.BILINEAR))


def components(mask):
    """8-connected row runs; no scipy/OpenCV dependency or per-pixel Python flood fill."""
    parents, bounds, previous = [], [], []

    def root(index):
        while parents[index] != index:
            parents[index] = parents[parents[index]]
            index = parents[index]
        return index

    for y, row in enumerate(mask):
        edges = np.flatnonzero(np.diff(np.r_[False, row, False]))
        current = []
        cursor = 0
        for left, right in zip(edges[::2], edges[1::2]):
            index = len(parents)
            parents.append(index)
            bounds.append([int(left), y, int(right), y + 1])
            while cursor < len(previous) and previous[cursor][1] < left:
                cursor += 1
            for pl, pr, pi in previous[cursor:]:
                if pl > right:
                    break
                ancestor = root(pi)
                if ancestor != index:
                    parents[ancestor] = index
                    b = bounds[ancestor]
                    bounds[index] = [min(bounds[index][0], b[0]), min(bounds[index][1], b[1]),
                                     max(bounds[index][2], b[2]), max(bounds[index][3], b[3])]
            current.append((left, right, index))
        previous = current
    return [bounds[i] for i in range(len(parents)) if root(i) == i]


def text_lines(probability, width, height):
    ph, pw = probability.shape
    boxes = []
    for x, y, right, bottom in components(probability > .3):
        if bottom - y < 2 or right - x < 2:
            continue
        # Expand the shrunken DB regions by a total of about 1.5 line heights.
        pad = (bottom - y) * .75
        boxes.append([max(0., (x - pad) * width / pw), max(0., (y - pad) * height / ph),
                      min(width, (right + pad) * width / pw), min(height, (bottom + pad) * height / ph)])
    lines = []
    for box in sorted(boxes, key=lambda b: (b[1], b[0])):
        # Repeat after a merge so a new box can bridge two fragments of a line.
        index = 0
        while index < len(lines):
            other = lines[index]
            overlap = min(box[3], other[3]) - max(box[1], other[1])
            gap = max(box[0] - other[2], other[0] - box[2], 0)
            bh, oh = box[3] - box[1], other[3] - other[1]
            if overlap > .5 * min(bh, oh) and gap < max(bh, oh):
                box = [min(box[0], other[0]), min(box[1], other[1]),
                       max(box[2], other[2]), max(box[3], other[3])]
                lines.pop(index)
                index = 0
            else:
                index += 1
        lines.append(box)
    return [[x, y, right - x, bottom - y] for x, y, right, bottom in sorted(lines, key=lambda b: (b[1], b[0]))]


def contains(box, x, y):
    return box and box[0] <= x < box[0] + box[2] and box[1] <= y < box[1] + box[3]


def classifier_input(image):
    height, width = image.shape[:2]
    factor = int(max(height, width) / 224)
    if factor > 1:
        height, width = height // factor, width // factor
        image = image[:height * factor, :width * factor].reshape(
            height, factor, width, factor, 3).mean(axis=(1, 3))
    ratio = 224 / max(height, width)
    resized_h, resized_w = max(1, round(height * ratio)), max(1, round(width * ratio))
    padded = np.empty((224, 224, 3), np.float32)
    padded[:] = np.median(np.concatenate((image[0], image[-1])), axis=0)
    y, x = (224 - resized_h) // 2, (224 - resized_w) // 2
    padded[y:y + resized_h, x:x + resized_w] = resize(image, resized_h, resized_w)
    padded = (padded / 255 - np.array([.48145466, .4578275, .40821073], np.float32)) / np.array(
        [.26862954, .26130258, .27577711], np.float32)
    return np.ascontiguousarray(padded.transpose(2, 0, 1)[None], dtype=np.float32)


def classify_category(embedding, names, vectors, coverage):
    norm = np.linalg.norm(embedding)
    if not math.isfinite(norm) or norm <= 0:
        raise ValueError("Invalid classifier embedding")
    scores = 100 * (vectors @ (embedding / norm))
    probabilities = np.exp((scores - scores.max()).astype(np.float64))
    probabilities /= probabilities.sum()
    if coverage < .10:
        for index, name in enumerate(names):
            if name in ("math", "code", "prose", "foreign"):
                probabilities[index] = 0
        probabilities /= probabilities.sum()
    index = int(np.argmax(probabilities))
    confidence = float(probabilities[index])
    if not math.isfinite(confidence):
        raise ValueError("Invalid classifier probabilities")
    category = names[index] if confidence >= .50 else "picture" if coverage < .10 else None
    return category, confidence


def npu_vendors(root=Path("/sys/class/accel")):
    names = {b"0x8086": "intel", b"0x1022": "amd"}
    vendors = set()
    for entry in root.glob("accel*"):
        try:
            vendor = (entry / "device/vendor").read_bytes().strip()
        except OSError:
            vendor = b""
        vendors.add(names.get(vendor, "other"))
    if not vendors and (list(Path("/dev/accel").glob("accel*")) or Path("/dev/accel0").exists()):
        vendors.add("other")
    return vendors


def npu_reason(error="", vendors=None):
    if "ZE_RESULT_ERROR_UNSUPPORTED_FEATURE" in error:
        return "Intel NPU found, but its compiler isn't installed"
    if vendors is None:
        vendors = npu_vendors()
    if "intel" in vendors:
        return "Intel NPU found, but this OpenVINO build has no NPU support"
    if "amd" in vendors:
        return "AMD NPU found, but OpenVINO only supports Intel NPUs"
    if "other" in vendors:
        return "NPU found, but OpenVINO only supports Intel NPUs"
    return "No NPU on this device"


def device_candidates(available, requested):
    # Even an explicitly selected device may have an unusable compiler. Keep vision
    # available by trying the remaining local devices, in accelerator-first order.
    order = ("NPU", "GPU", "CPU") if requested in ("auto", "npu") else (requested.upper(), "GPU", "CPU")
    return list(dict.fromkeys(d for kind in order for d in available if d.split(".")[0] == kind))


def device_status(available, requested, target, reason="", **extra):
    fallback = bool(reason) or requested != "auto" and target.split(".")[0] != requested.upper()
    return {"ready": True, "requested": requested, "fallback": fallback,
            "reason": reason, "device": target, "availableDevices": available, **extra}


def execution_devices(model):
    # The NPU plugin returns a string.
    devices = model.get_property("EXECUTION_DEVICES")
    return [devices] if isinstance(devices, str) else devices


class Vision:
    def __init__(self, core, device):
        available = core.available_devices
        devices = device_candidates(available, device)
        if not devices:
            raise RuntimeError("No usable OpenVINO devices available")
        reason = npu_reason() if device == "npu" and not any(d.startswith("NPU") for d in available) else ""
        if device not in ("auto", "npu") and not any(d.split(".")[0] == device.upper() for d in available):
            reason = f"Requested {device.upper()} is unavailable"
        paths = model_paths()
        cache = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "andromeda/ov-cache"
        cache.mkdir(parents=True, exist_ok=True)
        last_error = "No OpenVINO devices available"
        for target in devices:
            try:
                encoder, decoder, detector = [core.read_model(p) for p in paths]
                encoder.reshape({"input_image": [1024, 1024, 3]})
                detector.reshape({detector.input().any_name: [1, 3, 640, 640]})
                # Prune the dynamic original-size output. Upscaling low-res logits locally
                # keeps every decoder shape static, including on the NPU.
                decoder = ov.Model([decoder.output("low_res_masks"), decoder.output("iou_predictions")],
                                   decoder.get_parameters(), "magic-pointer-mask")
                decoder.reshape({"point_coords": [1, 2, 2], "point_labels": [1, 2]})
                config = {"CACHE_DIR": str(cache), "PERFORMANCE_HINT": "LATENCY"}
                if target.startswith("GPU"):
                    # OpenVINO's GPU default of f16 corrupts the OCR detector's output.
                    config["INFERENCE_PRECISION_HINT"] = "f32"
                config.update(gpu_compile_properties(target))
                compiled = [core.compile_model(m, target, config) for m in (encoder, decoder, detector)]
                self.encoder, self.decoder, self.detector = compiled
                used = list(dict.fromkeys(d for m in compiled for d in execution_devices(m)))
                self.hello = device_status(available, device, used[0] if len(used) == 1 else ", ".join(used),
                    reason, devices=used, deviceName=core.get_property(used[0], "FULL_DEVICE_NAME"))
                self.capture_id = self.embedding = self.image = None
                self.classifier = None
                return
            except Exception as error:
                last_error = str(error)
                if target.startswith("NPU"):
                    reason = npu_reason(last_error) if "ZE_RESULT_ERROR_UNSUPPORTED_FEATURE" in last_error else f"Intel NPU could not compile the vision models: {last_error}"
                elif not reason:
                    reason = f"{target} could not compile the vision models: {last_error}"
        raise RuntimeError(last_error)

    def encode(self, request):
        self.capture_id = self.embedding = self.image = None
        scale = float(request.get("scale", 1))
        if not math.isfinite(scale) or scale <= 0:
            raise ValueError("Invalid capture scale")
        self.image = image = read_png(request["path"])
        started = time.perf_counter()
        self.height, self.width = image.shape[:2]
        self.scale = scale
        ratio = 1024 / max(self.height, self.width)
        self.resized_h, self.resized_w = round(self.height * ratio), round(self.width * ratio)
        padded = np.zeros((1024, 1024, 3), np.float32)
        padded[:self.resized_h, :self.resized_w] = resize_rgb(image, self.resized_h, self.resized_w)
        before = time.perf_counter()
        self.embedding = self.encoder({"input_image": padded})[self.encoder.output()].copy()
        encoder_ms = (time.perf_counter() - before) * 1000
        # PP-OCR's detector consumes BGR with ImageNet normalization.
        ocr = resize_rgb(image, 640, 640)[:, :, ::-1] / 255
        ocr = (ocr - np.array([.485, .456, .406], np.float32)) / np.array([.229, .224, .225], np.float32)
        before = time.perf_counter()
        probability = self.detector(np.ascontiguousarray(ocr.transpose(2, 0, 1)[None]))[
            self.detector.output()][0, 0]
        ocr_ms = (time.perf_counter() - before) * 1000
        self.lines = text_lines(probability, self.width / scale, self.height / scale)
        self.capture_id = request["id"]
        return {"op": "encoded", "id": self.capture_id, "ms": (time.perf_counter() - started) * 1000,
                "encoderMs": encoder_ms, "ocrMs": ocr_ms, "textLines": self.lines}

    def load_classifier(self, core):
        try:
            path = model_path(CLASSIFIER_MODEL)
            classes = json.loads(Path(__file__).with_name("magic-pointer-classes.json").read_text())["classes"]
            names = list(classes)
            vectors = np.array(list(classes.values()), np.float32)
            model = core.read_model(path)
            model.reshape({"pixel_values": [1, 3, 224, 224]})
            cache = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "andromeda/ov-cache"
            cache.mkdir(parents=True, exist_ok=True)
            classifier = core.compile_model(model, "CPU",
                {"CACHE_DIR": str(cache), "PERFORMANCE_HINT": "LATENCY"})
            self.class_names, self.class_vectors = names, vectors
            self.classifier = classifier
            # Last: every model this helper uses has been compiled or read from the cache by now.
            prune_cache(cache)
        except Exception:
            # Optional suggestion chips must never interrupt object selection or stdout.
            pass

    def classify(self, request):
        started = time.perf_counter()
        reply = {"op": "classified", "id": request.get("id"), "key": request.get("key"),
                 "category": None, "confidence": None, "coverage": 0}
        try:
            if request.get("id") != self.capture_id or self.classifier is None or self.image is None:
                return reply
            x, y, width, height = [float(request[key]) for key in ("x", "y", "width", "height")]
            if not all(math.isfinite(value) for value in (x, y, width, height)) or min(width, height) <= 0:
                return reply
            left, top = max(0., x), max(0., y)
            right, bottom = min(self.width / self.scale, x + width), min(self.height / self.scale, y + height)
            if right <= left or bottom <= top:
                return reply
            lx, ly = math.floor(left), math.floor(top)
            rx, by = math.ceil(right), math.ceil(bottom)
            mask = np.zeros((by - ly, rx - lx), dtype=bool)
            for tx, ty, tw, th in self.lines:
                x0, y0 = max(lx, math.floor(tx)), max(ly, math.floor(ty))
                x1, y1 = min(rx, math.ceil(tx + tw)), min(by, math.ceil(ty + th))
                if x1 > x0 and y1 > y0:
                    mask[y0 - ly:y1 - ly, x0 - lx:x1 - lx] = True
            reply["coverage"] = float(mask.mean())
            crop = self.image[math.floor(top * self.scale):math.ceil(bottom * self.scale),
                              math.floor(left * self.scale):math.ceil(right * self.scale)]
            if min(crop.shape[:2]) < 16:
                return reply
            classifier = self.classifier
            embedding = classifier({"pixel_values": classifier_input(crop)})[
                classifier.output("image_embeds")][0]
            reply["category"], reply["confidence"] = classify_category(
                embedding, self.class_names, self.class_vectors, reply["coverage"])
        except Exception:
            # An error reply for this capture would disable the segmenter in the overlay.
            reply["category"] = reply["confidence"] = None
        finally:
            reply["ms"] = (time.perf_counter() - started) * 1000
        return reply

    def segment(self, request):
        started = time.perf_counter()
        reply = {"op": "segmented", "id": request["id"], "rect": None}
        if self.embedding is None or request["id"] != self.capture_id:
            return reply
        x, y = float(request["x"]), float(request["y"])
        if not math.isfinite(x + y) or not (0 <= x < self.width / self.scale and 0 <= y < self.height / self.scale):
            return reply
        result = self.decoder({"image_embeddings": self.embedding,
            "point_coords": np.array([[[x * self.scale * self.resized_w / self.width,
                                        y * self.scale * self.resized_h / self.height], [0, 0]]], np.float32),
            "point_labels": np.array([[1, -1]], np.float32),
            "mask_input": np.zeros((1, 1, 256, 256), np.float32),
            "has_mask_input": np.zeros(1, np.float32),
            "orig_im_size": np.array([self.height, self.width], np.float32)})
        logits = result[self.decoder.output("low_res_masks")][0]
        scores = result[self.decoder.output("iou_predictions")][0]
        mask = resize_logits(logits[int(np.argmax(scores))], 1024, 1024)[:self.resized_h, :self.resized_w] > 0
        ys, xs = np.nonzero(mask)
        box = None
        if len(xs):
            sx, sy = self.width / self.resized_w / self.scale, self.height / self.resized_h / self.scale
            box = [float(xs.min() * sx), float(ys.min() * sy),
                   float((xs.max() - xs.min() + 1) * sx), float((ys.max() - ys.min() + 1) * sy)]
        lines = [line for line in self.lines if contains(line, x, y)]
        if lines:
            box = min(lines, key=lambda line: line[2] * line[3])
            reply["source"] = "text"
        else:
            reply["source"] = "mask"
        if (contains(box, x, y) and min(box[2:]) >= 12 and
                box[2] * box[3] <= .9 * self.width * self.height / self.scale ** 2):
            reply["rect"] = dict(zip(("x", "y", "width", "height"), box))
        reply["ms"] = (time.perf_counter() - started) * 1000
        return reply


def emit(reply):
    print(json.dumps(reply, allow_nan=False), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", choices=("auto", "npu", "gpu", "cpu", "off"), default="auto")
    parser.add_argument("--hello-only", action="store_true", help="Detect runtime/devices without downloading models")
    args = parser.parse_args()
    if args.device == "off":
        emit({"ready": False, "reason": "On-device vision is off"})
        return
    global np, ov
    # OpenVINO already provides a fallback when its optional telemetry package is absent.
    # Select that fallback for this process without changing the user's global consent.
    sys.modules["openvino_telemetry"] = None
    try:
        import numpy as np
        import openvino as ov
    except Exception as error:
        emit({"ready": False, "reason": f"OpenVINO not installed: {error}"})
        return
    available = []
    try:
        core = ov.Core()
        available = core.available_devices
        if args.hello_only:
            devices = device_candidates(available, args.device)
            reason = npu_reason() if args.device == "npu" and not any(d.startswith("NPU") for d in available) else ""
            if devices:
                emit(device_status(available, args.device, devices[0], reason, detected=True))
            else:
                emit({"ready": False, "requested": args.device, "fallback": False,
                      "availableDevices": available, "reason": "No usable OpenVINO devices available"})
            return
        vision = Vision(core, args.device)
        emit(vision.hello)
    except Exception as error:
        emit({"ready": False, "reason": str(error), "availableDevices": available})
        return
    try:
        threading.Thread(target=vision.load_classifier, args=(core,), daemon=True).start()
    except Exception:
        pass
    for line in sys.stdin:
        request = {}
        try:
            request = json.loads(line)
            if not isinstance(request, dict):
                request = {}
                raise ValueError("Expected a JSON object")
            if request["op"] == "encode":
                emit(vision.encode(request))
            elif request["op"] == "segment":
                emit(vision.segment(request))
            elif request["op"] == "classify":
                emit(vision.classify(request))
            elif request["op"] == "clear":
                vision.capture_id = vision.embedding = vision.image = None
                vision.lines = []
            else:
                raise ValueError("Unknown operation")
        except Exception as error:
            emit({"op": "error", "id": request.get("id"), "reason": str(error)})


if __name__ == "__main__":
    main()
