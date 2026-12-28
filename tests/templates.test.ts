import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { drawCards, type Art } from '../src/cards';
import { changeTemplate, newCard, newProject, templates, type Media } from '../src/model';
import { cardImageIds, renderParameters, templateGroups, validTemplateValues } from '../src/templates/catalog';
import { renderExport, type ExportJob } from '../server/export';
import { renderTransparent } from '../server/export-overlay';
import { ffmpeg, run } from '../server/process';
import { isCaptionBarConfig, parseCaptionSegments } from '../src/captions';
import { isChapterBarConfig } from '../src/chapters';
import { isProjectTheme, parseThemePatch, resolveTheme, themeFromPreset } from '../src/theme';

const media: Media = { id: 'original', name: 'motion.mp4', width: 320, height: 180, frames: 600,
  rate: { num: 30, den: 1 }, audio: false, proxy: false, waveform: [] };
const imported = templateGroups.flatMap(group => group.templates).filter(id => templates[id].renderer !== 'basic');

test('all 11 custom templates have controls and independent visible Canvas output in both aspect ratios', () => {
  assert.deepEqual(templateGroups.map(group => [group.id, group.templates.length]),
    [['headline', 4], ['data', 3], ['process', 1], ['showcase', 6]]);
  assert.equal(new Set(imported).size, 11);
  for (const [width, height] of [[480, 270], [270, 480]]) {
    const project = newProject({ ...media, width, height });
    const canvas = createCanvas(width, height);
    const source = createCanvas(width, height);
    source.getContext('2d').fillStyle = '#347ae0';
    source.getContext('2d').fillRect(0, 0, width, height);
    const ctx = canvas.getContext('2d');
    const seen = new Set<string>();
    for (const id of imported) {
      const card = newCard(project, id, 0);
      const info = templates[id];
      assert.ok(info.controls?.length && info.primary, id);
      const params = renderParameters(id, card.title, card.detail, card.params);
      assert.equal(params[info.primary], card.title);
      assert.equal(validTemplateValues(id, { unknown: 'invalid' }), false);
      const migrated = changeTemplate(newCard(project, 'headline', 0), id);
      assert.equal(migrated.title, card.title);
      const frame = Math.floor((card.start + card.end) * .52);
      project.cards = [card];
      const regions = drawCards(ctx as unknown as CanvasRenderingContext2D, project, frame, new Map(),
        { original: { source, width, height } });
      assert.equal(regions[0]?.id, card.id, id);
      assert.ok(regions[0].width > 0 && regions[0].height > 0, id);
      const pixels = ctx.getImageData(0, 0, width, height).data;
      let occupied = 0;
      for (let index = 3; index < pixels.length; index += 4) if (pixels[index]) occupied++;
      assert.ok(occupied > 120, `${id} ${width}x${height} visible pixels: ${occupied}`);
      seen.add(createHash('sha256').update(pixels).digest('hex'));
    }
    assert.equal(seen.size, 11);
  }
});

test('pop and split use attached images and split can swap sides', () => {
  const project = newProject(media);
  const canvas = createCanvas(320, 180);
  const ctx = canvas.getContext('2d');
  function solid(color: string): Art {
    const source = createCanvas(80, 80);
    source.getContext('2d').fillStyle = color;
    source.getContext('2d').fillRect(0, 0, 80, 80);
    return { source, width: 80, height: 80 };
  }
  const picture = randomUUID();
  const images = new Map([[picture, solid('#ff0000')]]);
  const original = solid('#0000ff');
  const pixel = (x: number) => [...ctx.getImageData(x, 90, 1, 1).data];
  for (const template of ['core-pop', 'core-split'] as const) {
    const card = newCard(project, template, 0);
    card.params = { picture };
    assert.deepEqual(cardImageIds(card), [picture]);
    assert.ok(validTemplateValues(template, card.params));
    project.cards = [card];
    const draw = () => drawCards(ctx as unknown as CanvasRenderingContext2D, project, 30, images, { original });
    draw();
    assert.deepEqual(pixel(template === 'core-pop' ? 160 : 240), [255, 0, 0, 255]);
    if (template === 'core-split') {
      assert.deepEqual(pixel(80), [0, 0, 255, 255]);
      card.params.reverse = true;
      draw();
      assert.deepEqual(pixel(80), [255, 0, 0, 255]);
      assert.deepEqual(pixel(240), [0, 0, 255, 255]);
    }
  }
});

test('one MP4 can export all custom templates, including original and shorter alternate presenter video', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xroll-templates-'));
  try {
    const input = join(directory, 'source.mp4');
    const alternate = join(directory, 'attached.mp4');
    const output = join(directory, 'out.mp4');
    await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=320x180:r=30:d=2',
      '-f', 'lavfi', '-i', 'color=blue:s=320x180:r=30:d=20', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', input]);
    await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=green:s=320x180:r=30:d=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', alternate]);
    const project = newProject({ ...media, frames: 660 });
    project.cards = imported.map((template, i) => {
      const start = i * 12;
      return { ...newCard(project, template, start), end: start + 10, animationEnd: start + 10 };
    });
    const originalRoam = project.cards.find(card => card.template === 'presenter-roam')!;
    const params = { route: '0 中间 圆形', entrance: 'window', exit: 'window', background: 'dark' };
    originalRoam.params = params;
    const alternateRoam = { ...newCard(project, 'presenter-roam', imported.length * 12), end: imported.length * 12 + 10,
      animationEnd: imported.length * 12 + 10, params, video: 'alternate' };
    project.cards.push(alternateRoam);
    const job: ExportJob = { id: 'templates', stage: 'prepare', progress: 0 };
    await renderExport({ project, input, output, work: join(directory, 'work'), asset: () => '',
      job, signal: new AbortController().signal,
      videoSources: { alternate: { input: alternate, media: { ...media, id: 'alternate', frames: 30 } } } });
    assert.equal(job.stage, 'done');
    assert.equal(job.metrics?.activeFrames, (imported.length + 1) * 10);
    const split = project.cards.find(card => card.template === 'core-split')!;
    const sample = await run(ffmpeg, ['-v', 'error', '-i', output, '-vf',
      `select='eq(n,${split.start + 4})',format=rgb24,crop=1:1:80:90`, '-frames:v', '1', '-f', 'rawvideo', '-']);
    assert.ok(sample[2] > 200 && sample[0] < 35 && sample[1] < 35, `split original: ${sample}`);
    const first = originalRoam.start + 4, second = alternateRoam.start + 4;
    const center = await run(ffmpeg, ['-v', 'error', '-i', output, '-vf',
      `select='eq(n,${first})+eq(n,${second})',format=rgb24,crop=1:1:160:90`, '-fps_mode', 'passthrough',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    assert.equal(center.length, 6);
    assert.ok(center[2] > 200 && center[0] < 35 && center[1] < 35, `original source at ${first}: ${center.subarray(0, 3)}`);
    assert.ok(center[4] > 95 && center[3] < 35 && center[5] < 35, `alternate at ${second}: ${center.subarray(3)}`);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('project theme presets style core cards, support per-card overrides, and invalidate overlay cache', { timeout: 60000 }, async () => {
  const swiss = themeFromPreset('swiss');
  const tech = themeFromPreset('tech');
  assert.equal(isProjectTheme(swiss), true);
  assert.equal(isProjectTheme({ ...swiss, accent: 'red' }), false);

  const renderHash = (theme: ReturnType<typeof themeFromPreset>, useTheme: boolean) => {
    const project = newProject({ ...media, width: 480, height: 270, frames: 90 });
    project.theme = theme;
    const card = newCard(project, 'core-metric', 0);
    card.params = { useTheme, accent: '#e11d48', surface: '#18181b', ink: '#fafafa', muted: '#a1a1aa' };
    project.cards = [card];
    const canvas = createCanvas(480, 270);
    drawCards(canvas.getContext('2d') as unknown as CanvasRenderingContext2D, project, 15, new Map());
    return createHash('sha256').update(canvas.getContext('2d').getImageData(0, 0, 480, 270).data).digest('hex');
  };

  assert.notEqual(renderHash(swiss, true), renderHash(tech, true));
  assert.equal(renderHash(swiss, false), renderHash(tech, false));

  const directory = await mkdtemp(join(tmpdir(), 'xroll-theme-cache-'));
  try {
    const cache = join(directory, 'cache');
    const shortMedia: Media = { ...media, width: 320, height: 180, frames: 20 };
    const project = newProject(shortMedia);
    project.theme = swiss;
    const card = { ...newCard(project, 'core-metric', 2), end: 12, animationEnd: 12 };
    project.cards = [card];
    const w1 = join(directory, 'w1'), w2 = join(directory, 'w2'), w3 = join(directory, 'w3');
    await Promise.all([mkdir(w1), mkdir(w2), mkdir(w3)]);
    const sources = { project, input: '', asset: () => '', work: w1, videoSources: {},
      signal: new AbortController().signal };
    const first = await renderTransparent(sources, join(directory, 'a.mov'), 'mov', cache, () => undefined, () => undefined);
    assert.equal(first.overlayFrames, 11);
    const cached = await renderTransparent({ ...sources, work: w2 },
      join(directory, 'b.mov'), 'mov', cache, () => undefined, () => undefined);
    assert.equal(cached.overlayFrames, 0);
    assert.equal(cached.cacheHits, 2);
    const rethemed = await renderTransparent({ ...sources, project: { ...project, theme: tech }, work: w3 },
      join(directory, 'c.mov'), 'mov', cache, () => undefined, () => undefined);
    assert.equal(rethemed.overlayFrames, 11);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('image template controls validate assets, render uploaded images, and invalidate transparent cache', { timeout: 60000 }, async () => {
  const idA = randomUUID(), idB = randomUUID();
  assert.equal(validTemplateValues('core-media-compare', { leftImage: '', rightImage: idB }), true);
  assert.equal(validTemplateValues('core-media-compare', { leftImage: 'bad-id' }), false);

  const svg = await loadImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#22c55e"/></svg>'));
  assert.equal(svg.width, 64);

  const directory = await mkdtemp(join(tmpdir(), 'xroll-multi-image-'));
  try {
    const cache = join(directory, 'cache');
    const assets = join(directory, 'assets');
    const w1 = join(directory, 'w1'), w2 = join(directory, 'w2'), w3 = join(directory, 'w3');
    await Promise.all([mkdir(assets), mkdir(w1), mkdir(w2), mkdir(w3)]);

    const makePng = async (color: string, file: string) => {
      const c = createCanvas(96, 96);
      const cx = c.getContext('2d');
      cx.fillStyle = color;
      cx.fillRect(0, 0, 96, 96);
      const buf = await c.encode('png');
      await writeFile(file, buf);
      return await loadImage(buf);
    };
    const fileA = join(assets, `${idA}.png`), fileB = join(assets, `${idB}.png`);
    const imgA = await makePng('#ef4444', fileA);
    const imgB = await makePng('#3b82f6', fileB);

    const shortMedia: Media = { ...media, width: 320, height: 180, frames: 24 };
    const project = newProject(shortMedia);
    const compare = { ...newCard(project, 'core-media-compare', 2), end: 12, animationEnd: 12,
      params: { leftImage: idA, rightImage: idB } };
    assert.deepEqual(cardImageIds(compare), [idA, idB]);
    assert.equal(validTemplateValues(compare.template, compare.params), true);

    const canvas = createCanvas(320, 180);
    const drawHash = (card: typeof compare, map: Map<string, Art>) => {
      project.cards = [card];
      drawCards(canvas.getContext('2d') as unknown as CanvasRenderingContext2D, project, card.start + 6, map);
      return createHash('sha256').update(canvas.getContext('2d').getImageData(0, 0, 320, 180).data).digest('hex');
    };
    const artMap = new Map<string, Art>([
      [idA, { source: imgA, width: imgA.width, height: imgA.height }],
      [idB, { source: imgB, width: imgB.width, height: imgB.height }],
    ]);
    assert.notEqual(drawHash(compare, new Map()), drawHash(compare, artMap));

    project.cards = [compare];
    const sources = { project, input: '', asset: (id: string) => join(assets, `${id}.png`), work: w1,
      videoSources: {}, signal: new AbortController().signal };
    const first = await renderTransparent(sources, join(directory, 'a.mov'), 'mov', cache, () => undefined, () => undefined);
    assert.equal(first.overlayFrames, 11);
    const cached = await renderTransparent({ ...sources, work: w2 },
      join(directory, 'b.mov'), 'mov', cache, () => undefined, () => undefined);
    assert.equal(cached.overlayFrames, 0);
    await makePng('#10b981', fileA);
    const updated = await renderTransparent({ ...sources, work: w3 },
      join(directory, 'c.mov'), 'mov', cache, () => undefined, () => undefined);
    assert.equal(updated.overlayFrames, 10);
    assert.equal(updated.cacheHits, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('chapter bar renders across aspect ratios, animates progress, and exports without gaps', { timeout: 60000 }, async () => {
  const valid = {
    enabled: true,
    style: 'bar' as const,
    position: 'top' as const,
    items: [
      { id: 'c1', title: '背景介绍', start: 0 },
      { id: 'c2', title: '实测对比', start: 10 },
    ],
  };
  assert.equal(isChapterBarConfig(valid, 20), true);
  assert.equal(isChapterBarConfig({ ...valid, items: [{ id: 'c1', title: '越界', start: 20 }] }, 20), false);

  for (const style of ['bar', 'pills'] as const) {
    for (const [width, height] of [[480, 270], [270, 480]]) {
      const project = newProject({ ...media, width, height, frames: 20 });
      project.theme = themeFromPreset('tech');
      project.chapters = { ...valid, style, position: style === 'pills' ? 'bottom' : 'top' };
      const canvas = createCanvas(width, height);
      const drawAt = (frame: number) => {
        drawCards(canvas.getContext('2d') as unknown as CanvasRenderingContext2D, project, frame, new Map());
        const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
        let occupied = 0;
        for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) occupied++;
        assert.ok(occupied > 200, `${style} ${width}x${height} pixels: ${occupied}`);
        return createHash('sha256').update(pixels).digest('hex');
      };
      assert.notEqual(drawAt(2), drawAt(15));
    }
  }

  const directory = await mkdtemp(join(tmpdir(), 'xroll-chapters-'));
  try {
    const cache = join(directory, 'cache');
    const w1 = join(directory, 'w1'), w2 = join(directory, 'w2'), w3 = join(directory, 'w3');
    await Promise.all([mkdir(w1), mkdir(w2), mkdir(w3)]);
    const shortMedia: Media = { ...media, width: 320, height: 180, frames: 16 };
    const project = newProject(shortMedia);
    project.chapters = { ...valid, items: [{ id: 'c1', title: '序章', start: 0 }, { id: 'c2', title: '正文', start: 8 }] };
    const sources = { project, input: '', asset: () => '', work: w1, videoSources: {}, signal: new AbortController().signal };
    const first = await renderTransparent(sources, join(directory, 'a.mov'), 'mov', cache, () => undefined, () => undefined);
    assert.equal(first.activeFrames, 16);
    assert.equal(first.overlayFrames, 16);
    const cached = await renderTransparent({ ...sources, work: w2 },
      join(directory, 'b.mov'), 'mov', cache, () => undefined, () => undefined);
    assert.equal(cached.overlayFrames, 0);
    assert.equal(cached.cacheHits, 1);
    const edited = await renderTransparent({
      ...sources,
      work: w3,
      project: { ...project, chapters: { ...project.chapters, items: [{ id: 'c1', title: '新序章', start: 0 }, { id: 'c2', title: '正文', start: 8 }] } },
    }, join(directory, 'c.mov'), 'mov', cache, () => undefined, () => undefined);
    assert.equal(edited.overlayFrames, 16);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('global caption overlay supports semantic highlights, avoids bottom chapter bar, and caches per cue', { timeout: 60000 }, async () => {
  const valid = { enabled: true, preset: 'box' as const, fontSize: 44, bottomMargin: 8, maxLines: 2 as const };
  assert.equal(isCaptionBarConfig(valid), true);
  assert.equal(isCaptionBarConfig({ ...valid, fontSize: 12 }), false);
  assert.deepEqual(parseCaptionSegments('避免[踩坑]专注{核心}强烈<推荐>'), [
    { text: '避免', tone: 'normal' },
    { text: '踩坑', tone: 'warn' },
    { text: '专注', tone: 'normal' },
    { text: '核心', tone: 'focus' },
    { text: '强烈', tone: 'normal' },
    { text: '推荐', tone: 'good' },
  ]);

  const countAlpha = (data: Uint8ClampedArray) => {
    let n = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]) n++;
    return n;
  };
  for (const preset of ['box', 'clean', 'outline'] as const) {
    for (const [width, height] of [[480, 270], [270, 480]]) {
      const project = newProject({ ...media, width, height, frames: 20 });
      project.theme = themeFromPreset('swiss');
      project.subtitles = [{ id: '1', start: 4, end: 12, text: '测试{重点}与[避坑]和<推荐>' }];
      project.captionStyle = { ...valid, preset };
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
      drawCards(ctx, project, 6, new Map());
      assert.ok(countAlpha(canvas.getContext('2d').getImageData(0, 0, width, height).data) > 150);
      drawCards(ctx, project, 1, new Map());
      assert.equal(countAlpha(canvas.getContext('2d').getImageData(0, 0, width, height).data), 0);
    }
  }

  // Bottom chapter bar shifts captions upward to avoid overlap
  const compareProject = newProject({ ...media, width: 480, height: 270, frames: 20 });
  compareProject.subtitles = [{ id: '1', start: 0, end: 20, text: '底部安全区避让测试' }];
  compareProject.captionStyle = { ...valid, bottomMargin: 4 };
  const c1 = createCanvas(480, 270);
  drawCards(c1.getContext('2d') as unknown as CanvasRenderingContext2D, compareProject, 5, new Map());
  const c2 = createCanvas(480, 270);
  compareProject.chapters = { enabled: true, style: 'bar', position: 'bottom', items: [{ id: 'c1', title: '第一章', start: 0 }] };
  drawCards(c2.getContext('2d') as unknown as CanvasRenderingContext2D, compareProject, 5, new Map());
  const topSlice = c2.getContext('2d').getImageData(0, 180, 480, 50).data;
  assert.ok(countAlpha(topSlice) > 100);

  const directory = await mkdtemp(join(tmpdir(), 'xroll-captions-'));
  try {
    const cache = join(directory, 'cache');
    const w1 = join(directory, 'w1'), w2 = join(directory, 'w2'), w3 = join(directory, 'w3');
    await Promise.all([mkdir(w1), mkdir(w2), mkdir(w3)]);
    const shortMedia: Media = { ...media, width: 320, height: 180, frames: 20 };
    const project = newProject(shortMedia);
    project.subtitles = [{ id: '1', start: 4, end: 12, text: '第一句字幕' }];
    project.captionStyle = valid;
    const sources = { project, input: '', asset: () => '', work: w1, videoSources: {}, signal: new AbortController().signal };
    const first = await renderTransparent(sources, join(directory, 'a.mov'), 'mov', cache, () => undefined, () => undefined);
    assert.equal(first.activeFrames, 8);
    assert.equal(first.overlayFrames, 9);
    const cached = await renderTransparent({ ...sources, work: w2 },
      join(directory, 'b.mov'), 'mov', cache, () => undefined, () => undefined);
    assert.equal(cached.overlayFrames, 0);
    assert.equal(cached.cacheHits, 2);
    const updated = await renderTransparent({
      ...sources,
      work: w3,
      project: { ...project, subtitles: [{ id: '1', start: 4, end: 12, text: '第一句{重点}字幕' }] },
    }, join(directory, 'c.mov'), 'mov', cache, () => undefined, () => undefined);
    assert.equal(updated.overlayFrames, 8);
    assert.equal(updated.cacheHits, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('decoupled 4-layer theme supports legacy themes, validates patches, switches surfaces/backdrops, and invalidates cache', { timeout: 60000 }, async () => {
  const legacy = { preset: 'tech' as const, accent: '#38bdf8', secondary: '#0ea5e9', surface: '#0f172a',
    ink: '#f8fafc', muted: '#94a3b8', fontFamily: '', radius: 16 };
  assert.equal(isProjectTheme(legacy), true);
  assert.equal(resolveTheme(legacy).surfaceStyle, 'glass');
  assert.equal(resolveTheme(legacy).fontId, 'sans-modern');
  assert.equal(resolveTheme(legacy).backdrop, 'transparent');

  const patched = parseThemePatch({ preset: 'finance-gold', surfaceStyle: 'paper', fontId: 'editorial-serif', backdrop: 'warm-paper' });
  assert.equal(patched.error, undefined);
  assert.equal(patched.theme?.surfaceStyle, 'paper');
  assert.equal(patched.theme?.fontId, 'editorial-serif');
  assert.equal(patched.theme?.backdrop, 'warm-paper');
  assert.match(parseThemePatch({ surfaceStyle: 'marble' }).error ?? '', /未知卡片材质/);

  const renderCombo = (surfaceStyle: 'glass' | 'paper' | 'borderless', backdrop: 'transparent' | 'tech-grid') => {
    const project = newProject({ ...media, width: 480, height: 270, frames: 40 });
    project.theme = { ...themeFromPreset('tech'), surfaceStyle, backdrop };
    project.cards = [newCard(project, 'headline', 0), newCard(project, 'core-metric', 0)];
    const canvas = createCanvas(480, 270);
    drawCards(canvas.getContext('2d') as unknown as CanvasRenderingContext2D, project, 15, new Map());
    return createHash('sha256').update(canvas.getContext('2d').getImageData(0, 0, 480, 270).data).digest('hex');
  };

  const hGlass = renderCombo('glass', 'transparent');
  const hPaper = renderCombo('paper', 'transparent');
  const hBorderless = renderCombo('borderless', 'transparent');
  const hGrid = renderCombo('glass', 'tech-grid');
  assert.equal(new Set([hGlass, hPaper, hBorderless, hGrid]).size, 4);

  const directory = await mkdtemp(join(tmpdir(), 'xroll-4layer-cache-'));
  try {
    const cache = join(directory, 'cache');
    const w1 = join(directory, 'w1'), w2 = join(directory, 'w2');
    await Promise.all([mkdir(w1), mkdir(w2)]);
    const shortMedia: Media = { ...media, width: 320, height: 180, frames: 14 };
    const project = newProject(shortMedia);
    project.theme = { ...themeFromPreset('tech'), surfaceStyle: 'glass', backdrop: 'transparent' };
    project.cards = [{ ...newCard(project, 'headline', 2), end: 10, animationEnd: 10 }];
    const sources = { project, input: '', asset: () => '', work: w1, videoSources: {}, signal: new AbortController().signal };
    const first = await renderTransparent(sources, join(directory, 'a.mov'), 'mov', cache, () => undefined, () => undefined);
    assert.equal(first.overlayFrames, 9);
    const repainted = await renderTransparent({
      ...sources,
      work: w2,
      project: { ...project, theme: { ...project.theme, surfaceStyle: 'paper', backdrop: 'warm-paper' } },
    }, join(directory, 'b.mov'), 'mov', cache, () => undefined, () => undefined);
    assert.equal(repainted.overlayFrames, 9);
    assert.equal(repainted.cacheHits, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('retained core templates inherit 4-layer project theme and respect useTheme=false isolation', () => {
  const swiss = themeFromPreset('swiss');
  const tech = themeFromPreset('tech');
  for (const id of ['core-ranking', 'core-checklist', 'core-nametag', 'core-term', 'core-media-compare'] as const) {
    const renderHash = (theme: ReturnType<typeof themeFromPreset>, useTheme: boolean) => {
      const project = newProject({ ...media, width: 480, height: 270, frames: 120 });
      project.theme = theme;
      const card = newCard(project, id, 0);
      card.params = { useTheme };
      project.cards = [card];
      const canvas = createCanvas(480, 270);
      const frame = Math.floor((card.start + card.end) * 0.45);
      drawCards(canvas.getContext('2d') as unknown as CanvasRenderingContext2D, project, frame, new Map());
      return createHash('sha256').update(canvas.getContext('2d').getImageData(0, 0, 480, 270).data).digest('hex');
    };
    assert.notEqual(renderHash(swiss, true), renderHash(tech, true), `${id} should follow theme`);
    assert.equal(renderHash(swiss, false), renderHash(tech, false), `${id} should isolate when useTheme=false`);
  }
});

