import { handleGenerateTheme } from './generate-theme.ts';
import { handleGenerateOpenAITheme } from './generate-theme_openai.ts';
import { handleSegmentLyrics } from './segment-lyrics.ts';

// worker/index.ts
// soundbox 是纯本地曲库播放器：这个 Worker 只负责静态资源与三条 AI 文本接口，
// 不再有任何在线音源（QQ / 酷狗 / 网易云）的转发路由。门禁 ci/checkOffline.ts 会扫这个目录。

type Env = {
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
  AI_PROVIDER?: string;
  GEMINI_API_KEY?: string;
  OPENAI_API_KEY?: string;
  OPENAI_API_URL?: string;
  OPENAI_API_MODEL?: string;
  OPENAI_API_TEMPERATURE?: string;
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api/generate-theme') {
      return handleGenerateTheme(request, env);
    }

    if (url.pathname === '/api/generate-theme_openai') {
      return handleGenerateOpenAITheme(request, env);
    }

    if (url.pathname === '/api/segment-lyrics') {
      return handleSegmentLyrics(request, env);
    }

    return env.ASSETS.fetch(request);
  },
};
