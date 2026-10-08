import { useEffect, useState, type ReactNode } from 'react';
import { FACE_LABEL } from '../lib/format';
import { signedUrl } from '../lib/supabase';

export function FaceTag({ status }: { status: string | null | undefined }) {
  if (!status) return <span className="dim">—</span>;
  const cls =
    status === 'ok' || status === 'match' ? 'tag-ok'
      : status === 'mismatch' ? 'tag-bad'
        : status === 'no_face' || status === 'multiple_faces' || status === 'missing' ? 'tag-face'
          : status === 'error' ? 'tag-warn' : 'tag-neutral';
  return <span className={`tag ${cls}`}>{FACE_LABEL[status] ?? status}</span>;
}

export function Notice({ kind, children }: { kind: 'error' | 'ok' | 'info'; children: ReactNode }) {
  return <div className={`notice notice-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</div>;
}

/** Фото из приватного бакета через signed URL. */
export function Photo({ bucket, path, caption, aside, footer }: {
  bucket: 'selfies' | 'face-references';
  path: string | null | undefined;
  caption: string;
  aside?: ReactNode;
  /** Под подписью, например статус проверки этого фото. */
  footer?: ReactNode;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    if (!path) return;
    signedUrl(bucket, path).then((u) => {
      if (!alive) return;
      if (u) setUrl(u);
      else setFailed(true);
    });
    return () => {
      alive = false;
    };
  }, [bucket, path]);

  return (
    <figure className="photo" style={{ margin: 0 }}>
      <div className="photo-frame">
        {!path ? 'нет фото' : failed ? 'фото удалено по сроку хранения' : url ? <img src={url} alt={caption} loading="lazy" /> : '…'}
      </div>
      <figcaption className="photo-cap">
        <span>{caption}</span>
        {aside}
      </figcaption>
      {footer ? <div>{footer}</div> : null}
    </figure>
  );
}

export function usePolling<T>(load: () => Promise<T>, ms: number, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const run = () =>
      load()
        .then((d) => alive && (setData(d), setError(null)))
        .catch((e: Error) => alive && setError(e.message));
    run();
    const t = setInterval(run, ms);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error };
}
