export async function shareOrCopyLink(params: {
  url: string;
  title: string;
}): Promise<'shared' | 'copied'> {
  const fullUrl = params.url.startsWith('http')
    ? params.url
    : new URL(params.url, window.location.origin).toString();

  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({
        title: params.title,
        url: fullUrl,
      });
      return 'shared';
    } catch {
      // User dismissed or Web Share unavailable in iframe; fallback to clipboard copy
    }
  }

  await navigator.clipboard.writeText(fullUrl);
  return 'copied';
}

export async function shareCachedFileOrLink(params: {
  blob?: Blob;
  filename?: string;
  mimeType?: string;
  fallbackUrl: string;
  title: string;
}): Promise<'shared' | 'copied'> {
  if (params.blob && params.filename && typeof navigator.share === 'function') {
    try {
      const file = new File([params.blob], params.filename, {
        type: params.mimeType || params.blob.type || 'video/mp4',
      });
      if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: params.title,
          files: [file],
        });
        return 'shared';
      }
    } catch {
      // Fallback to link share/copy
    }
  }

  return shareOrCopyLink({ url: params.fallbackUrl, title: params.title });
}
