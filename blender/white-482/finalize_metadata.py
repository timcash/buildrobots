"""Measure reviewed white-482 assets and prepare a narrowly allowlisted handoff.

Run only after final rendering, encoding, full QA and visual review are complete:
  python finalize_metadata.py --encoded <encode-dir> --mission <mission-dir> \
      --render-provenance <measured-render-provenance.json>

No render, encode, frontend edit, public-media write, Git operation or publication
is performed. ffprobe reads container metadata; qa.py owns full decoded checks.
The nine nonpublic masters and selected final contact sheets are copied here.
The nine existing manifest.master records remain original-source provenance;
new white intermediates have a separate whiteRenderProvenance record. Only the
public H-frame master and all shipped renditions receive new measured metadata.
Audit/plan JSON is sanitized/normalized to LF. Rendering scripts are never edited.
The publication allowlist hashes actual LF text bytes and final binary bytes,
never LFS pointers. Public destination hashes are expected values until installed;
--verify-installed additionally checks those destinations without changing them.

Required render-provenance JSON: status='PASS', blenderVersion, device, and
scenes={key: {sceneSha256, frames, samples, denoiser}} for all 21 plan jobs.
`frames` is the actual completed count including each planned closure frame.
Additional measured fields are retained if they contain no private paths.
"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
PREFIX = 'blender/buildrobots/white-482'
SITE = 'buildrobots/v1'
IDS = ('servomotor', 'reducer', 'ethercat-servo-drive', 'industrial-camera',
       'industrial-fiber-laser', 'ai-chips', 'batteries', 'rosie', 'rosie-tasks')
ALL_IDS = (*IDS, 'h-frame')
RECIPES = ('make_white.py', 'plan.py', 'render_white.py', 'deliver.py',
           'compose_mission.py', 'qa.py', 'quality_sweep.py', 'verify_frames.py',
           'verify_resize.py', 'remote.ps1', 'finalize_metadata.py')
FLAGS = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
SHA = re.compile(r'^[0-9a-f]{64}$')
PRIVATE = re.compile(r'(?i)(?:(?<!\w)[a-z]:[/\\]|/[U]sers/|/[h]ome/|\\\\[\w.-]+\\|'
                     r'(?<![:/\w])/{2,}[\w.-]+/|'
                     r'-----BEGIN [A-Z ]*PRIVATE KEY-----|ssh-(?:rsa|ed25519) AAAA)')
# Only recipe text may contain the conventional render scratch/tool root.
# Personal paths and all absolute paths in measured records remain prohibited.
RECIPE_RENDER_ROOT = re.compile(r'(?i)(?<![\w])[C]:/+amr-render(?=/|[<>\s\"\']|$)')


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def read_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def public_text(value, label, recipe=False):
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    if recipe:
        # Covers slash, backslash and escaped PowerShell-regex spellings without
        # making a general exception for drive letters, user directories or keys.
        text = RECIPE_RENDER_ROOT.sub('<render-root>', text.replace('\\', '/'))
    require(not PRIVATE.search(text), f'{label}: private absolute path or key; sanitize before finalizing')
    return value


def write_json(path, value):
    public_text(value, Path(path).name)
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.partial')
    temporary.write_text(json.dumps(value, indent=2, ensure_ascii=False, allow_nan=False) + '\n',
                         encoding='utf-8', newline='\n')
    os.replace(temporary, path)


def relative(value):
    path = PurePosixPath(value)
    require(not path.is_absolute() and '..' not in path.parts and '\\' not in value and ':' not in value,
            f'Not a repository-relative path: {value}')
    return path.as_posix()


def local(relative_path):
    path = (HERE / relative(relative_path)).resolve()
    require(path.is_relative_to(HERE), 'Destination escaped white-482')
    return path


def pin(path):
    path = Path(path)
    require(path.is_file(), f'Missing final file: {path.name}')
    with path.open('rb') as stream:
        require(not stream.read(128).startswith(b'version https://git-lfs.github.com/spec/'),
                f'{path.name}: materialize the LFS content first')
    return {'bytes': path.stat().st_size, 'sha256': sha(path)}


def probe(path, ffprobe):
    command = [ffprobe, '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(path)]
    result = subprocess.run(command, check=True, capture_output=True, creationflags=FLAGS)
    data = json.loads(result.stdout)
    require(len(data['streams']) == 1 and data['streams'][0]['codec_type'] == 'video',
            f'{Path(path).name}: expected one silent video stream')
    return data['streams'][0], data['format']


def video_metadata(path, ffprobe):
    stream, container = probe(path, ffprobe)
    require(stream['codec_name'] == 'h264' and stream['pix_fmt'] == 'yuv420p',
            f'{path.name}: not H.264/yuv420p')
    require(stream['r_frame_rate'] == '24/1' and stream['avg_frame_rate'] == '24/1',
            f'{path.name}: not constant 24 fps')
    # Match the existing manifest's stream bit_rate, not container overhead.
    require(str(stream.get('bit_rate', '')).isdigit(), f'{path.name}: measured stream bitrate unavailable')
    require(str(stream.get('nb_frames', '')).isdigit(), f'{path.name}: measured frame count unavailable')
    duration = float(container['duration'])
    require(math.isfinite(duration) and duration > 0, f'{path.name}: invalid duration')
    return {**pin(path), 'codec': stream['codec_name'], 'profile': stream['profile'],
            'pixelFormat': stream['pix_fmt'], 'width': int(stream['width']), 'height': int(stream['height']),
            'fps': stream['r_frame_rate'], 'duration': duration, 'bitRate': int(stream['bit_rate']),
            'frames': int(stream['nb_frames'])}


def poster_metadata(path, ffprobe, video):
    stream, _ = probe(path, ffprobe)
    require(stream['codec_name'] == 'mjpeg', f'{path.name}: expected JPEG poster')
    require((stream['width'], stream['height']) == (video['width'], video['height']),
            f'{path.name}: poster dimensions differ from video')
    measured = pin(path)
    return {'posterBytes': measured['bytes'], 'posterSha256': measured['sha256']}


def preserve_copy(source, destination):
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    expected = pin(source)
    if destination.exists():
        require(pin(destination) == expected, f'{destination.name}: existing retained copy differs; do not overwrite')
    else:
        temporary = destination.with_name(destination.name + '.partial')
        shutil.copyfile(source, temporary)
        require(pin(temporary) == expected, f'{destination.name}: copy verification failed')
        os.replace(temporary, destination)


def checked_assets(args, previous, plan, qa, visual):
    entries, mission, media, copies, white_masters = {}, {}, {}, [], {}
    by_key = {job['key']: job for job in plan['jobs']}
    require(set(previous) == set(ALL_IDS), 'Manifest component IDs changed; review schema before finalizing')

    def checked(video, poster=None, public=True):
        measured = video_metadata(video, args.ffprobe)
        result = qa['results'].get(video.name, {})
        require(result.get('pass') is True and result.get('sha256') == measured['sha256'],
                f'{video.name}: missing PASS or asset changed since QA')
        require(result.get('frames') == measured['frames'], f'{video.name}: frame count differs from QA')
        if public:
            require(visual['reviewedSha256'].get(video.name) == measured['sha256'],
                    f'{video.name}: not the visually reviewed bytes')
            media[video.name] = {'path': f'{SITE}/public/media/{video.name}', **pin(video)}
        if poster:
            measured.update(poster_metadata(poster, args.ffprobe, measured))
            require(result.get('posterSha256') == measured['posterSha256'],
                    f'{poster.name}: changed since QA')
            require(visual['reviewedSha256'].get(poster.name) == measured['posterSha256'],
                    f'{poster.name}: not the visually reviewed bytes')
            media[poster.name] = {'path': f'{SITE}/public/media/{poster.name}', **pin(poster)}
        return measured

    for name in ALL_IDS:
        desktop, portrait = args.encoded / f'{name}-desktop', args.encoded / f'{name}-portrait'
        master_file = desktop / f'{name}-loop.mp4'
        master_poster = desktop / 'h-frame-poster.jpg' if name == 'h-frame' else None
        master = checked(master_file, master_poster, public=name == 'h-frame')
        master['path'] = 'media/h-frame-loop.mp4' if name == 'h-frame' else f'{PREFIX}/masters/{name}-loop.mp4'
        if master_poster:
            master['poster'] = 'media/h-frame-poster.jpg'
        else:
            copies.append((master_file, local(f'masters/{name}-loop.mp4')))
        require(master['frames'] == by_key[f'{name}-desktop']['loopFrames'], f'{name}: unexpected master count')
        renditions = {}
        for variant in ('small', 'large', 'portrait'):
            old = previous[name]['renditions'][variant]
            stem = f'component-{name}-{variant}'
            require(old['video'] == f'media/{stem}.mp4' and old['poster'] == f'media/{stem}.jpg',
                    f'{stem}: existing URL contract changed')
            folder = portrait if variant == 'portrait' else desktop
            rendition = checked(folder / f'{stem}.mp4', folder / f'{stem}.jpg')
            require(rendition['frames'] == master['frames'], f'{stem}: duration/frame contract changed')
            require((rendition['width'], rendition['height']) == (old['width'], old['height']),
                    f'{stem}: dimensions differ from current URL contract')
            renditions[variant] = {'video': old['video'], 'poster': old['poster'], **rendition}
        if name != 'h-frame':
            white_masters[name] = master
        entries[name] = {'master': master if name == 'h-frame' else previous[name]['master'],
                         'renditions': renditions}
    for stem in ('mission-components-4x', 'mission-components-4x-portrait'):
        measured = checked(args.mission / f'{stem}.mp4', args.mission / f'{stem}.jpg')
        require(measured['frames'] == 414 and abs(measured['duration'] - 17.25) < 0.002,
                f'{stem}: mission cadence changed')
        mission[stem] = {'video': f'media/{stem}.mp4', 'poster': f'media/{stem}.jpg', **measured}
    require(len(media) == 66 and len(copies) == 9, 'Expected 66 public files and nine retained masters')
    return entries, mission, media, copies, white_masters


def scene_provenance(plan, measured):
    require(measured.get('status') == 'PASS', 'Measured render provenance is not PASS')
    require(measured.get('blenderVersion') and measured.get('device'), 'Missing measured renderer/version')
    public_text(measured, 'render provenance')
    scenes = {}
    for job in plan['jobs']:
        key = job['key']
        scene = local(f"scenes-flat/{relative(job['scene'])}")
        report_path = scene.parent / f'{key}-preservation.json'
        report = read_json(report_path)
        public_text(report, report_path.name)
        require(report['key'] == key and report['scene'] == job['scene'], f'{key}: preservation identity mismatch')
        require(report.get('status') == 'PASS' and report.get('sourceUnchanged') is True
                and report.get('portable') is True and report.get('reopened') is True,
                f'{key}: incomplete preservation proof')
        scene_pin = pin(scene)
        require(report['sceneSha256'] == scene_pin['sha256'] and report['bytes'] == scene_pin['bytes'],
                f'{key}: scene changed since preservation check')
        actual = measured['scenes'][key]
        require(actual['sceneSha256'] == scene_pin['sha256'] and actual['frames'] == len(job['final']),
                f'{key}: measured render record does not match final scene/frame plan')
        require(isinstance(actual.get('samples'), int) and actual['samples'] > 0 and actual.get('denoiser'),
                f'{key}: missing measured samples/denoiser')
        require(SHA.fullmatch(report['sourceSha256']), f'{key}: invalid original source hash')
        name = key.rsplit('-', 1)[0]
        background = {'filmTransparent': True, 'composite': 'straight native alpha over #ffffff'}
        if name in {'rosie', 'rosie-tasks'}:
            receiver = 'Studio | shadow receiver'
            require({f'objects/{receiver}/visible/camera', f'objects/{receiver}/shadow_catcher'}
                    <= set(report['changed']), f'{key}: final flat receiver correction missing')
            background['receiver'] = {'name': receiver, 'visibleCamera': False, 'shadowCatcher': False,
                                      'otherRayVisibilityAndMaterial': 'unchanged'}
        elif name == 'h-frame':
            require(report['mode'] == 'ground-hidden-camera', f'{key}: obsolete catcher/trial scene')
            background['receiver'] = {'name': 'Studio ground', 'visibleCamera': False, 'shadowCatcher': False,
                                      'otherRayVisibilityAndMaterial': 'unchanged'}
        elif name in {'ai-chips', 'batteries'}:
            background['receiver'] = {'name': 'Studio ground', 'visibleCamera': False,
                                      'otherRayVisibilityAndMaterial': 'unchanged'}
        scenes[key] = {
            'original': {'path': f"blender/buildrobots/{relative(report['source'])}",
                         'sha256': report['sourceSha256'], 'unchanged': True},
            'current': {'path': f"{PREFIX}/scenes-flat/{job['scene']}", **scene_pin},
            'preservationReport': f'{PREFIX}/{report_path.relative_to(HERE).as_posix()}',
            'backgroundMode': report['mode'], 'backgroundPolicy': background, 'changed': report['changed'],
            'removedOverlays': report['removedOverlays'], 'remainingLabels': report['remainingLabels'],
            'cameraAttachedKept': report['cameraAttachedKept'], 'render': actual,
            'framePlan': {'first': job['final'][0], 'last': job['final'][-1],
                          'renderedFrames': len(job['final']), 'loopFrames': job['loopFrames']},
        }
    require(len(scenes) == 21 and set(measured['scenes']) == set(scenes), 'Expected exactly 21 final scene jobs')
    return scenes


def encoding_provenance(previous, entries, qa):
    overrides = read_json(HERE / 'encoding-overrides.json')
    comparison = read_json(HERE / 'encoding-quality-comparison.json')
    public_text(overrides, 'encoding overrides')
    public_text(comparison, 'encoding quality comparison')
    require(set(overrides) == {'smallCrf'} and isinstance(overrides['smallCrf'], dict),
            'Expected only the reviewed smallCrf override map')
    require(set(comparison) == {f'{name}-small' for name in overrides['smallCrf']},
            'Quality comparison and selected override sets differ')
    for name, crf in overrides['smallCrf'].items():
        require(name in IDS and type(crf) is int and crf in (24, 23, 22),
                f'{name}: override is outside the bounded CRF 24/23/22 sweep')
        row = comparison[f'{name}-small']
        final = entries[name]['renditions']['small']
        result = qa['results'][f'component-{name}-small.mp4']
        require(row['originalCrf'] == 27 and row['selectedCrf'] == crf
                and row['acceptanceCeiling'] == 4 and row['nativeParameters'] == 'unchanged',
                f'{name}: quality record changes the approved encoding scope or ceiling')
        require(row['maximumBytes'] == previous[name]['master']['bytes']
                and 0 < row['selectedBytes'] == final['bytes'] < row['maximumBytes']
                and row['selectedSha256'] == final['sha256'],
                f'{name}: selected quality bytes/hash/budget differ from final media')
        require(0 <= row['selectedProductMadMax'] <= 4
                and math.isclose(row['selectedProductMadMax'], result['masterProductMadMax'],
                                 rel_tol=0, abs_tol=1e-9),
                f'{name}: selected quality metric differs from final PASS QA')
        require(type(row['originalBytes']) is int and row['originalBytes'] > 0
                and math.isfinite(row['originalProductMadMax']) and row['originalProductMadMax'] >= 0,
                f'{name}: baseline measured quality data missing')
    return {'overrides': overrides, 'qualityComparisons': comparison,
            'policy': 'First passing CRF in bounded 24/23/22 small-rendition sweep; '
                      'unchanged native renders, product-error ceiling 4 and original-master byte bound. '
                      'Only selected encodes ship; raw trial files and failed QA are excluded.'}


def composition_provenance():
    record = read_json(HERE / 'resize-equivalence.json')
    public_text(record, 'resize equivalence')
    require(record.get('status') == 'PASS' and len(record.get('weights', [])) == 5
            and all(item.get('bitIdenticalWeights') is True for item in record['weights']),
            'Sparse Lanczos verification must contain five bit-identical weight comparisons')
    require(record.get('maxPremultipliedDifference') == 0
            and record.get('maxCompositedRgbDifference') == 0
            and record.get('meanCompositedRgbDifference') == 0,
            'Resize verification differs from the reviewed exact-equivalence result')
    relative(record['nativeFrame'])
    require(all(math.isfinite(record[name]) and record[name] > 0
                for name in ('denseSeconds', 'sparseSeconds')), 'Missing measured resize timings')
    return {'resizeEquivalence': record,
            'verificationRecipe': f'{PREFIX}/verify_resize.py',
            'policy': 'Sparse evaluation uses the original Lanczos weights. The reviewed native crop '
                      'has identical premultiplied and composited RGB output. This changes computation '
                      'only; crop, alpha, motion and codec settings are unchanged.'}


def original_source_verification(scenes):
    source = HERE / 'original-source-verification.json'
    if not source.is_file():
        source = HERE / 'validation/original-source-verification.json'
    record = read_json(source)
    require(record.get('status') == 'PASS', 'Original-source verification must PASS')
    fields = ('key', 'originalSha256', 'unchanged', 'removedPresentationObjects')
    rows = [{field: row[field] for field in fields} for row in record['scenes']]
    require(len(rows) == len(scenes) and {row['key'] for row in rows} == set(scenes),
            'Original-source verification must cover each final scene exactly once')
    for row in rows:
        source = scenes[row['key']]
        require(row['unchanged'] is True and row['originalSha256'] == source['original']['sha256']
                and row['removedPresentationObjects'] == len(source['removedOverlays']),
                f"{row['key']}: original-source check differs from preservation proof")
    removed = sum(row['removedPresentationObjects'] for row in rows)
    require(record['removedPresentationObjects'] == removed, 'Removed-overlay total differs')
    return {'status': 'PASS', 'scenes': rows, 'removedPresentationObjects': removed}


def mission_composition_provenance(folder, verified_mission):
    # Called only after checked_assets has matched final QA and visual-review hashes.
    raw = read_json(folder / 'mission-encode.json')
    edges = read_json(folder / 'crop-edge-validation.json')
    require(set(edges) == set(ALL_IDS) and all(type(value) is int and value == 0 for value in edges.values()),
            'Every mission source crop edge must have exactly zero alpha')
    require(raw['edgeAlphaMax'] == edges, 'Mission crop reports disagree')
    fields = ('id', 'crop', 'start', 'end', 'outputFrames', 'slot', 'groupSize')
    items = [{field: item[field] for field in fields} for item in raw['items']]
    require(len(items) == 10 and {item['id'] for item in items} == set(ALL_IDS),
            'Mission composition must cover each component exactly once')
    for item in items:
        require(len(item['crop']) == 4 and all(type(value) is int for value in item['crop'])
                and min(item['crop'][:2]) >= 0 and min(item['crop'][2:]) > 0,
                f"{item['id']}: invalid mission crop")
        require(0 <= item['start'] < item['end'] <= 414
                and item['end'] - item['start'] == item['outputFrames']
                and item['groupSize'] in (1, 2) and 0 <= item['slot'] < item['groupSize'],
                f"{item['id']}: invalid mission timing/slot")
    require(set(raw['outputs']) == {'landscape', 'portrait'}, 'Both mission output records are required')
    outputs = {}
    for layout in ('landscape', 'portrait'):
        stem = 'mission-components-4x' + ('-portrait' if layout == 'portrait' else '')
        output = {field: raw['outputs'][layout][field]
                  for field in ('video', 'sha256', 'bytes', 'composedSafeAreaMin', 'encodingSettings')}
        verified = verified_mission[stem]
        require(output['video'] == stem + '.mp4' and verified['video'] == 'media/' + output['video']
                and output['sha256'] == verified['sha256'] and output['bytes'] == verified['bytes'],
                f'{layout}: mission composition record is stale against final approved bytes')
        require(output['composedSafeAreaMin'] == 255, f'{layout}: source text-safe area is not pure white')
        outputs[layout] = output
    clean = {'status': 'PASS', 'edgeAlphaMax': edges, 'items': items, 'outputs': outputs,
             'validation': 'Output hashes and bytes match final per-file QA and visual approval; '
                           'raw encoder command vectors are intentionally omitted.'}
    public_text(clean, 'mission composition provenance')
    return clean


def mission_encoding_provenance(verified_mission, qa, composition):
    overrides = read_json(HERE / 'mission-encoding-overrides.json')
    comparison = read_json(HERE / 'mission-encoding-quality-comparison.json')
    expected = {'landscape': {'crf': 13, 'forceLastFrameKeyframe': True,
                              'x264Zone': {'startFrame': 240, 'endFrameInclusive': 275, 'bitrateMultiplier': 1.15}},
                'portrait': {'crf': 15, 'forceLastFrameKeyframe': True}}
    require(overrides == {'layouts': expected},
            'Mission quality selection differs from the reviewed CRF13/task-zone and CRF15 candidates')
    require(comparison.get('status') == 'PASS' and comparison.get('originalCrf') == 21
            and comparison.get('selectedCrfByLayout') == {layout: settings['crf'] for layout, settings in expected.items()}
            and comparison.get('forcedKeyframe') == 413
            and comparison.get('nativeAndCompositionParameters') == 'unchanged',
            'Missing passing mission encoding-only comparison')
    gates = {'masterProductMadMax': 5, 'masterContentMadMax': 3, 'posterMadExclusiveMax': 3,
             'seamMadMax': 0.01, 'firstLastPixelMin': 253, 'safeAreaMin': 253}
    require(comparison['acceptance'] == gates, 'Mission acceptance gates changed')
    require(set(comparison['outputs']) == {'landscape', 'portrait'}, 'Missing mission quality comparison')
    metrics = ('masterProductMadMax', 'masterContentMadMax', 'posterMad', 'seamMad',
               'firstMin', 'lastMin', 'safeAreaMin', 'decodedFrames', 'pass',
               'worstProductFrame', 'productPixelCountAtWorst')
    for layout, maximum in (('landscape', 4 * 1024 ** 2), ('portrait', int(2.5 * 1024 ** 2))):
        stem = 'mission-components-4x' + ('-portrait' if layout == 'portrait' else '')
        record, final = comparison['outputs'][layout], verified_mission[stem]
        selected, result = record['selected'], qa['results'][stem + '.mp4']
        require(record['maximumBytes'] == maximum and 0 < final['bytes'] <= maximum,
                f'{layout}: mission download budget exceeded')
        require(selected['sha256'] == final['sha256'] and selected['bytes'] == final['bytes']
                and selected['posterSha256'] == final['posterSha256'],
                f'{layout}: selected mission hash/bytes differ from final reviewed media')
        require(all(selected[field] == result[field] for field in metrics) and selected['pass'] is True,
                f'{layout}: selected mission metrics differ from final PASS QA')
        require(record['encodingSettings'] == expected[layout]
                and composition['outputs'][layout]['encodingSettings'] == expected[layout],
                f'{layout}: composition encoding settings differ from the selected recipe configuration')
        require(SHA.fullmatch(record['original']['sha256']) and record['original']['bytes'] > 0,
                f'{layout}: original mission comparison measurements missing')
    public_text(comparison, 'mission encoding comparison')
    return {'overrides': overrides, 'qualityComparison': comparison,
            'policy': 'Only encoder quality changes: per-layout CRF, forced frame-413 keyframe, and a '
                      'landscape bitrate multiplier of 1.15 over the complete task-station sequence '
                      '(frames 240-275 inclusive). Native frames, composition, '
                      'cadence, codec format, numerical QA gates and download budgets are unchanged.'}


def allowlist_entry(path, kind):
    path = Path(path)
    require(path.resolve().is_relative_to(HERE), 'Allowlisted source escaped white-482')
    if path.suffix in {'.py', '.ps1', '.json', '.md'} or path.name in {'.gitattributes', '.gitignore'}:
        data = path.read_bytes()
        require(b'\r' not in data and not data.startswith(b'\xef\xbb\xbf'),
                f'{path.name}: normalize to UTF-8/LF before hashing; helper does not edit rendering scripts')
        public_text(data.decode('utf-8'), path.name, recipe=kind == 'recipe')
    return {'path': f'{PREFIX}/{path.relative_to(HERE).as_posix()}', 'kind': kind, **pin(path)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--encoded', type=Path, required=True)
    parser.add_argument('--mission', type=Path, required=True)
    parser.add_argument('--render-provenance', type=Path, required=True)
    parser.add_argument('--ffprobe', default='ffprobe')
    parser.add_argument('--verify-installed', action='store_true')
    args = parser.parse_args()
    previous = read_json(REPO / SITE / 'src/data/component-media.json')
    plan = read_json(HERE / 'plan.json')
    qa = read_json(args.encoded / 'qa.json')
    visual = read_json(args.encoded / 'visual-review.json')
    require(qa.get('status') == visual.get('status') == 'PASS', 'Final QA and visual review must both PASS')
    scenes = scene_provenance(plan, read_json(args.render_provenance))
    originals = original_source_verification(scenes)
    entries, mission, media, copies, white_masters = checked_assets(args, previous, plan, qa, visual)
    encoding = encoding_provenance(previous, entries, qa)
    composition = composition_provenance()
    composition['mission'] = mission_composition_provenance(args.mission, mission)
    mission_encoding = mission_encoding_provenance(mission, qa, composition['mission'])
    if args.verify_installed:
        for item in media.values():
            require(pin(REPO / item['path']) == {k: item[k] for k in ('bytes', 'sha256')},
                    f"{Path(item['path']).name}: public bytes not installed or changed")
    # Preflight recipe text before retaining anything; never modify these scripts.
    recipe_entries = [allowlist_entry(HERE / name, 'recipe') for name in RECIPES]
    audit = read_json(HERE / 'audit/scene-audit.json')
    clean_audit = [{k: item[k] for k in ('id', 'variant', 'sha256', 'frames', 'dimensions', 'samples')
                    if k in item} for item in audit]
    require(len(clean_audit) == 20, 'Expected 20 audited original component/production scenes')
    # All measured content checks above finish before these permitted local writes.
    for source, destination in copies:
        preserve_copy(source, destination)
    write_json(HERE / 'audit/scene-audit.json', clean_audit)
    write_json(HERE / 'plan.json', plan)
    write_json(HERE / 'encoding-overrides.json', encoding['overrides'])
    write_json(HERE / 'encoding-quality-comparison.json', encoding['qualityComparisons'])
    write_json(HERE / 'resize-equivalence.json', composition['resizeEquivalence'])
    write_json(HERE / 'mission-encoding-overrides.json', mission_encoding['overrides'])
    write_json(HERE / 'mission-encoding-quality-comparison.json', mission_encoding['qualityComparison'])
    for item in scenes.values():
        report = REPO / item['preservationReport']
        write_json(report, read_json(report))
    write_json(HERE / 'provenance/scenes.json', scenes)
    write_json(HERE / 'provenance/white-render-masters.json',
               {'role': 'Current white render intermediates; original manifest.master provenance is unchanged',
                'whiteRenderProvenance': white_masters})
    write_json(HERE / 'provenance/render.json', read_json(args.render_provenance))
    write_json(HERE / 'provenance/mission-composition.json', composition['mission'])
    write_json(HERE / 'validation/original-source-verification.json', originals)
    write_json(HERE / 'validation/mission/crop-edge-validation.json', composition['mission']['edgeAlphaMax'])
    historical_path = HERE / 'provenance/historical-component-media.json'
    if not historical_path.exists():
        require(not any(PREFIX in entry['master']['path'] for entry in previous.values()),
                'Manifest already updated; provide original historical snapshot before finalization')
        write_json(historical_path, {'status': 'HISTORICAL - superseded by white-482', 'entries': previous})
    write_json(HERE / 'validation/qa.json', qa)
    write_json(HERE / 'validation/visual-review.json',
               {'status': 'PASS', 'reviewedSha256': {name: item['sha256'] for name, item in sorted(media.items())}})
    # Keep only current decoded contact sheets, never raw frame caches or trial previews.
    evidence = []
    for name in ALL_IDS:
        for variant in ('large', 'portrait'):
            stem = f'component-{name}-{variant}'
            folder = args.encoded / f"{name}-{'portrait' if variant == 'portrait' else 'desktop'}" / 'qa'
            target = HERE / 'evidence' / f'{stem}-contact.png'
            preserve_copy(folder / target.name, target)
            evidence.append(target)
    for stem in mission:
        target = HERE / 'evidence' / f'{stem}-contact.png'
        preserve_copy(args.mission / target.name, target)
        evidence.append(target)
    updates = {
        'status': 'MEASURED - final QA and visual review PASS; frontend integration is separate',
        'manifestTarget': f'{SITE}/src/data/component-media.json',
        'entries': entries, 'whiteRenderProvenance': white_masters,
        'encodingProvenance': encoding,
        'compositionProvenance': composition,
        'missionEncodingProvenance': mission_encoding,
        'originalSourceVerification': originals,
        'mission': mission, 'publicFilePins': dict(sorted(media.items())),
        'sources': scenes,
        'testPins': {'componentMasters': {name: {k: entries[name]['master'][k] for k in ('sha256', 'bytes')}
                                          for name in ('ai-chips', 'batteries')},
                     'missionFiles': {name: {k: item[k] for k in ('sha256', 'bytes')}
                                      for name, item in sorted(media.items()) if name.startswith('mission-')}},
        'pathSemantics': {'master': 'Nine non-H-frame records are preserved original-source metadata, '
                                     'including their existing paths and hashes. Only the public H-frame '
                                     'master record is updated.',
                          'whiteRenderProvenance': 'Nine current white intermediate paths are '
                                                   'repository-relative and nonpublic.',
                          'renditions': 'All video/poster URLs retain their existing public-relative paths.',
                          'sources': 'All original/current native scene paths are repository-relative.'},
        'historical': {'componentMedia': f'{PREFIX}/provenance/historical-component-media.json',
                       'missionComposition': 'blender/buildrobots/mission-480/evidence/composition-sources.json',
                       'note': 'Original source-master metadata and upstream links remain original provenance. '
                               'Prior rendition/mission hashes, studio field and translucent wash describe '
                               'historical editions, not the current shipped white-482 media.'},
    }
    write_json(HERE / 'media-entry-updates.json', updates)
    retained = [('README.md', 'documentation'), ('.gitattributes', 'recipe-input'), ('.gitignore', 'recipe-input'),
                ('plan.json', 'recipe-input'), ('audit/scene-audit.json', 'source-audit'),
                ('encoding-overrides.json', 'recipe-input'),
                ('encoding-quality-comparison.json', 'quality-selection'),
                ('resize-equivalence.json', 'compositing-validation'),
                ('mission-encoding-overrides.json', 'recipe-input'),
                ('mission-encoding-quality-comparison.json', 'quality-selection'),
                ('ASSET-SOURCES-integration.md', 'integration-note'), ('media-entry-updates.json', 'metadata'),
                ('provenance/scenes.json', 'provenance'), ('provenance/render.json', 'provenance'),
                ('provenance/mission-composition.json', 'provenance'),
                ('provenance/white-render-masters.json', 'provenance'),
                ('provenance/historical-component-media.json', 'historical-provenance'),
                ('validation/qa.json', 'validation'), ('validation/visual-review.json', 'validation'),
                ('validation/original-source-verification.json', 'validation'),
                ('validation/mission/crop-edge-validation.json', 'validation')]
    files = recipe_entries + [allowlist_entry(HERE / name, kind) for name, kind in retained]
    for job in plan['jobs']:
        scene = local(f"scenes-flat/{job['scene']}")
        files += [allowlist_entry(scene, 'final-native-scene'),
                  allowlist_entry(scene.parent / f"{job['key']}-preservation.json", 'preservation-report')]
    files += [allowlist_entry(destination, 'nonpublic-master') for _, destination in copies]
    files += [allowlist_entry(path, 'final-contact-sheet') for path in evidence]
    files += [{'kind': 'public-media', **item} for item in media.values()]
    require(len({item['path'] for item in files}) == len(files), 'Duplicate publication target')
    source_files = [item for item in files if item['kind'] != 'public-media']
    public_files = [item for item in files if item['kind'] == 'public-media']
    by_kind = {}
    for item in files:
        category = by_kind.setdefault(item['kind'], {'files': 0, 'bytes': 0})
        category['files'] += 1
        category['bytes'] += item['bytes']
    allowlist = {
        'status': 'VERIFIED INSTALLED BYTES' if args.verify_installed else 'REVIEWED BYTES - public installation pending',
        'textEncoding': 'UTF-8 without BOM; LF; all text hashes are taken after normalization',
        'files': sorted(files, key=lambda item: item['path']),
        'counts': {'publicMedia': 66, 'nonpublicMasters': 9, 'nativeScenes': 21,
                   'preservationReports': 21, 'contactSheets': len(evidence),
                   'sourcePackageFiles': len(source_files), 'totalAllowlistedFiles': len(files)},
        'sizes': {'sourcePackageBytes': sum(item['bytes'] for item in source_files),
                  'publicMediaBytes': sum(item['bytes'] for item in public_files),
                  'totalAllowlistedBytes': sum(item['bytes'] for item in files),
                  'scope': 'Uncompressed materialized bytes of the explicit files list; source package '
                           'includes nonpublic masters, scenes, recipes, documentation and evidence. '
                           'The allowlist itself and separate frontend edits are not counted.'},
        'byKind': dict(sorted(by_kind.items())),
        'excluded': ['raw rendered frame caches', 'trial scenes/frames', 'temporary staging folders',
                     'process logs', 'machine-specific command records', 'private machine/key paths'],
        'note': 'Explicit list only; never recursively stage white-482. The allowlist excludes its own hash '
                'to avoid self-reference. Frontend edits and its ASSET-SOURCES.md integration are owned separately.',
    }
    write_json(HERE / 'publication-allowlist.json', allowlist)
    print('FINAL METADATA: 10 component entries, 66 public pins, 9 retained masters, 21 scene variants.')
    print('Review media-entry-updates.json and publication-allowlist.json; no frontend or public media was changed.')


if __name__ == '__main__':
    main()
