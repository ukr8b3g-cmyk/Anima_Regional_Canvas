"""Exercise both canvas nodes without loading ComfyUI, models, or a GPU."""
import base64
import io
import json
import os
from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, patch


ROOT = Path(os.environ.get("ARC_SOURCE_ROOT", Path(__file__).resolve().parents[1]))
try:
    import numpy
    import torch
    from PIL import Image
except ModuleNotFoundError as exc:
    if exc.name not in {"numpy", "torch", "PIL"}:
        raise
    # The lightweight CI job has only the standard library. Invalid inputs must
    # still fail before tensor allocation, including an image decoder failure.
    Image = None
    pillow = Mock()
    pillow.Image.open.side_effect = OSError("unreadable image")
    with patch.dict("sys.modules", {"numpy": Mock(), "torch": Mock(), "PIL": pillow}):
        nodes = runpy.run_path(str(ROOT / "nodes.py"))
else:
    nodes = runpy.run_path(str(ROOT / "nodes.py"))


def execute(node, canvas):
    args = dict(model=None, clip=Mock(), width=64, height=64, batch_size=1,
                brush_size=8, region_strength=1, red_prompt="red", canvas_data=canvas)
    args["clip"].encode_from_tokens_scheduled.return_value = [["text", {}]]
    if node == "AnimaRegionalInpaintCanvas":
        args["grow_mask_by"] = 0
    with patch.dict("sys.modules", {"comfy": None}):
        return nodes["NODE_CLASS_MAPPINGS"][node]().execute(**args)


def payload(raw):
    return json.dumps({"data_url": "data:image/png;base64," + base64.b64encode(raw).decode()})


class CanvasDataTests(unittest.TestCase):
    def test_invalid_data_stops_both_nodes(self):
        for node in nodes["NODE_CLASS_MAPPINGS"]:
            for value in ('{"data_url":', "null", "[]", "{}", '{"data_url":null}',
                          '{"data_url":12}', '{"data_url":" "}', '{"data_url":"%%%"}',
                          '{"data_url":"data:image/png;base64,"}', payload(b"bad")):
                with self.subTest(node=node, value=value):
                    with self.assertRaisesRegex(ValueError, "canvas_data.*Load Canvas.*Clear"):
                        execute(node, value)

    @unittest.skipUnless(Image, "requires the ComfyUI Python dependencies")
    def test_empty_and_painted_masks(self):
        data = io.BytesIO()
        Image.new("RGB", (300, 150), "red").save(data, "PNG")
        raw = data.getvalue()
        legacy = json.dumps({"data_url": base64.encodebytes(raw).decode()})
        for node in nodes["NODE_CLASS_MAPPINGS"]:
            for value, painted in [(None, False), ("", False), ('{"data_url":""}', False),
                                   (payload(raw), True), (legacy, True)]:
                with self.subTest(node=node, painted=painted):
                    result = execute(node, value)
                    self.assertEqual(tuple(result[0].shape), (1, 64, 64, 3))
                    self.assertEqual(len(result[2]), 2 if painted else 1)
                    if node == "AnimaRegionalInpaintCanvas":
                        self.assertEqual(result[5].sum().item(), 4096 if painted else 0)

    @unittest.skipUnless(Image, "requires the ComfyUI Python dependencies")
    def test_damaged_png_is_not_accepted_even_when_pixels_decode(self):
        data = io.BytesIO()
        Image.new("RGB", (64, 64), "red").save(data, "PNG")
        raw = data.getvalue()
        # A missing IEND checksum and an invalid IDAT checksum can both be
        # overlooked by a normal pixel read.
        bad_crc = raw[:-13] + bytes([raw[-13] ^ 1]) + raw[-12:]
        cases = {
            "truncated": payload(raw[:-1]),
            "bad_crc": payload(bad_crc),
            "invalid_base64": payload(raw).replace("iVB", "!iVB"),
            "invalid_header": payload(raw).replace("data:image/png;base64", "broken"),
        }
        for node in nodes["NODE_CLASS_MAPPINGS"]:
            for case, value in cases.items():
                with self.subTest(node=node, case=case):
                    with self.assertRaisesRegex(ValueError, "canvas_data.*Load Canvas.*Clear"):
                        execute(node, value)
