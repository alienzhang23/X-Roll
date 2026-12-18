import type { CaptionBarConfig } from './captions';
import type { ChapterBarConfig } from './chapters';
import type { Card } from './model';
import type { ProjectTheme } from './theme';

export type AiSuggestion = { card: Card; cueId: string };
export type AiIssue = { batch: number; item?: number; cueId?: string; message: string };
export type AiResult = {
  suggestions: AiSuggestion[];
  issues: AiIssue[];
  libraryError?: string;
  theme?: ProjectTheme;
  themeReason?: string;
  chapters?: ChapterBarConfig;
  captionStyle?: CaptionBarConfig;
};
export type AiProgress = { completed: number; total: number };
export type AiStatus = { configured: boolean; model?: string; host?: string; error?: string };
export type AiEvent = { progress: AiProgress } | { result: AiResult } | { error: string };

