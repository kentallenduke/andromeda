"""Model-free vision checks; optional real protocol tests with <python> <repository>."""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import selectors
import subprocess
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

sys.dont_write_bytecode = True
repository = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("vision", repository / "magic-pointer-vision.py")
vision = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vision)
vision.np = np


class Model:
    def reshape(self, shapes):
        assert shapes in ({"input_image": [1024, 1024, 3]}, {"x": [1, 3, 640, 640]},
                          {"point_coords": [1, 2, 2], "point_labels": [1, 2]},
                          {"pixel_values": [1, 3, 224, 224]})

    def input(self):
        return type("Port", (), {"any_name": "x"})()

    def output(self, name):
        return name

    def get_parameters(self):
        return []


class Core:
    available_devices = ["CPU", "GPU.0", "NPU"]

    def __init__(self, fail=()):
        self.attempts, self.fail = [], fail

    def read_model(self, _path):
        return Model()

    def compile_model(self, _model, target, config):
        assert config["CACHE_DIR"].endswith("andromeda/ov-cache")
        assert config["PERFORMANCE_HINT"] == "LATENCY"
        if target.startswith("GPU"):
            assert config["INFERENCE_PRECISION_HINT"] == "f32"
        else:
            assert "INFERENCE_PRECISION_HINT" not in config
        self.attempts.append(target)
        if target in self.fail:
            raise RuntimeError("Unavailable driver")
        devices = target if target.startswith("NPU") else [target]
        return type("Compiled", (), {"get_property": lambda self, _: devices})()

    def get_property(self, device, _key):
        return device


with tempfile.TemporaryDirectory(prefix="andromeda-vision-fakes-") as temporary:
    with patch.dict(os.environ, {"XDG_CACHE_HOME": temporary, "ANDROMEDA_VISION_MODELS": temporary}):
        with patch.object(vision, "model_paths", return_value=[1, 2, 3]), \
                patch.object(vision, "ov", SimpleNamespace(Model=lambda *args: Model()), create=True):
            core = Core()
            assert vision.Vision(core, "auto").hello["device"] == "NPU"
            assert core.attempts == ["NPU"] * 3
            core = Core(fail=("NPU", "GPU.0"))
            assert vision.Vision(core, "auto").hello["device"] == "CPU"
            assert core.attempts == ["NPU", "GPU.0", "CPU", "CPU", "CPU"]
            core = Core(fail=("NPU",))
            hello = vision.Vision(core, "npu").hello
            assert hello["ready"] and hello["device"] == "GPU.0" and hello["fallback"]
            assert hello["requested"] == "npu" and "could not compile" in hello["reason"]
            assert core.attempts == ["NPU", "GPU.0", "GPU.0", "GPU.0"]
        (Path(temporary) / vision.MODELS[0][0]).write_bytes(b"invalid")
        try:
            vision.model_paths()
            raise AssertionError("A corrupt model must be refused")
        except RuntimeError as error:
            assert "SHA-256 mismatch" in str(error)
        subject = vision.Vision.__new__(vision.Vision)
        subject.classifier = None
        with patch.object(vision.urllib.request, "urlopen") as download, contextlib.redirect_stdout(io.StringIO()) as output:
            subject.load_classifier(Core())
            assert subject.classifier is None and not download.called and output.getvalue() == ""
        with patch.object(vision, "model_path", return_value=Path("fake-classifier.onnx")), \
                contextlib.redirect_stdout(io.StringIO()) as output:
            core = Core()
            subject.load_classifier(core)
            assert subject.classifier is not None and core.attempts == ["CPU"]
            assert output.getvalue() == ""
        subject.classifier = None
        with patch.object(vision, "model_path", side_effect=ValueError("broken category/model data")):
            subject.load_classifier(Core())
            assert subject.classifier is None
    # Exercise the same checked, atomic download path with bytes, never a real URL.
    payload = b"model fixture"
    model = ("fixture.onnx", "https://invalid.example/model", hashlib.sha256(payload).hexdigest(), len(payload))
    with patch.dict(os.environ, {"XDG_DATA_HOME": temporary}):
        with patch.dict(os.environ) as environment:
            environment.pop("ANDROMEDA_VISION_MODELS", None)
            with patch.object(vision.urllib.request, "urlopen", return_value=io.BytesIO(payload)):
                downloaded = vision.model_path(model)
                assert downloaded.read_bytes() == payload
            with patch.object(vision.urllib.request, "urlopen") as download:
                assert vision.model_path(model) == downloaded and not download.called
            downloaded.unlink()
            with patch.object(vision.urllib.request, "urlopen", return_value=io.BytesIO(b"bad")):
                try:
                    vision.model_path(model)
                    raise AssertionError("A corrupt download must be refused")
                except RuntimeError as error:
                    assert "SHA-256 mismatch" in str(error)
            assert not list(downloaded.parent.iterdir())
print("PASS pinned downloads, NPU-first selection, CPU fallback and silent CPU-only classifier startup")

rgb = (np.arange(13 * 17 * 3).reshape(13, 17, 3) % 256).astype(np.uint8)
color = np.array([12, 127, 246], np.uint8)
flat = np.broadcast_to(color, rgb.shape).copy()


def check_resize_rgb():
    resized = vision.resize_rgb(rgb, 5, 7)
    assert resized.shape == (5, 7, 3) and resized.dtype == np.float32
    assert 0 <= resized.min() <= resized.max() <= 255
    resized = vision.resize_rgb(flat, 5, 7)
    np.testing.assert_allclose(resized, np.broadcast_to(color, (5, 7, 3)), rtol=0, atol=4e-5)


axis = np.linspace(-1, 1, 256, dtype=np.float32)
logits = .2 - (axis[:, None] ** 2 + axis ** 2)
numpy_logits = vision.resize(logits, 1024, 1024)
with patch.dict(sys.modules, {"PIL": None}):
    check_resize_rgb()
    np.testing.assert_array_equal(vision.resize_logits(logits, 1024, 1024), numpy_logits)
print("PASS RGB resize shape, dtype, range and flat color, and logits resize without Pillow")

try:
    from PIL import Image
except ImportError:
    print("SKIP Pillow RGB resize and logits comparison (Pillow unavailable)")
else:
    with patch.object(vision, "resize", side_effect=AssertionError("Unexpected numpy resize")):
        check_resize_rgb()
        pillow_logits = vision.resize_logits(logits, 1024, 1024)
    assert pillow_logits.dtype == np.float32
    np.testing.assert_allclose(pillow_logits, numpy_logits, rtol=0, atol=1e-6)
    np.testing.assert_array_equal(pillow_logits > 0, numpy_logits > 0)
    print("PASS Pillow RGB resize and logits within 1e-6 of numpy with identical positive masks")

subject = vision.Vision.__new__(vision.Vision)
with patch.object(vision, "read_png", return_value=flat), \
        patch.object(vision, "resize_rgb", wraps=vision.resize_rgb) as resized, \
        patch.object(subject, "encoder", create=True) as encoder, \
        patch.object(subject, "detector", create=True) as detector:
    encoder.return_value = {encoder.output.return_value: np.empty(0)}
    detector.return_value = {detector.output.return_value: np.zeros((1, 1, 1, 1), np.float32)}
    subject.encode({"path": "unused", "id": 1})
    assert resized.call_args.args[0] is flat and resized.call_args.args[1:] == (640, 640)
    ocr = detector.call_args.args[0]
bgr = (np.array([246, 127, 12], np.float32) / 255 - [.485, .456, .406]) / [.229, .224, .225]
np.testing.assert_allclose(ocr, np.broadcast_to(bgr[None, :, None, None], (1, 3, 640, 640)), rtol=0, atol=1e-6)
print("PASS OCR resizes RGB before converting to normalized BGR")

classes = json.loads((repository / "magic-pointer-classes.json").read_text())["classes"]
names = ["math", "code", "data", "prose", "foreign", "picture", "ui"]
assert set(classes) == set(names)
assert all(len(vector) == 512 and abs(np.linalg.norm(vector) - 1) <= .001 for vector in classes.values())
print("PASS seven 512-component unit category vectors")


def decide(weights, coverage):
    vectors = np.zeros((7, 2), np.float64)
    vectors[:, 0] = np.log(weights) / 100
    return vision.classify_category(np.array([3., 0.]), names, vectors, coverage)


# Equal top scores with all other exponentials underflowing give exactly 0.50.
vectors = np.array([[0., 1.], [0., 1.]] + [[-1000., 0.]] * 5)
category, confidence = vision.classify_category(np.array([1., 0.]), names, vectors, .10)
assert category == "math" and confidence == .50
assert decide([.499999, .3, .04, .04, .04, .04, .040001], .10)[0] is None
assert decide([.500001, .3, .04, .04, .04, .04, .039999], .10)[0] == "math"
assert decide([100, 1, 1, 1, 1, 1, 1], .10)[0] == "math"
assert decide([100, 1, 1, 1, 1, 1, 1], .099999)[0] == "picture"
for excluded in ("math", "code", "prose", "foreign"):
    weights = [1.] * 7
    weights[names.index(excluded)] = 100
    weights[names.index("data")] = 3
    category, confidence = decide(weights, .099999)
    assert category == "data" and abs(confidence - .6) < 1e-12
with np.errstate(over="raise", invalid="raise"):
    assert vision.classify_category(np.array([1., 0.]), names,
        np.array([[1000., 0.]] + [[0., 1.]] * 6), .10) == ("math", 1.)
print("PASS 0.10 coverage and 0.50 probability boundaries, low-coverage zeroing and stable softmax")

image = (np.arange(451 * 225 * 3).reshape(451, 225, 3) % 251).astype(np.uint8)
# Average the four interleaved planes independently; trailing row/column are dropped.
shrunk = sum(image[dy:450:2, dx:224:2].astype(np.float64) for dy in range(2) for dx in range(2)) / 4
with patch.object(vision, "resize", wraps=vision.resize) as resized, patch.dict(sys.modules, {"PIL": None}):
    pixels = vision.classifier_input(image)
    actual, height, width = resized.call_args.args
    np.testing.assert_array_equal(actual, shrunk)
    assert (height, width) == (224, 112)
assert pixels.shape == (1, 3, 224, 224) and pixels.dtype == np.float32 and pixels.flags.c_contiguous
mean = np.array([.48145466, .4578275, .40821073])
std = np.array([.26862954, .26130258, .27577711])
rgb = (pixels[0].transpose(1, 2, 0) * std + mean) * 255
border = np.median(np.concatenate((shrunk[0], shrunk[-1])), axis=0)
np.testing.assert_allclose(rgb[:, :56], np.broadcast_to(border, (224, 56, 3)), atol=3e-5)
np.testing.assert_allclose(rgb[:, 168:], np.broadcast_to(border, (224, 56, 3)), atol=3e-5)
np.testing.assert_allclose(rgb[:, 56:168], vision.resize(shrunk, 224, 112), atol=3e-5)
with patch.object(vision, "resize", wraps=vision.resize) as resized:
    vision.classifier_input(np.zeros((1, 400, 3), np.uint8))
    assert resized.call_args.args[1:] == (1, 224)
print("PASS block-average shrink, trimmed remainder, median padding, minimum side and CLIP normalization without Pillow")


class Classifier:
    def __init__(self, fail=False):
        self.fail, self.calls = fail, []

    def output(self, name):
        assert name == "image_embeds"
        return name

    def __call__(self, inputs):
        self.calls.append(inputs["pixel_values"])
        if self.fail:
            raise RuntimeError("Inference failed")
        return {"image_embeds": np.array([[1., 0.]])}


subject = vision.Vision.__new__(vision.Vision)
subject.capture_id = 7
subject.width, subject.height, subject.scale = 120, 80, 2
subject.image = np.zeros((80, 120, 3), np.uint8)
subject.lines = [[0, 0, 15, 10], [5, 0, 15, 10], [80, 80, 20, 20]]
subject.class_names = names
subject.class_vectors = np.array([[1., 0.]] + [[0., 1.]] * 6)
subject.classifier = Classifier()
request = {"op": "classify", "id": 7, "key": "selection", "x": 0, "y": 0, "width": 20, "height": 20}
reply = subject.classify(request)
assert reply["op"] == "classified" and reply["id"] == 7 and reply["key"] == "selection"
assert reply["coverage"] == .50 and reply["category"] == "math" and reply["ms"] >= 0
assert subject.classify({**request, "id": 6})["category"] is None
subject.classifier = None
assert subject.classify(request)["category"] is None
subject.classifier = Classifier()
assert subject.classify({**request, "width": 7.5})["category"] is None
assert not subject.classifier.calls
# Clamping to the capture, and the 16-pixel minimum, operate in capture pixels.
assert subject.classify({**request, "x": 55, "width": 20})["category"] is None
assert subject.classify({**request, "width": 8, "height": 8})["category"] == "math"
assert subject.classify({**request, "x": -10, "y": -10, "width": 30, "height": 30})["coverage"] == .50
subject.classifier = Classifier(fail=True)
reply = subject.classify(request)
assert reply["op"] == "classified" and reply["category"] is None and reply["confidence"] is None
assert subject.classify({**request, "x": float("nan")})["category"] is None
subject.hello = {"ready": True, "device": "CPU"}
protocol = io.StringIO()
messages = [request, {"op": "clear"}, request]
with patch.object(vision, "Vision", return_value=subject), \
        patch.dict(sys.modules, {"openvino": SimpleNamespace(Core=Core)}), \
        patch.object(vision.threading, "Thread") as thread, \
        patch.object(sys, "argv", ["magic-pointer-vision.py"]), \
        patch.object(sys, "stdin", io.StringIO("".join(json.dumps(message) + "\n" for message in messages))), \
        contextlib.redirect_stdout(protocol):
    vision.main()
    assert thread.call_args.kwargs["daemon"] is True
    thread.return_value.start.assert_called_once()
replies = [json.loads(line) for line in protocol.getvalue().splitlines()]
assert replies[0] == subject.hello and len(replies) == 3
assert all(reply["op"] == "classified" and reply["category"] is None for reply in replies[1:])
assert subject.image is None
subject.image = image
with patch.object(vision, "read_png", side_effect=ValueError("Invalid PNG")):
    try:
        subject.encode({"scale": 1, "path": "invalid", "id": 8})
        raise AssertionError("Invalid PNG must fail")
    except ValueError:
        assert subject.image is None and subject.capture_id is None
with tempfile.TemporaryDirectory() as temporary:
    cache = Path(temporary)
    day = 24 * 3600
    now = vision.time.time()
    for name, atime, mtime in (("stale.blob", now - 15 * day, now - 20 * day),
                               ("read.blob", now - day, now - 20 * day),
                               ("fresh.blob", now - 13 * day, now - 13 * day)):
        (cache / name).write_bytes(b"1")
        os.utime(cache / name, (atime, mtime))
    (cache / "folder").mkdir()
    os.utime(cache / "folder", (now - 30 * day, now - 30 * day))
    vision.prune_cache(cache)
    assert sorted(path.name for path in cache.iterdir()) == ["folder", "fresh.blob", "read.blob"]
print("PASS compile cache keeps blobs read in the last 14 days")
print("PASS overlap union coverage, capture scale/clamping, null classifications, exception-safe protocol and capture cleanup")

if len(sys.argv) == 1:
    sys.exit(0)

# The existing shell wrapper supplies real models and screenshots for integration.
import openvino as ov

python, _repository = sys.argv[1:]
scratch = Path(os.environ.get("ANDROMEDA_VISION_TEST_DATA", Path(python).absolute().parents[2]))
models = os.environ.get("ANDROMEDA_VISION_MODELS", str(scratch / "models"))
images = [(scratch / "appshots2/app-page-top-bar-normal.png", 1010, 690,
           [(865, 168, "mask"), (428, 151, "text")]),
          (scratch / "webshot4/app-webgemini-normal.png", 530, 850,
           [(459, 206, "text"), (110, 551, "text")])]
for image, *_ in images:
    assert image.is_file(), f"Missing screenshot {image}; set ANDROMEDA_VISION_TEST_DATA"
expected = vision.read_png(images[0][0])
with patch.dict(sys.modules, {"PIL": None}):
    assert np.array_equal(vision.read_png(images[0][0]), expected)
print("PASS optional Pillow PNG reader")

with tempfile.TemporaryDirectory(prefix="andromeda-vision-test-") as temporary:
    environment = {**os.environ, "ANDROMEDA_VISION_MODELS": models,
                   "XDG_CACHE_HOME": temporary, "HOME": temporary}
    available = ov.Core().available_devices
    auto_kind = None
    for extra, expected in [(["--device", "off"], False),
                            (["--device", "npu", "--hello-only"], True),
                            (["--device", "auto"], True)]:
        result = subprocess.run([python, str(repository / "magic-pointer-vision.py"), *extra],
                                input="", capture_output=True, text=True, env=environment, timeout=120)
        assert result.returncode == 0, result.stderr
        hello = json.loads(result.stdout)
        assert hello["ready"] is expected, hello
        if expected:
            candidates = vision.device_candidates(available, extra[1])
            if "--hello-only" in extra:
                assert hello["device"] == candidates[0], hello
            else:
                # A compiled model reports its full device name, such as GPU.0 for GPU.
                kind = hello["device"].split(".")[0]
                assert kind in [candidate.split(".")[0] for candidate in candidates], hello
                if kind != candidates[0].split(".")[0]:
                    assert hello["fallback"] and hello["reason"], hello
                if extra[1] == "auto":
                    auto_kind = kind
            print(f"{extra[1]} handshake: {hello['device']}")
        assert not result.stderr, result.stderr
    print("PASS real device selection, compile fallback and Off handshakes")

    def test_device(kind, errors):
        process = subprocess.Popen([python, str(repository / "magic-pointer-vision.py"), "--device", kind.lower()],
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errors,
                                   env=environment, text=True, bufsize=1)
        selector = selectors.DefaultSelector()
        selector.register(process.stdout, selectors.EVENT_READ)

        def receive(timeout=120):
            assert selector.select(timeout), "Timed out waiting for helper reply"
            line = process.stdout.readline()
            assert line, f"Helper exited ({process.poll()})"
            reply = json.loads(line)
            assert reply.get("op") != "error", reply
            return reply

        def request(message):
            process.stdin.write(json.dumps(message) + "\n")
            process.stdin.flush()
            return receive(30)

        def plausible(reply, x, y, width, height):
            rect = reply["rect"]
            assert rect, reply
            assert rect["x"] <= x < rect["x"] + rect["width"], reply
            assert rect["y"] <= y < rect["y"] + rect["height"], reply
            assert 12 <= min(rect["width"], rect["height"]), reply
            assert rect["width"] * rect["height"] < width * height / 2, reply

        try:
            hello = receive()
            assert hello["ready"] and hello["device"].startswith(kind), hello
            print(f"Using {hello['device']}: {hello['deviceName']}")
            for capture_id, (image, width, height, points) in enumerate(images, 1):
                for repeat in range(2):
                    encoded = request({"op": "encode", "id": capture_id, "path": str(image), "scale": 1})
                    assert encoded["op"] == "encoded" and encoded["id"] == capture_id, encoded
                    assert len(encoded["textLines"]) >= 3, encoded
                    print(f"{image.name} run {repeat + 1}: encode={encoded['ms']:.1f} ms "
                          f"(SAM {encoded['encoderMs']:.1f}, OCR {encoded['ocrMs']:.1f}), "
                          f"{len(encoded['textLines'])} text lines")
                    for x, y, source in points:
                        reply = request({"op": "segment", "id": capture_id, "x": x, "y": y})
                        plausible(reply, x, y, width, height)
                        assert reply["source"] == source, reply
                        print(f"  ({x},{y}) {source}: {reply['rect']}, segment={reply['ms']:.1f} ms")
                assert request({"op": "segment", "id": -1, "x": 10, "y": 10})["rect"] is None
            image, width, height, _ = images[0]
            request({"op": "encode", "id": 3, "path": str(image), "scale": 2})
            reply = request({"op": "segment", "id": 3, "x": 432.5, "y": 84})
            plausible(reply, 432.5, 84, width / 2, height / 2)
            print(f"PASS scale=2: {reply['rect']}, segment={reply['ms']:.1f} ms")
            process.stdin.close()
            assert process.wait(10) == 0
        finally:
            selector.close()
            if process.poll() is None:
                process.kill()
                process.wait()
            errors.seek(0)
            diagnostics = errors.read()
            if diagnostics:
                print(diagnostics, file=sys.stderr)
        print(f"PASS real {kind} encode/segment protocol, switch masks, text snapping, stale capture IDs and scaling")

    for kind in (["CPU"] + (["GPU"] if any(d.startswith("GPU") for d in available) else [])
                 + (["NPU"] if auto_kind == "NPU" else [])):
        with open(Path(temporary) / f"stderr-{kind}.log", "w+") as errors:
            test_device(kind, errors)
