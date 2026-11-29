#!/usr/bin/env python3
"""Regenerates magic-pointer-classes.json, the suggestion-chip category vectors.

Developer tool, not used at run time. Needs openvino, numpy and tokenizers, plus
onnx/text_model.onnx and tokenizer.json from Xenova/clip-vit-base-patch32.
usage: vision-classes.py <text_model.onnx> <tokenizer.json> <output.json>
"""

import json
import sys

import numpy as np
import openvino as ov
from tokenizers import Tokenizer

CLASSES = {
    "math": ["a math problem", "a mathematical equation or formula",
             "a math homework exercise", "an algebra or calculus problem"],
    "code": ["source code in a text editor", "a screenshot of programming code",
             "lines of computer code", "terminal output or a code snippet"],
    "data": ["a chart or graph of data", "a bar chart", "a line graph with axes",
             "a table of numbers", "a spreadsheet"],
    "prose": ["a paragraph of text", "an article or a news story",
              "a screenshot of an email or message", "a block of written English text"],
    "foreign": ["text in a foreign language", "Japanese or Chinese or Korean writing",
                "text in Russian or Arabic"],
    "picture": ["a photo", "a photograph of a place or an object", "a picture of a person or animal",
                "a painting or illustration", "a landscape photo"],
    "ui": ["a user interface with buttons", "a settings screen with toggles",
           "a dialog box or a menu", "a software toolbar or a form"],
}


def main():
    model_path, tokenizer_path, output_path = sys.argv[1:4]
    tokenizer = Tokenizer.from_file(tokenizer_path)
    tokenizer.enable_padding(length=77, pad_id=49407)
    tokenizer.enable_truncation(77)
    model = ov.Core().compile_model(model_path, "CPU")
    output = next(o for o in model.outputs if "text_embeds" in o.names)
    vectors = {}
    for name, prompts in CLASSES.items():
        embeds = []
        for prompt in prompts:
            embed = model({"input_ids": np.array([tokenizer.encode(prompt).ids], np.int64)})[output][0]
            embeds.append(embed / np.linalg.norm(embed))
        mean = np.mean(embeds, 0)
        vectors[name] = [round(float(v), 5) for v in mean / np.linalg.norm(mean)]
    with open(output_path, "w", encoding="utf-8") as file:
        json.dump({"model": "openai/clip-vit-base-patch32", "classes": vectors}, file, separators=(",", ":"))
        file.write("\n")


if __name__ == "__main__":
    main()
