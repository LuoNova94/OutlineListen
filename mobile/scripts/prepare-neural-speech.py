#!/usr/bin/env python3
"""Install the pinned, local Kokoro resources needed by the native builds."""

import argparse
import hashlib
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
import wave
from zipfile import ZipFile


MOBILE = Path(__file__).resolve().parents[1]
MODULE = MOBILE / 'modules' / 'outline-native'
SHERPA = 'https://github.com/k2-fsa/sherpa-onnx/releases/download'
MODEL = 'https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_1/resolve/1355334'
MODEL_HASHES = {
    'model.int8.onnx': '05d793700b0b507f760c183c0e39bdd6a97b43d32fdc7bf7b54a5179f1b11222',
    'voices.bin': 'e64a5a581d8c2a350d848f51c3121657cd83aa07ed6109172177345874a7244c',
    'tokens.txt': '931ab2df2400cd65d580a22402024c2347ced8ae9ea300e545144b1aacc48e14',
    'lexicon-us-en.txt': '7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14',
    'lexicon-zh.txt': 'fea060803db3e59193987f1a3436f56917bda09f3b3595b6588e46ae60cebf93',
    'date-zh.fst': 'eb8aa079ae3cb81d8f4404992f39d61a0cb990947512b5b8d1e54d1f6980e718',
    'number-zh.fst': '743f402181fcfebf76cc2f0546b71fa26476e626fbe4e460fb7b4c3a7a8bd5bd',
    'phone-zh.fst': '1ac2b6fa56b1442320c4de7db08353bab8963a2b57f365eebcdd3a2d3562f8d7',
    'LICENSE': 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
}
IOS_NAME = 'sherpa-onnx-v2.0.4-ios-shared-onnxruntime-static.xcframework.zip'
IOS_HASH = '0b32e79eb69e2bca443ec173a84045e91415293eb772abc64822097f0d5d5c15'
ANDROID_NAME = 'sherpa-onnx-static-link-onnxruntime-2.0.4.aar'
ANDROID_HASH = '0a8a733aeec4da28f0a22375606ee1c7d8b9c7125babd707a9a0d4e3a3975087'
TERMS = Path(__file__).with_name('kokoro-zh-terms.txt')


def verified(path, digest):
    if path.is_file():
        with path.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() == digest:
                return path
    raise ValueError(f'文件缺失或 SHA-256 校验失败: {path}')


def fetch(url, path, digest):
    if path.is_file():
        return verified(path, digest)
    staged = path.with_name(path.name + '.download')
    try:
        subprocess.run(['curl', '--fail', '--location', '--retry', '2', '--output', staged, url], check=True)
        return verified(staged, digest).rename(path)
    finally:
        staged.unlink(missing_ok=True)


def customize_lexicon(model):
    # Sherpa 2.0.4 uses the last lexicon's maximum phrase length. Merge the
    # full Chinese dictionary in staging so longer upstream words still match.
    lexicon = model / 'lexicon-zh.txt'
    original = lexicon.read_text(encoding='utf-8').splitlines()
    tokens = {row.rsplit(' ', 1)[0] for row in (model / 'tokens.txt').read_text(encoding='utf-8').splitlines()}
    terms = {}
    for number, line in enumerate(TERMS.read_text(encoding='utf-8').splitlines(), 1):
        row = line.partition('#')[0].strip()
        if not row:
            continue
        word, *phones = row.split()
        # Exactly one tone per Han character. Reject unknown tokens because
        # the runtime otherwise skips them without stopping synthesis.
        if (word in terms or not re.fullmatch(r'[\u4e00-\u9fff]{2,}', word)
                or not set(phones) <= tokens
                or not re.fullmatch(r'[^0-9]+[1-5]' * len(word), ''.join(phones))):
            raise ValueError(f'{TERMS.name} 第 {number} 行词条无效或重复: {word}')
        terms[word] = row
    merged = [line for line in original if line.partition(' ')[0] not in terms]
    merged.extend(terms.values())
    lexicon.write_text('\n'.join(merged) + '\n', encoding='utf-8')


def install_clips(model, folder, names, max_frames):
    # Reject missing or incompatible clips before packaging either platform.
    target = model / folder
    target.mkdir()
    for speaker in (5, 90):
        for n in names:
            source = MOBILE / 'assets' / folder / f'{speaker}-{n}.wav'
            with wave.open(str(source), 'rb') as clip:
                if (clip.getparams()[:3] != (1, 2, 24000) or not 4800 <= clip.getnframes() <= max_frames
                        or len(clip.readframes(clip.getnframes())) != clip.getnframes() * 2):
                    raise ValueError(f'读音文件格式错误 {source}')
            shutil.copy2(source, target / source.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('platform', choices=['ios', 'android'])
    parser.add_argument('--model-dir', type=Path, help='Use an existing verified model directory.')
    parser.add_argument('--runtime', type=Path, help='Use an existing verified runtime archive.')
    parser.add_argument('--cache', type=Path, default=MOBILE / '.expo' / 'neural-downloads')
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)

    with TemporaryDirectory() as temp:
        staging = Path(temp)
        model = staging / 'kokoro-zh'
        model.mkdir()
        for name, digest in MODEL_HASHES.items():
            source = (verified(args.model_dir / name, digest) if args.model_dir
                      else fetch(f'{MODEL}/{name}', args.cache / name, digest))
            shutil.copy2(source, model / name)
        customize_lexicon(model)
        install_clips(model, 'ordinal-zh', range(1, 11), 14400)
        install_clips(model, 'letters-en', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 19200)

        vendor = MODULE / args.platform / 'vendor'
        vendor.mkdir(exist_ok=True)
        if args.platform == 'ios':
            runtime = (verified(args.runtime, IOS_HASH) if args.runtime else
                       fetch(f'{SHERPA}/xcframework/{IOS_NAME}', args.cache / IOS_NAME, IOS_HASH))
            subprocess.run(['ditto', '-x', '-k', runtime, staging / 'ios'], check=True)
            xcframework, = (staging / 'ios').glob('*.xcframework')
            shutil.copytree(xcframework, vendor / xcframework.name, dirs_exist_ok=True)
            header = xcframework / 'ios-arm64' / 'SherpaOnnxC.framework' / 'Headers' / 'sherpa-onnx' / 'c-api' / 'c-api.h'
            shutil.copy2(header, vendor / 'c-api.h')
            shutil.copytree(model, vendor / 'kokoro-zh', dirs_exist_ok=True)
        else:
            runtime = (verified(args.runtime, ANDROID_HASH) if args.runtime else
                       fetch(f'{SHERPA}/v2.0.4/{ANDROID_NAME}', args.cache / ANDROID_NAME, ANDROID_HASH))
            with ZipFile(runtime) as aar:
                (vendor / 'sherpa-api.jar').write_bytes(aar.read('classes.jar'))
                for name in aar.namelist():
                    if name.startswith('jni/') and name.endswith('.so'):
                        aar.extract(name, vendor)
            shutil.copytree(model, vendor / 'assets' / 'kokoro-zh', dirs_exist_ok=True)


if __name__ == '__main__':
    main()
