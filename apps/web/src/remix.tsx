import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { z } from 'zod';
import { assetResponse, imageMediaTypes, jobAccepted, maxImageBytes } from '../../../packages/contracts/src/create.js';
import { gameDetailSchema } from '../../../packages/contracts/src/play.js';
import { ApiError, displayError, jsonPost, readJson, requestApi } from './http.js';
import { ImageUploadField } from './image-upload.js';
import type { SelectedImageFile } from './image-upload.js';

type GameDetail = z.infer<typeof gameDetailSchema>;
type AssetMode = 'inherit' | 'remove' | 'replace';

export function RemixRoute({ onSessionExpired }: { onSessionExpired: () => void }) {
  const { slug = '' } = useParams();
  return <RemixWorkspace key={slug} slug={slug} onSessionExpired={onSessionExpired} />;
}

function RemixWorkspace({ slug, onSessionExpired }: { slug: string; onSessionExpired: () => void }) {
  const navigate = useNavigate();
  const [source, setSource] = useState<GameDetail>();
  const [loadError, setLoadError] = useState('');
  const [reloadCount, setReloadCount] = useState(0);
  const [missingCover, setMissingCover] = useState(false);

  const [instruction, setInstruction] = useState('');
  const [assetMode, setAssetMode] = useState<AssetMode>('inherit');
  const [selectedFile, setSelectedFile] = useState<SelectedImageFile | null>(null);
  const [rawFile, setRawFile] = useState<File | null>(null);
  const [uploadedAssetId, setUploadedAssetId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [needsRefresh, setNeedsRefresh] = useState(false);

  const submissionKey = useRef<string | null>(null);

  useEffect(() => () => {
    if (selectedFile) URL.revokeObjectURL(selectedFile.url);
  }, [selectedFile]);

  useEffect(() => {
    const controller = new AbortController();
    setLoadError('');
    setMissingCover(false);
    void readJson(`/api/games/${encodeURIComponent(slug)}`, controller.signal)
      .then((raw) => {
        if (controller.signal.aborted) return;
        setSource(gameDetailSchema.parse(raw));
        setNeedsRefresh(false);
        submissionKey.current = null;
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setLoadError(displayError(error));
      });
    return () => controller.abort();
  }, [slug, reloadCount]);

  function resetSubmission() {
    submissionKey.current = null;
  }

  function handleFileChange(file: File | undefined) {
    setSelectedFile((current) => {
      if (current) URL.revokeObjectURL(current.url);
      return file ? { name: file.name, size: file.size, url: URL.createObjectURL(file) } : null;
    });
    setRawFile(file ?? null);
    setUploadedAssetId(null);
    setAssetMode(file ? 'replace' : 'inherit');
    setSubmitError('');
    resetSubmission();
  }

  async function uploadAsset(file: File) {
    if (!imageMediaTypes.includes(file.type as (typeof imageMediaTypes)[number])) {
      throw new Error('仅支持 PNG、JPEG 或 WebP 图片。');
    }
    if (file.size > maxImageBytes) {
      throw new Error('图片大小不能超过 5 MiB。');
    }
    const body = new FormData();
    body.append('image', file);
    const uploaded = assetResponse.parse(await requestApi('/api/assets', { method: 'POST', body }));
    return uploaded.assetId;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!source || busy) return;
    const trimmed = instruction.trim();
    if (!trimmed) {
      setSubmitError('请输入基于原作品的二创或修改需求。');
      return;
    }
    setBusy(true);
    setSubmitError('');
    setNeedsRefresh(false);
    try {
      let assetId = uploadedAssetId;
      if (assetMode === 'replace') {
        if (!assetId) {
          if (!rawFile) {
            setSubmitError('请先选择要替换的图片，或改为沿用/移除原素材。');
            return;
          }
          assetId = await uploadAsset(rawFile);
          setUploadedAssetId(assetId);
        }
      }
      const key = submissionKey.current ?? crypto.randomUUID();
      submissionKey.current = key;
      const asset = assetMode === 'replace' && assetId
        ? { policy: 'replace' as const, assetId }
        : { policy: assetMode === 'remove' ? 'remove' as const : 'inherit' as const };
      const response = await requestApi('/api/jobs', {
        ...jsonPost({ mode: 'remix', baseVersionId: source.versionId, instruction: trimmed, asset }),
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      });
      const accepted = jobAccepted.parse(response);
      if (accepted.gameId) {
        navigate(`/studio/drafts/${accepted.gameId}?job=${accepted.jobId}`, { replace: true });
      } else {
        navigate(`/studio?job=${accepted.jobId}`, { replace: true });
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onSessionExpired();
        return;
      }
      if (error instanceof ApiError && error.code === 'BASE_VERSION_UNAVAILABLE') {
        setNeedsRefresh(true);
        setSubmitError('原作品已更新或下架，请刷新源作品信息后重试。');
        return;
      }
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        submissionKey.current = null;
      }
      setSubmitError(error instanceof Error ? displayError(error) : '发起 Remix 失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="container remix-page page-enter">
      <div className="play-topbar">
        <Link className="back-link" to={source ? `/play/${source.slug}` : '/discover'}>
          <span aria-hidden="true">← </span>{source ? '返回游玩页' : '返回发现'}
        </Link>
      </div>

      {!source && !loadError && <p className="meta" role="status">正在读取源作品信息…</p>}
      {loadError && (
        <div className="notice" role="alert">
          <p>{loadError}</p>
          <div className="form-actions">
            <button type="button" onClick={() => setReloadCount((c) => c + 1)}>重试</button>
            <Link className="action secondary" to="/discover">返回发现广场</Link>
          </div>
        </div>
      )}

      {source && (
        <div className="remix-layout">
          <section className="glass-card remix-source-card" aria-label="源作品信息">
            <div className="remix-source-cover" style={{ backgroundColor: source.themeColor }}>
              {missingCover
                ? <span className="cover-fallback-title">{source.title}</span>
                : <img src={source.coverUrl} alt="" onError={() => setMissingCover(true)} />}
            </div>
            <div className="remix-source-body">
              <span className="hero-badge">Remix 二创源作品</span>
              <h1>基于《{source.title}》二创</h1>
              <p className="meta">原作者：{source.author} · 游玩 {source.playCount} 次 · 点赞 {source.likeCount}</p>
              <p className="remix-source-desc">{source.description}</p>
              <div className="remix-source-guide">
                <strong>原版玩法</strong>
                <p>{source.instructions}</p>
              </div>
              {source.tags.length > 0 && (
                <ul className="tags" aria-label="源作品标签">
                  {source.tags.map((tag) => <li key={tag}>{tag}</li>)}
                </ul>
              )}
            </div>
          </section>

          <form className="glass-card creator-form remix-form" onSubmit={(e) => void handleSubmit(e)}>
            <div className="form-field">
              <div className="composer-label-row">
                <label htmlFor="remix-instruction">你的二创想法</label>
                <span className="upload-hint-tag">将创建属于你的独立作品</span>
              </div>
              <textarea
                id="remix-instruction"
                name="instruction"
                required
                maxLength={4000}
                rows={5}
                disabled={busy}
                value={instruction}
                onChange={(e) => { setInstruction(e.target.value); resetSubmission(); }}
                placeholder="描述你想保留的机制，以及要新增或改变的玩法、节奏、美术风格或胜负条件…"
              />
            </div>

            <fieldset className="remix-asset-policy" disabled={busy}>
              <legend>素材处理方式</legend>
              <div className="policy-options">
                <label className="policy-option">
                  <input type="radio" name="assetMode" value="inherit" checked={assetMode === 'inherit'}
                    onChange={() => { setAssetMode('inherit'); resetSubmission(); }} />
                  <span>沿用原作品素材</span>
                </label>
                <label className="policy-option">
                  <input type="radio" name="assetMode" value="remove" checked={assetMode === 'remove'}
                    onChange={() => { setAssetMode('remove'); resetSubmission(); }} />
                  <span>不使用原素材</span>
                </label>
                <label className="policy-option">
                  <input type="radio" name="assetMode" value="replace" checked={assetMode === 'replace'}
                    onChange={() => { setAssetMode('replace'); resetSubmission(); }} />
                  <span>上传新图片替换</span>
                </label>
              </div>
            </fieldset>

            {assetMode === 'replace' && (
              <ImageUploadField
                id="remix-image"
                label="上传替换图片"
                hint="PNG / JPEG / WebP · 最大 5 MiB"
                hintAccent={Boolean(selectedFile)}
                selectedNote="将用于二创版本"
                accept="image/png,image/jpeg,image/webp"
                disabled={busy}
                file={selectedFile}
                clearLabel="移除已选图片"
                onFileChange={handleFileChange}
              />
            )}

            {submitError && (
              <div className="form-error" role="alert">
                <p>{submitError}</p>
                {needsRefresh && (
                  <button type="button" className="secondary" onClick={() => setReloadCount((c) => c + 1)}>
                    刷新源作品
                  </button>
                )}
              </div>
            )}

            <div className="form-actions">
              <button type="submit" disabled={busy}>{busy ? '正在发起 Remix…' : '开始 Remix 生成'}</button>
              <Link className="action secondary" to={`/play/${source.slug}`}>取消</Link>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
