# 基础口播粗剪

操作主体是智能体。脚本负责识别、提供证据、按审定方案执行硬切、变速、响度处理和校验。不要把初始整段方案当成已剪结果。仅支持一条带音轨的原片、按源顺序保留区间。时间均为秒，输出帧区间左闭右开。

## 1. 准备与分析

确认本次原片和可选的审核稿，多个候选有歧义才询问。无需账号、固定素材库、稿件或内容编号。使用 Node、Python 3.10+、FFmpeg/ffprobe（含 libx264、loudnorm）、faster-whisper、NumPy 和本地多语言 small 模型。检查解释器实际可用，优先复用 X-Roll 环境。将 XROLL_ASR_PYTHON 指向可导入 faster_whisper 的 python 可执行文件，XROLL_ASR_MODEL_DIR 指向模型目录，或用 --model 指定。缺依赖时说明原因，安装或下载需经同意。全程本地，禁止把私人素材上传外部。以下命令从技能目录执行，实际工作、输出目录用技能目录外的新路径。

    node scripts/xroll.mjs rough-cut analyze VIDEO WORKDIR [--model DIR] [--language zh]

读取 WORKDIR/analysis.json。`audioStats` 记录实测底噪与自适应静音阈值，`words` 与 `cues` 为整段 VAD 词级转写和分句，`pauses` 为连续 `>= 0.20` 秒的低电平区间，`checks` 为按停顿分开的无提示复核结果，`suspects` 自动标出异常长单字（`long_word`）、句内 0.12–0.19 秒短停顿及其两侧分切转写（`internal_dip`）、高能量漏字空洞（`high_energy_gap`）和低电平幻觉段（`possible_hallucination`）。中文默认 zh。审片时必须逐条核查 `checks` 与 `suspects`，不得仅看整段 `cues`。噪声、呼吸、误识别都可影响结果，对照原音波形、原声和人物画面复核起止、尾音和每次重说，遇到异常长字或句内谷底按谷底切开复核，不要因长段识别吞掉重复而误删好的一遍或漏删句中口误。结果矛盾时单独截取疑点复听，无法确认时保留并标注。

## 2. 智能体选择保留区间

- 有稿时逐句对照，保留稿件原有重复，标注缺录、漏说、数字、术语疑点和对应位置。无稿时只删有把握的无效重说、口误、半截重来、口癖和冗长停顿。保留语气、语义、有效强调及自然短停顿，不补写没说过的话。
- 按完整句块挑 Take。先比较内容、吐字、人物稳定和景别，再看气口、重音、情绪。完整一遍优先，条件相同选后录的。各有明显利弊时列出候选时间码。全部有瑕疵则保留最好的一遍并报告。跨 Take 只在有实测静音的标点处硬切，避开半个字、连音、姿态跳变。不要添加转场、贴纸、配乐、字幕或其他包装。
- 默认 1.2 倍速，可按要求在 0.5～2 倍内调整。以下均为播放后的秒数，源留白需乘速度。片头 0.15，片尾 0.20，逗号 0.25（0.20～0.30），句号 0.40，换段 0.50（0.45～0.55）。两侧留白相加计一次，不能重复留。非标点处 0.20 以内自然连贯停顿保留；超过 0.20 的句内停顿须排查是否为卡壳重起，若仅是犹豫可缩至约 0.20～0.30，若为口误重来则切除前半错句。口癖切除后约 0.04。切点必须落在实测低于 `audioStats.pauseThresholdDb` 的静音谷底，优先保全发声和尾音，按可用原声调整，跳过起句前吸气、咳嗽、口水音与 `possible_hallucination` 杂音段。
- 在 plan.json 同目录另存审核后的 UTF-8 JSON。区间从原片起点计时，递增、不交叠。逐段写明来源、保留与删改理由、跨 Take 位置。review 记录缺录、待选或待复核项。可选 text 覆盖此段内部定位文字，适合整句识别遗漏时按原声校正，覆盖时使用整个切片的边界。通常省略 text 以保留自动分句。不要把用户提供的文件直接当执行计划。

    {
      "speed": 1.2,
      "clips": [
        {"start": 1.02, "end": 4.8, "reason": "第一句保留完整第二遍，删除开头半句"},
        {"start": 7.1, "end": 12.3, "reason": "句号处跨 Take，去掉重复起句"}
      ],
      "review": ["示例：原片 8.2 秒处的专有名词待核实"]
    }

## 3. 执行与交付

    node scripts/xroll.mjs rough-cut render WORKDIR/approved.json OUTDIR

保留同目录 analysis.json。使用新的输出目录，预留分段和拼接中间文件空间。输出 rough-cut.mp4（60 fps，H.264/AAC，原声，无字幕）、timeline.json（剪辑映射、删减源区间、理由、复核项与实测参数）、transcript.json（供 X-Roll 内部定位的剪后帧区间及文字）。修改时沿用现有方案只改目标段，换目录渲染并核对时长差。

脚本执行完整解码与音视频流检查，复测约 -16 LUFS-I、真峰值 ≤ -1 dBTP，并对全片拼接点生成 `timeline.json` 的 `seams` 体检报告（核查接缝电平与实测停顿区间）。失败时处理原因后换目录重试。交付前复核开头、中间、结尾、全部 `seams` 异常点，并对成片做一次快速转写复查以防残留重说或吞字，同时听辨吞音、气口、同步，核对所选 Take、漏录和剪后定位。报告原片和成片时长、问题及跨 Take 两侧源时间和成片位置。无法听看时明确未验收项。交付可播放 MP4，勿仅交剪辑单。仅粗剪到此结束。

## 4. 精剪审片与包装衔接

精剪审片和 B-roll 包装默认制作可编辑字幕。校对剪后 transcript.json 的文字、断句和帧区间。长段按语义和实际发声拆成最多两行可读的短句，保留时间对齐，不把没说过的稿件内容补进去。仅调整内部定位时不要改 MP4。

默认根据语义在 OUTDIR/keywords.json 填写高亮词。键是 transcript.json 数组从 0 开始的序号，值是该句原文中一个连续短语。优先选核心观点、产品名、动作、关键数字。避免整句上色及每句强行标注。示例：

    {"0":"自动粗剪","1":"X-Roll","2":null,"3":"提高了三倍"}

null 表示这句不标。未指定的句子由脚本尝试识别数字和部分英文名称。已有原生标记的句子保持原样。脚本仅在工程内添加 {关键词}，高亮色跟随主题。检查至少一处有效重点。若用户明确要求 B-roll 也无字幕，省略选词，使用 --no-captions 并在后续提案中显式设置 captionStyle.enabled=false。

    node scripts/xroll.mjs review OUTDIR [--no-captions] [--no-browser]
    node scripts/xroll.mjs open-project FILE [--no-browser]

review 启动或复用本机 X-Roll，调用 rough-cut project 校验原片和粗剪成片，将完整原片导入本机编辑器，自动按 timeline.json 的保留区间和 transcript.json 的剪后帧号生成可分段修剪的 OUTDIR/rough-cut.xroll.json，再执行 open-project。原片缺失或改变时先恢复原片，不能用 rough-cut.mp4 代替。工程使用原片帧率，审片时按工程帧率核对时间。已有工程直接用第二条命令，避免重复上传。只做粗剪时不启动编辑器。明确不要字幕时用 --no-captions。

独立安装的技能可在技能根目录的 local.json 设置 XROLL_HOME（X-Roll 源码根目录）、XROLL_ASR_PYTHON、XROLL_ASR_MODEL_DIR，同名环境变量优先。默认端口 5173，可用 XROLL_URL 指定其他本机 HTTP 地址。需要已安装依赖的 X-Roll。默认调用系统浏览器，Windows 和 macOS 使用系统自带命令，Linux 使用 xdg-open。浏览器操作须符合用户授权。--no-browser 只生成两分钟内有效的一次性本机链接，状态为 pending。

POST /api/agent/open-project 直接接收工程 JSON，服务端校验工程和本地素材并返回 ticket。新页通过 /#open-project=<ticket> 载入，首帧可用并同步后返回 ready。用 project --session ID 核对字幕和视频时长。审片页独立暂存，提醒用户关闭前保存手动修改。超时或失败时报告具体原因及工程路径，修复后用 open-project 重试，不要重新剪辑。工程依赖原工作区素材。
