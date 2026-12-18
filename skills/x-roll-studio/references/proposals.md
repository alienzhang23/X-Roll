# B-roll proposal format

Provide a JSON object with any non-empty combination of `proposals`, `theme`, `chapters`, and `captionStyle`. Each template entry except media-clip anchors to an existing subtitle ID. Use integer frames inside that subtitle's inclusive start and exclusive end. Read the current project to get `designLayers`, `tracks`, precise IDs, and frames.

```json
{
  "theme": {
    "preset": "tech",
    "surfaceStyle": "glass",
    "fontId": "sans-modern",
    "backdrop": "transparent"
  },
  "themeReason": "科技实测口播，推荐深色毛玻璃配现代黑体与透明底图",
  "chapters": {
    "enabled": true,
    "style": "bar",
    "position": "top",
    "items": [
      { "title": "背景痛点", "start": 0 },
      { "title": "实测对比", "start": 900 }
    ]
  },
  "captionStyle": {
    "enabled": true,
    "preset": "box",
    "fontSize": 44,
    "bottomMargin": 8,
    "maxLines": 2
  },
  "proposals": [
    {
      "cueId": "12",
      "template": "highlight",
      "startFrame": 945,
      "endFrame": 1005,
      "title": "三步完成字幕对齐",
      "detail": "先识别，再校对，最后应用",
      "track": 0
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `theme` | Optional 4-layer style patch (`preset`, `surfaceStyle`, `fontId`, `backdrop`, and optional hex colors `accent`, `secondary`, `surface`, `ink`, `muted`, `radius`) chosen from `project.designLayers` |
| `themeReason` | Optional short explanation for why this visual style fits the spoken content |
| `chapters` | Optional persistent chapter bar patch (`enabled`, `style` from `designLayers.chapterStyles`, `position` from `designLayers.chapterPositions`, and up to 12 `items` with `title` and integer `start` frame) |
| `captionStyle` | Optional global caption burn-in patch (`enabled`, `preset` from `designLayers.captionPresets`, `fontSize` `28..76`, `bottomMargin` `4..28`, `maxLines` `1 \| 2`) |
| `cueId` | Subtitle ID as a string |
| `template` | Native ID from `project.templates`, such as `headline`, or a versioned reference `{"id":"orbit-entry","version":"1.0.0"}` from `project.libraryTemplates`. Omit `template` when inserting a standalone `background` from `project.libraryBackgrounds` |
| `kit` | Use a versioned member of `project.libraryKits` only for a requested kit. Inherit its style, font and background unless the user requests an override. Otherwise omit `kit` |
| `style` | Versioned reference from `project.libraryStyles` compatible with the template binding. Omit for the default style |
| `font` | Independent versioned reference from `project.libraryFonts` for a library template. Omit to inherit the kit or style font. Do not pass a project font ID |
| `background` | Optional versioned background reference `{"id":"bg-word-wall-diagonal","version":"1.0.0"}` from `project.libraryBackgrounds` (either layered under `template`, or used alone without `template` on a background track) |
| `backgroundParams` | Optional parameters object for a motion `background` (verify keys via `template <bg-id> --version <ver>`, e.g. `{"text":"MOTION","outlineText":"DESIGN"}` for `bg-word-wall-diagonal`) |
| `startFrame`, `endFrame` | Integer range within the subtitle, with `endFrame` excluded |
| `title` | Required, up to 160 characters. Short text reads better on the card |
| `detail` | Optional text, up to 320 characters |
| `params` | Optional custom controls. For native cards, set their `primary` control via `title`. For library inserts, use the `source.parameterSchema` from `template <id> --version <version>`, including any visible on-screen text. Image fields may also reference `/api/image/<id>` or an uploaded image asset UUID. The proposal's `title` labels the clip. |
| `transparent` | Optional boolean for library inserts (`true` renders ProRes 4444 with transparent background to overlay on the presenter; defaults to `false`) |
| `useProjectTheme` | Optional boolean for library inserts (`true` passes the active 4-layer project theme colors, `backdrop`, and font stack as `themeOverrides`) |
| `track` | Optional 0-based B-roll track index (`0` to `project.tracks.length - 1`, supporting 2–4 dynamic tracks), defaulting to `0` |
| `sound` | Optional built-in sound ID from `project`, such as `tap` for a subtle emphasis sound |

### Animation Library kit & motion background examples

The first example uses a requested kit without overrides. The second shows an alternative for the same cue when no kit was selected. Choose one, then verify all IDs, versions, formats and controls against the current catalog.

```json
{
  "proposals": [{
    "cueId": "14",
    "kit": { "id": "blue-3d-stage", "version": "1.0.0" },
    "template": { "id": "motion-path-text", "version": "1.0.0" },
    "startFrame": 1020,
    "endFrame": 1128,
    "title": "曲线标题",
    "params": { "line1": "FLOW IN 3D ·", "line2": "SMOOTH TRANSITION ·" }
  }]
}
```

```json
{
  "proposals": [
    {
      "cueId": "14",
      "style": { "id": "motion-core-paper", "version": "1.0.0" },
      "font": { "id": "technical-mono", "version": "1.0.0" },
      "template": { "id": "motion-path-text", "version": "1.0.0" },
      "background": { "id": "bg-perspective-grid", "version": "1.0.0" },
      "backgroundParams": { "speed": 1.2, "pitch": 0.14 },
      "startFrame": 1020,
      "endFrame": 1128,
      "title": "透视网格曲线标题",
      "params": { "line1": "FLOW IN 3D ·", "line2": "SMOOTH TRANSITION ·" },
      "track": 0
    },
    {
      "cueId": "15",
      "background": { "id": "bg-word-wall-diagonal", "version": "1.0.0" },
      "backgroundParams": { "text": "MOTION", "outlineText": "DESIGN" },
      "startFrame": 1140,
      "endFrame": 1260,
      "title": "斜向英文字母墙底图",
      "useProjectTheme": true,
      "track": 1
    }
  ]
}
```

The editor accepts up to 100 proposals per submission and reports invalid entries separately. Proposed cards on the same track should avoid overlapping each other. Pick a different track (`0..tracks.length-1`) when the user wants layered cards or persistent background grids.

## External media

Upload each file once to the local project service, then reuse its returned ID. The following entries can share a proposals array with Motion templates. Replace the placeholders with real upload IDs.

```json
{
  "proposals": [
    {"template":"media-clip","image":"<image-id>","title":"产品截图","startFrame":30,"endFrame":90,"track":0},
    {"template":"media-clip","video":"<video-id>","title":"代码动画","startFrame":90,"endFrame":180,"track":1}
  ]
}
```

Use exactly one image (PNG/JPEG/WebP/SVG) or video (MP4/MOV/WebM) ID. Do not send paths, code, kit, style, font, background or params. A cueId is optional. When supplied the clip must start in that cue and may extend into later cues. Use project integer frames [startFrame, endFrame). Clips are centered and fit without cropping. Video starts at source time zero, is muted, and holds the last frame if needed. Pre-render cuts, custom layouts or transparent overlays at project size. The title labels the timeline. For unsupported editors report the missing media-clip capability.
