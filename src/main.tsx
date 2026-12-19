import { createRoot } from 'react-dom/client';
import { App } from './App';
import { request } from './api';
import type { Project } from './model';
import './style.css';

const root = createRoot(document.getElementById('root')!);
async function start() {
  const ticket = new URLSearchParams(location.hash.slice(1)).get('open-project');
  if (ticket === null) {
    root.render(<App review={location.search === '?review'} />);
    return;
  }
  root.render(<p>正在载入审片工程…</p>);
  try {
    const project = await request<Project>('/api/agent/open-project?ticket=' + encodeURIComponent(ticket),
      { method: 'POST' });
    history.replaceState(null, '', '/?review');
    root.render(<App review initialProject={project} session={ticket} />);
  } catch (error) {
    root.render(<p>工程打开失败。{error instanceof Error ? error.message : String(error)}</p>);
  }
}
void start();

