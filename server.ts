import 'dotenv/config';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import {
  extractVideoAllMethods,
  GEMINI_MODELS,
  isGeminiConfigured,
} from './server/engines/aiOrchestrator.ts';
import { getBrowserEngineStatus } from './server/engines/browserNavigator.ts';
import { generateThumbnailWithFfmpeg, getFfmpegStatus } from './server/engines/manifestEngine.ts';
import { ensureYtDlpBinary, getYtDlpVersion } from './server/engines/ytdlp.ts';
import {
  JOB_TEMP_DIR,
  resolveConfinedPath,
  safeFetch,
  sanitizeFilename,
  validateExternalUrl,
} from './server/security.ts';
import {
  decrementJobStream,
  deleteJobForSession,
  getInternalJobForSession,
  getJobForSession,
  incrementJobStream,
  initializeJobManager,
  jobEvents,
  listJobsForSession,
  releaseServerTempFile,
  setJobLocalThumbPath,
  startDownloadJob,
  submitBackgroundAutoJob,
} from './server/services/jobManager.ts';
import type { ExtractionMethod, GeminiProfileId, ServerCapabilities } from './server/types.ts';

function getMediaMimeType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.mp4' || ext === '.m4v') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.mkv') return 'video/x-matroska';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.m4a') return 'audio/mp4';
  return 'application/octet-stream';
}

function extractSessionId(req: express.Request): string | null {
  const headerVal = req.header('x-vidtry-session');
  const queryVal = typeof req.query.session === 'string' ? req.query.session : '';
  const candidate = (headerVal || queryVal || '').trim();
  if (!/^[a-zA-Z0-9_-]{12,80}$/.test(candidate)) {
    return null;
  }
  return candidate;
}

function renderPublicLegalHtml(section: 'privacy' | 'terms'): string {
  const isTerms = section === 'terms';
  const title = isTerms
    ? 'Conditions d’utilisation — Vid Try'
    : 'Politique de confidentialité — Vid Try';

  return `<!doctype html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <link rel="icon" type="image/svg+xml" href="/vidtry-logo.svg" />
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: "Plus Jakarta Sans", system-ui, -apple-system, sans-serif;
      background: #050a14;
      color: #f4f7fb;
      line-height: 1.65;
      padding: 28px 16px 64px;
    }
    main {
      max-width: 760px;
      margin: 0 auto;
      background: #0c1424;
      border: 1px solid #1c2a44;
      border-radius: 24px;
      padding: 28px;
    }
    header { display: flex; align-items: center; gap: 14px; margin-bottom: 22px; }
    header img { width: 48px; height: 48px; border-radius: 12px; }
    h1 { font-size: 22px; font-weight: 700; }
    .sub { color: #05b97c; font-size: 13px; font-weight: 600; }
    h2 { font-size: 16px; margin: 22px 0 8px; color: #ffffff; }
    p, li { font-size: 14px; color: #cfd8e6; }
    ul { padding-left: 20px; margin-top: 6px; }
    li { margin-bottom: 6px; }
    .box {
      background: rgba(5, 185, 124, 0.1);
      border: 1px solid rgba(5, 185, 124, 0.3);
      border-radius: 14px;
      padding: 14px 16px;
      margin: 14px 0;
    }
    a { color: #05b97c; }
    footer {
      margin-top: 28px;
      padding-top: 16px;
      border-top: 1px solid #1c2a44;
      display: flex;
      gap: 16px;
      flex-wrap: wrap;
      font-size: 13px;
    }
  </style>
</head>
<body>
  <main>
    <header>
      <img src="/vidtry-logo.svg" alt="Logo Vid Try" />
      <div>
        <div class="sub">Vid Try — Zéro compte · Cache local</div>
        <h1>${isTerms ? 'Conditions d’utilisation' : 'Politique de confidentialité'}</h1>
      </div>
    </header>

    <div class="box">
      <p><strong>Aucune connexion, aucun compte, aucune sauvegarde distante :</strong> Vid Try fonctionne sans authentification. Le serveur transmet le fichier temporairement puis le supprime.</p>
    </div>

    <h2>1. Cache local (30 jours)</h2>
    <ul>
      <li><strong>Stockage local uniquement :</strong> les médias, vignettes et réglages restent dans le cache local du navigateur (IndexedDB).</li>
      <li><strong>Expiration automatique à 30 jours :</strong> tout élément en cache est supprimé après 30 jours ou sur purge manuelle.</li>
    </ul>

    <h2>2. Relais serveur temporaire</h2>
    <ul>
      <li>Les fichiers transitent temporairement par session locale aléatoire, puis sont supprimés dès la fin du transfert.</li>
      <li>Aucune base de données utilisateur n’est conservée sur le serveur.</li>
    </ul>

    <h2>3. Conditions d’utilisation</h2>
    <p>Les contenus traités doivent respecter les droits applicables.</p>

    <footer>
      <a href="/">Retour à Vid Try</a>
      <a href="/privacy">Politique de confidentialité</a>
      <a href="/terms">Conditions d’utilisation</a>
    </footer>
  </main>
</body>
</html>`;
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.use('/api', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-VidTry-Session, Range');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  void ensureYtDlpBinary();
  void initializeJobManager();

  app.get('/vidtry-logo.svg', async (_req, res) => {
    try {
      const svgPath = path.resolve('public/vidtry-logo.svg');
      const svg = await fs.readFile(svgPath, 'utf8');
      res.setHeader('Content-Type', 'image/svg+xml');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(svg);
    } catch {
      res.status(404).end();
    }
  });

  app.get('/privacy', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderPublicLegalHtml('privacy'));
  });

  app.get('/terms', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderPublicLegalHtml('terms'));
  });

  app.get(['/health', '/api/health'], (_req, res) => {
    res.status(200).json({ status: 'ok', time: new Date().toISOString() });
  });

  // 1. Server capabilities & Gemini models
  app.get('/api/capabilities', async (_req, res) => {
    try {
      const [ytDlp, mediaBins, browserEngine] = await Promise.all([
        getYtDlpVersion(),
        getFfmpegStatus(),
        getBrowserEngineStatus(),
      ]);
      const payload: ServerCapabilities = {
        ytDlp,
        ffmpeg: mediaBins.ffmpeg,
        ffprobe: mediaBins.ffprobe,
        browserEngine,
        geminiAi: {
          configured: isGeminiConfigured(),
          models: GEMINI_MODELS,
        },
      };
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur serveur' });
    }
  });

  // 2. Multi-method parallel extraction (stateless)
  app.post('/api/extract', async (req, res) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url : '';
      const selectedModel = (req.body?.selectedModel || 'gemini-4-hydrogen') as GeminiProfileId;
      const parallelAiDebate =
        typeof req.body?.parallelAiDebate === 'boolean' ? req.body.parallelAiDebate : true;

      const result = await extractVideoAllMethods(url, {
        selectedModel,
        parallelAiDebate,
      });
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Échec de l’analyse';
      res.status(400).json({ error: message });
    }
  });

  // 3. Ephemeral background auto-download job (isolated by random client session token, no auth)
  app.post('/api/jobs/submit', async (req, res) => {
    try {
      const sessionId = extractSessionId(req);
      if (!sessionId) {
        res.status(400).json({ error: 'Identifiant de session locale invalide.' });
        return;
      }
      const sourceUrl = String(req.body?.url || req.body?.sourceUrl || '');
      await validateExternalUrl(sourceUrl);

      const job = await submitBackgroundAutoJob({
        sessionId,
        sourceUrl,
        selectedModel: (req.body?.selectedModel || 'gemini-4-hydrogen') as GeminiProfileId,
        parallelAiDebate:
          typeof req.body?.parallelAiDebate === 'boolean' ? req.body.parallelAiDebate : true,
        preferredQuality: req.body?.preferredQuality || 'best',
      });

      res.json({ job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'URL invalide' });
    }
  });

  // 4. Start ephemeral download for a specific chosen format
  app.post('/api/download', async (req, res) => {
    try {
      const sessionId = extractSessionId(req);
      if (!sessionId) {
        res.status(400).json({ error: 'Identifiant de session locale invalide.' });
        return;
      }
      const sourceUrl = String(req.body?.sourceUrl || '');
      const downloadUrl = String(req.body?.downloadUrl || sourceUrl);
      await validateExternalUrl(sourceUrl);
      await validateExternalUrl(downloadUrl);

      const title = String(req.body?.title || 'Vidéo Vid Try');
      const ext = String(req.body?.ext || 'mp4');
      const method = (req.body?.method || 'yt-dlp') as ExtractionMethod;
      const formatId = req.body?.formatId ? String(req.body.formatId) : undefined;
      const isManifest = Boolean(req.body?.isManifest);
      const durationSeconds =
        typeof req.body?.durationSeconds === 'number' ? req.body.durationSeconds : undefined;
      const thumbnailUrl = req.body?.thumbnailUrl ? String(req.body.thumbnailUrl) : undefined;
      const platform = req.body?.platform ? String(req.body.platform) : undefined;
      const headers =
        req.body?.headers && typeof req.body.headers === 'object'
          ? (req.body.headers as Record<string, string>)
          : undefined;

      const job = await startDownloadJob({
        sessionId,
        sourceUrl,
        downloadUrl,
        title,
        ext,
        method,
        formatId,
        isManifest,
        durationSeconds,
        thumbnailUrl,
        platform,
        headers,
      });

      res.json({ job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Paramètres invalides' });
    }
  });

  // 5. Ephemeral jobs list, status, release & delete (strictly isolated to caller's session token)
  app.get('/api/jobs', async (req, res) => {
    try {
      await initializeJobManager();
      const sessionId = extractSessionId(req);
      if (!sessionId) {
        res.json({ jobs: [] });
        return;
      }
      res.json({ jobs: listJobsForSession(sessionId) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur serveur' });
    }
  });

  app.get('/api/jobs/:id', (req, res) => {
    try {
      const sessionId = extractSessionId(req);
      if (!sessionId) {
        res.status(404).json({ error: 'Tâche introuvable.' });
        return;
      }
      const job = getJobForSession(req.params.id, sessionId);
      if (!job) {
        res.status(404).json({ error: 'Tâche introuvable.' });
        return;
      }
      res.json({ job });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur serveur' });
    }
  });

  // Immediately delete temporary server file once cached locally
  app.post('/api/jobs/:id/release', async (req, res) => {
    try {
      const sessionId = extractSessionId(req);
      if (!sessionId) {
        res.status(404).json({ error: 'Tâche introuvable.' });
        return;
      }
      const updated = await releaseServerTempFile(req.params.id, sessionId);
      if (!updated) {
        res.status(404).json({ error: 'Tâche introuvable.' });
        return;
      }
      res.json({ job: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur serveur' });
    }
  });

  app.delete('/api/jobs/:id', async (req, res) => {
    try {
      const sessionId = extractSessionId(req);
      if (!sessionId) {
        res.status(404).json({ error: 'Tâche introuvable.' });
        return;
      }
      const ok = await deleteJobForSession(req.params.id, sessionId);
      if (!ok) {
        res.status(404).json({ error: 'Tâche introuvable.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur serveur' });
    }
  });

  // 6. SSE real-time progress stream (session-scoped)
  app.get('/api/jobs/:id/events', (req, res) => {
    const sessionId = extractSessionId(req);
    if (!sessionId) {
      res.status(404).end();
      return;
    }
    const job = getJobForSession(req.params.id, sessionId);
    if (!job) {
      res.status(404).end();
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    res.write(`data: ${JSON.stringify(job)}\n\n`);

    const listener = (updated: unknown) => {
      res.write(`data: ${JSON.stringify(updated)}\n\n`);
    };

    const eventName = `job:${req.params.id}`;
    jobEvents.on(eventName, listener);

    req.on('close', () => {
      jobEvents.off(eventName, listener);
    });
  });

  // 7. Ephemeral thumbnail preview endpoints
  app.get('/api/jobs/:id/thumb', async (req, res) => {
    const sessionId = extractSessionId(req);
    if (!sessionId) {
      res.status(404).end();
      return;
    }
    const rec = getInternalJobForSession(req.params.id, sessionId);
    if (!rec) {
      res.status(404).end();
      return;
    }
    const { job } = rec;

    if (rec.localThumbPath) {
      try {
        const safeThumb = resolveConfinedPath(
          JOB_TEMP_DIR,
          path.relative(JOB_TEMP_DIR, rec.localThumbPath)
        );
        await fs.access(safeThumb);
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'no-store');
        createReadStream(safeThumb).pipe(res);
        return;
      } catch {
        // fallback
      }
    }

    if (
      rec.filePath &&
      !['.mp3', '.m4a', '.aac', '.ogg', '.wav'].includes(path.extname(rec.filePath).toLowerCase())
    ) {
      try {
        const safeVideo = resolveConfinedPath(
          JOB_TEMP_DIR,
          path.relative(JOB_TEMP_DIR, rec.filePath)
        );
        await fs.access(safeVideo);
        const thumbTarget = resolveConfinedPath(JOB_TEMP_DIR, job.id, 'thumb.jpg');
        const generated = await generateThumbnailWithFfmpeg(safeVideo, thumbTarget);
        if (generated) {
          setJobLocalThumbPath(job.id, thumbTarget);
          res.setHeader('Content-Type', 'image/jpeg');
          res.setHeader('Cache-Control', 'no-store');
          createReadStream(thumbTarget).pipe(res);
          return;
        }
      } catch {
        // fallback
      }
    }

    if (job.thumbnailUrl) {
      try {
        const { response } = await safeFetch(job.thumbnailUrl, {}, 3, 10000);
        if (response.ok && response.body) {
          const ct = response.headers.get('content-type') || 'image/jpeg';
          res.setHeader('Content-Type', ct);
          res.setHeader('Cache-Control', 'no-store');
          const nodeStream = Readable.fromWeb(
            response.body as unknown as import('node:stream/web').ReadableStream
          );
          await pipeline(nodeStream, res);
          return;
        }
      } catch {
        // ignore
      }
    }

    res.status(404).end();
  });

  app.get('/api/thumb-proxy', async (req, res) => {
    try {
      const targetUrl = String(req.query.url || '');
      const { response } = await safeFetch(targetUrl, {}, 3, 10000);
      if (!response.ok || !response.body) {
        res.status(404).end();
        return;
      }
      const ct = response.headers.get('content-type') || 'image/jpeg';
      if (!ct.startsWith('image/')) {
        res.status(400).end();
        return;
      }
      res.setHeader('Content-Type', ct);
      res.setHeader('Cache-Control', 'no-store');
      const nodeStream = Readable.fromWeb(
        response.body as unknown as import('node:stream/web').ReadableStream
      );
      await pipeline(nodeStream, res);
    } catch {
      res.status(404).end();
    }
  });

  // 8. Temporary file transfer stream (with Range support, strictly no-store)
  app.get('/api/jobs/:id/file', async (req, res) => {
    const sessionId = extractSessionId(req);
    if (!sessionId) {
      res.status(404).json({ error: 'Session expirée.' });
      return;
    }
    const rec = getInternalJobForSession(req.params.id, sessionId);
    if (!rec || !rec.filePath) {
      res.status(404).json({ error: 'Fichier expiré sur le serveur.' });
      return;
    }

    incrementJobStream(rec.job.id);
    let streamClosed = false;
    const finishStream = () => {
      if (streamClosed) return;
      streamClosed = true;
      decrementJobStream(rec.job.id);
    };
    res.once('close', finishStream);
    res.once('finish', finishStream);

    try {
      const safePath = resolveConfinedPath(JOB_TEMP_DIR, path.relative(JOB_TEMP_DIR, rec.filePath));
      const stat = await fs.stat(safePath);
      const fileSize = stat.size;
      if (fileSize <= 0) {
        finishStream();
        res.status(404).json({ error: 'Fichier vide ou expiré.' });
        return;
      }
      const safeDownloadName =
        sanitizeFilename(path.parse(rec.job.filename).name) + path.extname(rec.job.filename);
      const mimeType = getMediaMimeType(safeDownloadName);
      const isInline = req.query.inline === '1';

      res.setHeader('Content-Type', mimeType);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (!isInline) {
        const encodedName = encodeURIComponent(safeDownloadName);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${safeDownloadName}"; filename*=UTF-8''${encodedName}`
        );
      }

      const rangeHeader = req.headers.range;
      if (rangeHeader) {
        const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
        if (match) {
          const start = Number.parseInt(match[1], 10);
          const end = match[2] ? Math.min(fileSize - 1, Number.parseInt(match[2], 10)) : fileSize - 1;
          if (start >= fileSize || end < start) {
            finishStream();
            res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
            return;
          }
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
          res.setHeader('Content-Length', String(end - start + 1));
          const rangeStream = createReadStream(safePath, { start, end });
          rangeStream.on('error', () => {
            finishStream();
            if (!res.headersSent) res.status(500).json({ error: 'Erreur de lecture du fichier.' });
            else res.destroy();
          });
          rangeStream.pipe(res);
          return;
        }
      }

      res.setHeader('Content-Length', String(fileSize));
      const fileStream = createReadStream(safePath);
      fileStream.on('error', () => {
        finishStream();
        if (!res.headersSent) res.status(500).json({ error: 'Erreur de lecture du fichier.' });
        else res.destroy();
      });
      fileStream.pipe(res);
    } catch {
      finishStream();
      if (!res.headersSent) {
        res.status(404).json({ error: 'Fichier temporaire expiré sur le serveur.' });
      }
    }
  });

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (res.headersSent) return;
    res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur serveur interne.' });
  });

  // Frontend middleware / static serving
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve('dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number.parseInt(process.env.PORT || '3000', 10);
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`Vid Try serveur relais éphémère prêt sur http://0.0.0.0:${port}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

void createServer();
