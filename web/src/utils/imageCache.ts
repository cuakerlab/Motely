/**
 * 前端图片缓存管理器：
 * 1. 为 E2EE 加密图片提供会话级解密缓存与并发去重（切编辑/预览不重复下载解密），
 *    锁定保险库或退出登录时立即 revoke 全部明文 ObjectURL；
 * 2. 记录已加载完毕的普通图片 URL，切回时直接瞬显避免多余过渡动画。
 */

const e2eeUrlCache = new Map<string, string>();
const e2eeInflight = new Map<string, Promise<string>>();
const loadedNormalImages = new Set<string>();

export function isNormalImageLoaded(url: string): boolean {
  return loadedNormalImages.has(url);
}

export function markNormalImageLoaded(url: string): void {
  if (loadedNormalImages.size > 500) {
    loadedNormalImages.clear();
  }
  loadedNormalImages.add(url);
}

export function getCachedE2eeImageUrl(sha: string): string | null {
  return e2eeUrlCache.get(sha) ?? null;
}

export async function getOrDecryptE2eeImage(
  sha: string,
  loader: () => Promise<Uint8Array>,
  mime: string,
): Promise<string> {
  const cached = e2eeUrlCache.get(sha);
  if (cached) {
    return cached;
  }
  const existingPromise = e2eeInflight.get(sha);
  if (existingPromise) {
    return existingPromise;
  }

  const task = loader()
    .then((plain) => {
      // 如果在解密期间被清理或已有并发完成，优先复用
      const already = e2eeUrlCache.get(sha);
      if (already) return already;
      const copy = new Uint8Array(plain.byteLength);
      copy.set(plain);
      const url = URL.createObjectURL(new Blob([copy.buffer], { type: mime || 'application/octet-stream' }));
      e2eeUrlCache.set(sha, url);
      return url;
    })
    .finally(() => {
      e2eeInflight.delete(sha);
    });

  e2eeInflight.set(sha, task);
  return task;
}

export function clearE2eeImageCache(): void {
  for (const url of e2eeUrlCache.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* ignore */
    }
  }
  e2eeUrlCache.clear();
  e2eeInflight.clear();
}

export function clearAllImageCaches(): void {
  clearE2eeImageCache();
  loadedNormalImages.clear();
}
