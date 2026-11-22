"""Prove sparse Lanczos uses the original weights and preserves rendered pixels."""
import argparse
import json
from pathlib import Path
import time
from compose_mission import np, read_png, resize_premultiplied, lanczos_matrix

def original_matrix(src, dst):
    scale = dst / src
    support = 3 * max(1.0, 1 / scale)
    centers = (np.arange(dst) + 0.5) / scale
    reach = int(np.ceil(support)) + 1
    index = np.floor(centers)[:, None].astype(int) + np.arange(-reach, reach + 1)[None, :]
    x = (index + 0.5 - centers[:, None]) * min(scale, 1.0)
    weight = np.sinc(x) * np.sinc(x / 3) * (np.abs(x) < 3)
    weight[(index < 0) | (index >= src)] = 0
    weight /= weight.sum(axis=1, keepdims=True)
    matrix = np.zeros((dst, src), np.float32)
    rows = np.repeat(np.arange(dst), index.shape[1])
    valid = weight.ravel() != 0
    np.add.at(matrix, (rows[valid], index.ravel()[valid]), weight.ravel()[valid])
    return matrix

def original_resize(rgba, w, h):
    alpha = rgba[..., 3:4].astype(np.float32) / 255
    premul = np.concatenate((rgba[..., :3].astype(np.float32) * alpha, alpha * 255), axis=2)
    rows, cols = original_matrix(rgba.shape[0], h), original_matrix(rgba.shape[1], w)
    image = np.tensordot(rows, premul, axes=(1, 0))
    return np.clip(np.tensordot(image, cols, axes=(1, 1)).transpose(0, 2, 1), 0, 255)

def white(image):
    return np.clip(np.rint(image[..., :3] + 255 - image[..., 3:4]), 0, 255).astype(np.int16)

p = argparse.ArgumentParser()
p.add_argument('--frames', type=Path, required=True)
p.add_argument('--out', type=Path, required=True)
a = p.parse_args()
weights = []
for src, dst in ((720, 180), (588, 430), (1280, 670), (786, 470), (31, 55)):
    same = np.array_equal(original_matrix(src, dst), lanczos_matrix(src, dst))
    assert same
    weights.append({'source': src, 'destination': dst, 'bitIdenticalWeights': same})
image = read_png(a.frames / 'servomotor-portrait/frame_0145.png')[134:722]
start = time.perf_counter(); old = original_resize(image, 384, 314); dense_seconds = time.perf_counter() - start
start = time.perf_counter(); new = resize_premultiplied(image, 384, 314); sparse_seconds = time.perf_counter() - start
pixel_error = np.abs(white(old) - white(new))
record = {'status': 'PASS', 'weights': weights, 'nativeFrame': 'servomotor-portrait/frame_0145.png',
          'outputSize': [384, 314], 'maxPremultipliedDifference': float(np.abs(old - new).max()),
          'maxCompositedRgbDifference': int(pixel_error.max()), 'meanCompositedRgbDifference': float(pixel_error.mean()),
          'denseSeconds': dense_seconds, 'sparseSeconds': sparse_seconds}
assert record['maxCompositedRgbDifference'] <= 1
a.out.write_text(json.dumps(record, indent=2) + '\n', newline='\n')
print(json.dumps(record, indent=2))
