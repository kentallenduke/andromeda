#!/usr/bin/env python3
"""Device fallback regressions without OpenVINO, models, a display, or downloads."""
import importlib.util
from pathlib import Path
import tempfile
import sys
import types
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True

spec = importlib.util.spec_from_file_location("vision", Path(__file__).resolve().parents[1] / "magic-pointer-vision.py")
vision = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vision)


class Model:
    def reshape(self, _shapes):
        pass

    def input(self):
        return types.SimpleNamespace(any_name="x")

    def output(self, name):
        return name

    def get_parameters(self):
        return []


class Core:
    def __init__(self, available, failures=None, npu_string=True):
        self.available_devices = available
        self.failures = failures or {}
        self.npu_string = npu_string
        self.attempts = []

    def read_model(self, _path):
        return Model()

    def compile_model(self, _model, target, config):
        if target.startswith("GPU"):
            assert config["INFERENCE_PRECISION_HINT"] == "f32"
        else:
            assert "INFERENCE_PRECISION_HINT" not in config
        self.attempts.append(target)
        if target in self.failures:
            raise RuntimeError(self.failures[target])
        devices = target if target.startswith("NPU") and self.npu_string else [target]
        return types.SimpleNamespace(get_property=lambda _key: devices)

    def get_property(self, target, _property):
        return target


class NpuVendors(unittest.TestCase):
    def test_sysfs_vendors(self):
        for pci_id, name in (("0x8086", "intel"), ("0x1022", "amd"), ("0x1234", "other")):
            with self.subTest(pci_id=pci_id), tempfile.TemporaryDirectory() as sysfs:
                root = Path(sysfs)
                vendor = root / "accel0/device/vendor"
                vendor.parent.mkdir(parents=True)
                vendor.write_text(pci_id + "\n")
                self.assertEqual(vision.npu_vendors(root), {name})

    def test_unreadable_sysfs_vendor(self):
        with tempfile.TemporaryDirectory() as sysfs:
            root = Path(sysfs)
            vendor = root / "accel0/device/vendor"
            vendor.parent.mkdir(parents=True)
            vendor.write_text("0x8086\n")
            with patch.object(Path, "read_bytes", side_effect=PermissionError):
                self.assertEqual(vision.npu_vendors(root), {"other"})

    def test_empty_sysfs_falls_back_to_dev_nodes(self):
        glob = Path.glob
        with tempfile.TemporaryDirectory() as sysfs:
            root = Path(sysfs)
            for nodes, legacy in (([], False), ([Path("/dev/accel/accel0")], False), ([], True)):
                with self.subTest(nodes=nodes, legacy=legacy), \
                        patch.object(Path, "glob", autospec=True,
                                     side_effect=lambda path, pattern: iter(nodes) if path == Path("/dev/accel")
                                     else glob(path, pattern)), \
                        patch.object(Path, "exists", return_value=legacy):
                    self.assertEqual(vision.npu_vendors(root), {"other"} if nodes or legacy else set())

    def test_reason_precedence(self):
        vendors = {"intel", "amd", "other"}
        self.assertEqual(vision.npu_reason("ZE_RESULT_ERROR_UNSUPPORTED_FEATURE", vendors=vendors),
                         "Intel NPU found, but its compiler isn't installed")
        self.assertEqual(vision.npu_reason(vendors=vendors),
                         "Intel NPU found, but this OpenVINO build has no NPU support")
        self.assertEqual(vision.npu_reason(vendors={"amd", "other"}),
                         "AMD NPU found, but OpenVINO only supports Intel NPUs")
        self.assertEqual(vision.npu_reason(vendors={"other"}),
                         "NPU found, but OpenVINO only supports Intel NPUs")
        self.assertEqual(vision.npu_reason(vendors=set()), "No NPU on this device")


class Devices(unittest.TestCase):
    def compile(self, core, requested):
        with tempfile.TemporaryDirectory() as cache, \
                patch.dict(vision.os.environ, {"XDG_CACHE_HOME": cache}), \
                patch.object(vision, "model_paths", return_value=[1, 2, 3]), \
                patch.object(vision, "ov", types.SimpleNamespace(Model=lambda *_args: Model()), create=True):
            return vision.Vision(core, requested).hello

    def test_build_without_npu_plugin_uses_cpu(self):
        npu_vendors = vision.npu_vendors
        for pci_id, reason in (
                ("0x8086", "Intel NPU found, but this OpenVINO build has no NPU support"),
                ("0x1022", "AMD NPU found, but OpenVINO only supports Intel NPUs")):
            with self.subTest(pci_id=pci_id), tempfile.TemporaryDirectory() as sysfs:
                root = Path(sysfs)
                vendor = root / "accel0/device/vendor"
                vendor.parent.mkdir(parents=True)
                vendor.write_text(pci_id + "\n")
                with patch.object(vision, "npu_vendors", side_effect=lambda: npu_vendors(root)):
                    hello = self.compile(Core(["CPU"]), "npu")
                self.assertTrue(hello["ready"] and hello["fallback"])
                self.assertEqual((hello["requested"], hello["device"]), ("npu", "CPU"))
                self.assertEqual(hello["reason"], reason)

    def test_no_hardware_is_distinct(self):
        with patch.object(vision, "npu_vendors", return_value=set()):
            self.assertEqual(self.compile(Core(["CPU"]), "npu")["reason"], "No NPU on this device")

    def test_compiler_failure_falls_back_for_auto_and_explicit_npu(self):
        for requested in ("auto", "npu"):
            with self.subTest(requested=requested):
                core = Core(["NPU", "GPU.0", "CPU"], {"NPU": "ZE_RESULT_ERROR_UNSUPPORTED_FEATURE"})
                hello = self.compile(core, requested)
                self.assertEqual(hello["device"], "GPU.0")
                self.assertEqual(hello["reason"], "Intel NPU found, but its compiler isn't installed")
                self.assertTrue(hello["fallback"])
                self.assertEqual(core.attempts, ["NPU", "GPU.0", "GPU.0", "GPU.0"])

    def test_failed_accelerators_keep_cpu_on(self):
        core = Core(["NPU", "GPU", "CPU"], {"NPU": "ZE_RESULT_ERROR_UNSUPPORTED_FEATURE", "GPU": "compiler failed"})
        hello = self.compile(core, "npu")
        self.assertEqual(hello["device"], "CPU")
        self.assertIn("compiler isn't installed", hello["reason"])
        self.assertEqual(core.attempts, ["NPU", "GPU", "CPU", "CPU", "CPU"])

    def test_requested_gpu_compile_failure_uses_cpu(self):
        self.assertEqual(self.compile(Core(["GPU", "CPU"], {"GPU": "compiler failed"}), "gpu")["device"], "CPU")

    def test_usable_npu_needs_no_fallback(self):
        for requested in ("auto", "npu"):
            for npu_string in (False, True):
                with self.subTest(requested=requested, npu_string=npu_string):
                    core = Core(["NPU", "GPU", "CPU"], npu_string=npu_string)
                    hello = self.compile(core, requested)
                    self.assertTrue(hello["ready"])
                    self.assertEqual(hello["device"], "NPU")
                    self.assertEqual(hello["devices"], ["NPU"])
                    self.assertEqual(hello["deviceName"], "NPU")
                    self.assertEqual(hello["reason"], "")
                    self.assertFalse(hello["fallback"])
                    self.assertEqual(core.attempts, ["NPU"] * 3)


if __name__ == "__main__":
    unittest.main()
