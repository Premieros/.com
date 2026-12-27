export {readLocalImage as readPurchaseInvoiceImage,verifyInvoiceImage,type OcrResult} from '@/lib/ocr/localImageOcr';
export { normalizeInvoiceText } from '@/lib/ocr/imageReviewRows';
import { parseImageReviewRows, type ImageReviewLine } from '@/lib/ocr/imageReviewRows';
export type ReviewLine = ImageReviewLine;
export function reviewInvoiceText(text: string): ReviewLine[] {
  return parseImageReviewRows(text,'purchase').rows;
}
