import { image } from '@kit.ImageKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const LOG_DOMAIN = 0x0001;
const LOG_TAG = 'MotelyImageCompressor';

/** 长边超过该像素才做缩放 */
const MAX_EDGE = 1600;
/** 体积超过该字节数才做重编码 */
const MAX_BYTES = 1024 * 1024;
/** JPEG / WEBP 重编码质量 */
const REENCODE_QUALITY = 85;

/** 某种输入 MIME 对应的输出格式与扩展名 */
interface FormatPlan {
  output: string;
  ext: string;
}

export interface CompressedImage {
  bytes: Uint8Array;
  mime: string;
  fileName: string;
  changed: boolean;
}

/**
 * 决定某种 MIME 该压成什么格式。
 * PNG 保持 PNG（缩放本身就能大幅减小体积，且不会丢透明通道）；
 * BMP 转 JPEG（本身无透明，且体积虚高）。
 */
function planFor(mime: string): FormatPlan | null {
  if (mime === 'image/jpeg' || mime === 'image/jpg') {
    const plan: FormatPlan = { output: 'image/jpeg', ext: 'jpg' };
    return plan;
  }
  if (mime === 'image/png') {
    const plan: FormatPlan = { output: 'image/png', ext: 'png' };
    return plan;
  }
  if (mime === 'image/webp') {
    const plan: FormatPlan = { output: 'image/webp', ext: 'webp' };
    return plan;
  }
  if (mime === 'image/bmp') {
    const plan: FormatPlan = { output: 'image/jpeg', ext: 'jpg' };
    return plan;
  }
  return null;
}

function replaceExtension(fileName: string, ext: string): string {
  const dot = fileName.lastIndexOf('.');
  const base = dot > 0 ? fileName.substring(0, dot) : fileName;
  return `${base}.${ext}`;
}

/**
 * 上传前按需压缩图片。
 *
 * 跨洋链路上有效上传带宽只有几十到几百 KB/s，一张 5MB 的图库原图要传十几秒，
 * 缩放 + 重编码能把这个时间压到秒级。
 *
 * 判定规则（智能压缩）：
 * - 非图片 MIME：原样返回
 * - 体积 ≤ 1MB：原样返回（小图压缩收益抵不上解码与二次劣化）
 * - 体积超阈值：按比例缩放到长边 ≤ 1600，再按原格式重编码
 * - 压完反而更大：丢弃压缩结果，用原图
 */
export async function compressImageIfNeeded(
  bytes: Uint8Array,
  mime: string,
  fileName: string,
): Promise<CompressedImage> {
  const original: CompressedImage = {
    bytes: bytes,
    mime: mime,
    fileName: fileName,
    changed: false,
  };

  const plan = planFor(mime);
  if (!plan) {
    return original;
  }
  if (bytes.byteLength <= MAX_BYTES) {
    return original;
  }

  let source: image.ImageSource | null = null;
  let pixelMap: image.PixelMap | null = null;
  try {
    source = image.createImageSource(bytes.buffer as ArrayBuffer);
    const info = await source.getImageInfo();
    const width = info.size.width;
    const height = info.size.height;
    const longEdge = Math.max(width, height);
    if (longEdge <= 0 || width <= 0 || height <= 0) {
      return original;
    }

    // 长边没超阈值就只重编码不缩放
    const scale = longEdge > MAX_EDGE ? MAX_EDGE / longEdge : 1;
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));
    const desired: image.Size = { width: targetW, height: targetH };

    pixelMap = await source.createPixelMap({ desiredSize: desired });

    const packer = image.createImagePacker();
    const packingOption: image.PackingOption = {
      format: plan.output,
      quality: REENCODE_QUALITY,
    };
    const packed = await packer.packing(pixelMap, packingOption);
    const packedBytes = new Uint8Array(packed);

    if (packedBytes.byteLength >= bytes.byteLength) {
      // 压缩没收益，留原图
      return original;
    }

    hilog.info(
      LOG_DOMAIN,
      LOG_TAG,
      '图片压缩: %{public}s %{public}d 字节 -> %{public}d 字节 (%{public}d x %{public}d)',
      fileName,
      bytes.byteLength,
      packedBytes.byteLength,
      targetW,
      targetH,
    );

    const result: CompressedImage = {
      bytes: packedBytes,
      mime: plan.output,
      fileName: replaceExtension(fileName, plan.ext),
      changed: true,
    };
    return result;
  } catch (err) {
    hilog.warn(LOG_DOMAIN, LOG_TAG, '图片压缩失败，使用原图: %{public}s', JSON.stringify(err));
    return original;
  } finally {
    if (pixelMap) {
      try {
        await pixelMap.release();
      } catch {
        // ignore
      }
    }
    if (source) {
      try {
        await source.release();
      } catch {
        // ignore
      }
    }
  }
}
