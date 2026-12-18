# Earshot 内置音效

以下 WAV 由 X-Roll 使用 [Earshot](https://github.com/Leonxlnx/earshot/tree/7a7f7c5c70d4a763a1eca4b3666af7c77e313f97) 独立生成，用于补全常用口播动效提示音类别。X-Roll 原有的轻提示、轻弹出、短点击、清脆提示和低音强调分别覆盖轻点、弹出、点击、翻页提示和轻击，其余十类使用下表的 Earshot 设计。

| 文件 | 用途 | Earshot 设计 | Seed | 附加参数 | 长度上限（秒） |
| --- | --- | --- | ---: | --- | ---: |
| `pop-cluster.wav` | 连环弹出 | `pro_pop/boop` | 39001 | `--events 3 --dur .44` | 0.48 |
| `whoosh.wav` | 大转场 | `pro_whoosh_big/swell` | 39002 | `--dur .70` | 0.78 |
| `whoosh-soft.wav` | 轻转场 | `whoosh/soft` | 39003 | `--dur .42` | 0.47 |
| `type.wav` | 打字连敲 | `type/soft` | 39004 | `--events 3 --dur .36` | 0.42 |
| `shutter.wav` | 相机快门 | `camera/shutter` | 39005 | | 0.55 |
| `ding.wav` | 达成铃 | `success/done` | 39006 | `--theme glass --dur .34` | 0.42 |
| `impact.wav` | 重击 | `hit/crit` | 39007 | | 0.62 |
| `glitch.wav` | 电子故障 | `glitch/mid` | 39008 | | 0.24 |
| `sparkle.wav` | 魔法闪光 | `sparkle/burst` | 39009 | `--dur .34` | 0.42 |
| `rise.wav` | 数字上升 | `pro_riser/nblips_hi` | 39010 | `--dur .56` | 0.60 |

生成命令为 `earshot make --sound <设计> --seed <seed> --mono <附加参数> -o <临时文件>.wav`。后处理按原长度与上限取较短者，应用 40 ms 尾部淡出和 −5 dB 增益，保存为 48 kHz、16 位单声道 PCM。应用运行时直接读取项目附带的 WAV。

Earshot 上游说明其生成音效可商用，目录中由录音建模的设计可在上游来源表中追溯。 [生成音效授权](https://github.com/Leonxlnx/earshot/tree/7a7f7c5c70d4a763a1eca4b3666af7c77e313f97#licence) · [录音来源](https://github.com/Leonxlnx/earshot/blob/7a7f7c5c70d4a763a1eca4b3666af7c77e313f97/earshot/data/resyn/CREDITS.md)
