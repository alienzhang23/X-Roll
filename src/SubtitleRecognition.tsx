import { AudioLines, Download, FolderSearch } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { request, requestSubtitles } from './api';
import { seconds, timeLabel, type Media, type Subtitle } from './model';
import type { SubtitleProgress, SubtitleResult, SubtitleStatus } from './subtitles';

type Step = 'check' | 'setup' | 'running' | 'result' | 'error';
const jsonOptions = (value: unknown) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
});

function progressLabel(progress?: SubtitleProgress) {
  if (progress?.stage === 'install') return '正在安装项目内的 Faster Whisper 运行环境';
  if (progress?.stage === 'download') return progress.source ? `正在从 ${progress.source} 下载模型` : '正在校验模型文件';
  if (progress?.stage === 'audio') return '正在提取项目音轨';
  if (progress?.stage === 'recognize') return `正在本地识别 · ${progress.device === 'cuda' ? 'GPU' : 'CPU'}`;
  return '正在检查本机模型和运行环境';
}

export function SubtitleRecognition({ media, hasSubtitles, disabled, onApply }: {
  media?: Media; hasSubtitles: boolean; disabled: boolean;
  onApply: (mediaId: string, cues: Subtitle[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const task = useRef<AbortController>(null);
  const [step, setStep] = useState<Step>();
  const [status, setStatus] = useState<SubtitleStatus>();
  const [progress, setProgress] = useState<SubtitleProgress>();
  const [result, setResult] = useState<SubtitleResult>();
  const [error, setError] = useState('');
  const [directory, setDirectory] = useState('');
  const [checkedPath, setCheckedPath] = useState('');
  const [applied, setApplied] = useState(false);
  const opened = Boolean(step);

  useEffect(() => {
    setStep(undefined);
    setDirectory('');
    setCheckedPath('');
    return () => {
      task.current?.abort();
      task.current = null;
    };
  }, [media?.id]);

  useEffect(() => {
    const node = dialog.current;
    if (opened && node && !node.open) node.showModal();
    if (!opened && node?.open) node.close();
  }, [opened]);

  function close() {
    task.current?.abort();
    task.current = null;
    setStep(undefined);
  }

  async function recognize(controller: AbortController, mediaId: string, modelPath: string, download = false, install = false) {
    setStep('running'); setProgress(undefined);
    const output = await requestSubtitles({ mediaId, modelPath, download, install }, controller.signal, setProgress);
    if (controller.signal.aborted) return;
    setResult(output);
    setApplied(!hasSubtitles);
    if (!hasSubtitles) onApply(mediaId, output.cues);
    setStep('result');
  }

  async function run(work: (controller: AbortController, mediaId: string) => Promise<void>) {
    if (!media || task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setError('');
    try { await work(controller, media.id); }
    catch (error) {
      if (!controller.signal.aborted) {
        setError(error instanceof Error ? error.message : '识别任务失败。');
        setStep('error');
      }
    } finally {
      if (task.current === controller) task.current = null;
    }
  }

  function check(path = '') {
    void run(async (controller, mediaId) => {
      setStep('check');
      setProgress(undefined);
      setResult(undefined);
      const current = await request<SubtitleStatus>('/api/asr/check', {
        ...jsonOptions({ mediaId, modelPath: path }), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setStatus(current); setCheckedPath(path);
      if (current.runtime && current.models.length) await recognize(controller, mediaId, path);
      else setStep('setup');
    });
  }

  function downloadSrt() {
    if (!result || !media) return;
    const url = URL.createObjectURL(new Blob([result.srt], { type: 'application/x-subrip;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = media.name.replace(/\.[^.]+$/, '') + '.srt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const needsModel = Boolean(status && !status.models.length && !status.invalidPath);
  const needsRuntime = Boolean(status?.python && !status.runtime);
  const canPrepare = Boolean(status?.python && !status.invalidPath && checkedPath === directory.trim());
  const prepareLabel = needsRuntime && needsModel ? '安装环境并下载模型' :
    needsRuntime ? '安装环境并识别' : needsModel ? '下载模型并识别' : '开始识别';

  return <>
    <button className="button small" disabled={disabled || !media} onClick={() => { setDirectory(''); check(); }}>
      <AudioLines size={14}/>识别字幕
    </button>
    <dialog ref={dialog} className="asr-dialog" aria-labelledby="asr-title" onCancel={event => {
      event.preventDefault(); close();
    }}>
      <header><AudioLines size={19}/><h2 id="asr-title">识别字幕</h2></header>
      {step === 'check' || step === 'running' ? <>
        <div className="asr-state" role="status">
          <p>{step === 'check' ? progressLabel() : progressLabel(progress)}</p>
          <progress aria-label="字幕识别进度" max={1} value={progress?.progress}/>
          {progress?.progress !== undefined && <span>{Math.floor(progress.progress * 100)}%</span>}
        </div>
        <div className="asr-buttons"><button className="button" onClick={close}>取消</button></div>
      </> : step === 'setup' && status ? <>
        <div className="asr-state">
          {!status.python && <p>未找到 Python 3.9 或更新版本。安装 Python 后，请重新检测。</p>}
          {needsRuntime && <p>需要在项目数据目录中安装 Faster Whisper 运行环境。</p>}
          {needsModel && <p>未找到兼容模型。可从 <strong>{status.download.source}</strong> 下载多语言
            <strong> {status.download.name}</strong>，约 {Math.round(status.download.bytes / 1e6)} MB。</p>}
          {needsModel && <p className="asr-path">{status.download.path}</p>}
          {status.models[0] && <p>已找到模型 <strong>{status.models[0].name}</strong>。</p>}
          {status.invalidPath && <p role="alert">该目录缺少完整的 Faster Whisper 模型文件。</p>}
          <label className="field"><span>已有模型目录</span>
            <input type="text" value={directory} placeholder="输入本地模型的绝对路径"
              onChange={event => setDirectory(event.target.value)} onKeyDown={event => {
                if (event.key === 'Enter') check(directory.trim());
              }}/></label>
          <button className="button small asr-probe" onClick={() => check(directory.trim())}>
            <FolderSearch size={14}/>{directory.trim() ? '检查此目录' : '重新检测'}</button>
        </div>
        <div className="asr-buttons">
          <button className="button" onClick={close}>取消</button>
          <button className="button primary" disabled={!canPrepare} onClick={() => void run((controller, mediaId) =>
            recognize(controller, mediaId, checkedPath, needsModel, needsRuntime))}>{prepareLabel}</button>
        </div>
      </> : step === 'result' && result && media ? <>
        <div className="asr-state">
          <p>生成了 <strong>{result.cues.length}</strong> 条字幕 · {result.device === 'cuda' ? 'GPU' : 'CPU'}</p>
          <p>{applied ? '已应用到当前项目。' : '查看识别结果后，可以替换当前项目里的字幕。'}</p>
        </div>
        <ol className="asr-result">
          {result.cues.map(cue => <li key={cue.id}>
            <time>{timeLabel(seconds(cue.start, media.rate))}</time><span>{cue.text}</span>
          </li>)}
        </ol>
        <div className="asr-buttons">
          <button className="button" onClick={close}>{applied ? '完成' : '关闭'}</button>
          <button className="button" onClick={downloadSrt}><Download size={14}/>下载 SRT</button>
          {!applied && <button className="button primary" onClick={() => {
            onApply(media.id, result.cues); setApplied(true);
          }}>替换项目字幕</button>}
        </div>
      </> : step === 'error' ? <>
        <p className="asr-error" role="alert">{error}</p>
        <div className="asr-buttons">
          <button className="button" onClick={close}>关闭</button>
          <button className="button primary" onClick={() => check(directory.trim())}>重新检测</button>
        </div>
      </> : null}
    </dialog>
  </>;
}

