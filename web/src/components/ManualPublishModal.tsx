import { useEffect, useState } from 'react';
import { Copy, Download, ExternalLink, ShieldCheck } from 'lucide-react';
import { cleanPostText } from '../cleanPostText';
import { copyPost, exportPng } from '../manualExport';
import type { Community, PostImage } from '../types';
import { Modal } from './Modal';
import { Avatar, Callout, Spinner } from './ui';

interface Props {
  community: Community;
  text: string;
  images: PostImage[];
  onClose: () => void;
}

interface Photo {
  blob: Blob;
  url: string;
}

export function ManualPublishModal({ community, text, images, onClose }: Props) {
  const [clean] = useState(() => cleanPostText(text).trim());
  const [sources] = useState(() => images.map((image) => image.url));
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState('');
  const target = community.isDemo ? '' : community.vkGroupId > 0 ? `club${community.vkGroupId}` : community.screenName;
  const ready = photos.length === sources.length;

  useEffect(() => {
    let closed = false;
    const prepared: Photo[] = [];
    async function prepare() {
      for (const source of sources) {
        const blob = await exportPng(source);
        if (closed) return;
        prepared.push({ blob, url: URL.createObjectURL(blob) });
        setPhotos([...prepared]);
      }
    }
    void prepare().catch(() => { if (!closed) setFailed(true); });
    return () => {
      closed = true;
      prepared.forEach((photo) => URL.revokeObjectURL(photo.url));
    };
  }, [sources]);

  async function copy(what: 'all' | 'text' | Photo) {
    try {
      if (what === 'all') await copyPost(clean, photos.map((photo) => photo.blob));
      else if (what === 'text') await navigator.clipboard.writeText(clean);
      else await navigator.clipboard.write([new ClipboardItem({ 'image/png': what.blob })]);
      setStatus(what === 'all' ? 'Скопировано. Если VK вставит только часть поста, перенесите текст и фото отдельно.'
        : what === 'text' ? 'Текст скопирован.' : 'Изображение скопировано.');
    } catch {
      setStatus('Буфер обмена недоступен. Выделите текст вручную и скачайте PNG.');
    }
  }

  return (
    <Modal title="Ручная публикация" size="lg" onClose={onClose} icon={<Copy size={19} />}
      subtitle="Скопируйте пост и вставьте его в VK. Оригиналы останутся в редакторе."
      footer={<>
        <span className="manual-status" role="status">{status}</span>
        {sources.length > 0 && (
          <button className="btn btn--primary" type="button" disabled={!ready} onClick={() => void copy('all')}>
            <Copy size={16} /> Скопировать всё
          </button>
        )}
        <a className="btn btn--secondary" href={`https://vk.com/${target ? encodeURIComponent(target) : 'groups'}`} target="_blank" rel="noreferrer">
          {target ? 'Открыть паблик' : 'Открыть VK'} <ExternalLink size={15} />
        </a>
      </>}
    >
      <article className="vk-post manual-post">
        <div className="vk-post__top">
          <Avatar community={community} size="md" />
          <div className="vk-post__author">
            <div className="vk-post__name">{community.name}</div>
            <div className="vk-post__time">{clean === text ? 'Текст поста' : 'Текст после очистки'} · {clean.length} знаков</div>
          </div>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => void copy('text')}>
            <Copy size={14} /> Копировать текст
          </button>
        </div>
        <div className="vk-post__text vk-post__text-wrap">{clean}</div>
        {photos.map((photo, i) => (
          <div key={photo.url}>
            <img className="manual-photo" src={photo.url} alt={`Иллюстрация ${i + 1}`} />
            <div className="manual-actions">
              <span><ShieldCheck size={15} /> PNG без метаданных</span>
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => void copy(photo)}>
                <Copy size={14} /> Копировать фото
              </button>
              <a className="btn btn--secondary btn--sm" href={photo.url} download={`photo-${i + 1}.png`}>
                <Download size={14} /> Скачать PNG
              </a>
            </div>
          </div>
        ))}
        {failed ? <Callout tone="error">Не удалось подготовить все фото. Проверьте изображения в редакторе.</Callout>
          : !ready && <div className="manual-actions"><Spinner size={16} /> Очищаем фото {photos.length + 1} из {sources.length}…</div>}
      </article>
    </Modal>
  );
}
