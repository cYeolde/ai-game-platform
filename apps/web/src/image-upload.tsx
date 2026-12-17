import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';

export interface SelectedImageFile {
  name: string;
  size: number;
  url: string;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ImageUploadField({
  id,
  label,
  hint = '可选 · 最大 5 MiB',
  name = 'image',
  accept,
  disabled = false,
  file,
  onFileChange,
}: {
  id: string;
  label: string;
  hint?: string;
  name?: string;
  accept: string;
  disabled?: boolean;
  file?: SelectedImageFile | null;
  onFileChange?: (file: File | undefined) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [internalFile, setInternalFile] = useState<SelectedImageFile | null>(null);
  const controlled = file !== undefined;
  const activeFile = controlled ? file : internalFile;

  useEffect(() => () => {
    if (internalFile) URL.revokeObjectURL(internalFile.url);
  }, [internalFile]);

  useEffect(() => {
    if (controlled) return;
    const form = inputRef.current?.form;
    if (!form) return;
    function handleReset() {
      setInternalFile(null);
    }
    form.addEventListener('reset', handleReset);
    return () => form.removeEventListener('reset', handleReset);
  }, [controlled]);

  function applyFile(next: File | undefined) {
    if (!controlled) {
      setInternalFile((current) => {
        if (current) URL.revokeObjectURL(current.url);
        return next ? { name: next.name, size: next.size, url: URL.createObjectURL(next) } : null;
      });
    }
    onFileChange?.(next);
  }

  function clearFile() {
    if (disabled) return;
    if (inputRef.current) inputRef.current.value = '';
    applyFile(undefined);
  }

  function handleDragEnter(event: DragEvent<HTMLDivElement>) {
    if (disabled) return;
    event.preventDefault();
    setDragging(true);
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    if (disabled) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragging(false);
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;
    const dropped = event.dataTransfer.files?.[0];
    if (!dropped) return;
    if (inputRef.current) {
      try {
        const dt = new DataTransfer();
        dt.items.add(dropped);
        inputRef.current.files = dt.files;
      } catch {
        // Fallback when DataTransfer constructor is restricted.
      }
    }
    applyFile(dropped);
  }

  return (
    <div className="form-field upload-group">
      <div className="upload-label-row">
        <label className="upload-label" htmlFor={id}>{label}</label>
        {hint && <span className="upload-hint-tag">{hint}</span>}
      </div>

      <div
        className={`upload-dropzone${dragging ? ' is-dragging' : ''}${activeFile ? ' has-file' : ''}${disabled ? ' is-disabled' : ''}`}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <input
          ref={inputRef}
          id={id}
          className="sr-only"
          name={name}
          type="file"
          disabled={disabled}
          accept={accept}
          onChange={(event) => applyFile(event.target.files?.[0])}
        />

        {activeFile ? (
          <div className="upload-selected">
            <img className="upload-thumb" src={activeFile.url} alt="" />
            <div className="upload-file-meta">
              <span className="upload-file-name" title={activeFile.name}>{activeFile.name}</span>
              <span className="upload-file-size">{formatFileSize(activeFile.size)}</span>
            </div>
            <div className="upload-file-actions">
              <button type="button" className="upload-replace-btn" disabled={disabled}
                onClick={() => inputRef.current?.click()}>更换</button>
              <button type="button" className="upload-clear-btn" disabled={disabled}
                onClick={clearFile} aria-label="移除已选图片">
                <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M3.5 3.5L10.5 10.5M10.5 3.5L3.5 10.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                </svg>
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="upload-trigger" disabled={disabled}
            onClick={() => inputRef.current?.click()}>
            <span className="upload-icon-box" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                <rect x="3" y="4" width="18" height="16" rx="3.5" stroke="currentColor" strokeWidth="1.6" />
                <circle cx="8.75" cy="9.5" r="1.5" fill="currentColor" />
                <path d="M4.5 17.5L9.5 12.8C10.1 12.2 11 12.2 11.6 12.8L14.2 15.2L16.3 13.3C16.9 12.8 17.8 12.8 18.4 13.4L20 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span className="upload-copy">
              <span className="upload-primary-text">点击上传或拖拽图片</span>
              <span className="upload-secondary-text">支持 PNG、JPG、WebP 格式</span>
            </span>
            <span className="upload-cta-pill">选择图片</span>
          </button>
        )}
      </div>
    </div>
  );
}
