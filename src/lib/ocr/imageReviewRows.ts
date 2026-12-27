// Private, local image-reading review profiles. OCR output is a suggestion,
// never a confirmed business value or an instruction to mutate records.
export type ImageReviewProfile = 'purchase' | 'catalog' | 'stock_count';
export type ImageReviewLine = {
  source: string; name: string; code: string; quantity: string; price: string; unit: string;
  kind: 'item' | 'unresolved' | 'summary';
};

export function normalizeInvoiceText(value: string) {
  return value.normalize('NFKC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/\u066b/g, '.').replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').trim().toLocaleLowerCase();
}

const num = /^\d+(?:\.\d+)?$/;
const knownUnit = /^(?:kg|g|mg|l|ml|pc|pcs|piece|pieces|box|pack|carton|liter|meter|gram|m|كجم|كيلو|كيلوجرام|جم|جرام|لتر|متر|مل|قطعة|قطعه|علبة|علبه|كرتونة|كرتونه|كرتون|عبوة|عبوه)$/i;
const summary = /^(?:total|subtotal|tax|vat|invoice|purchase invoice|date|discount|amount due|balance|supplier|customer|grand total)(?:\b|\s|:)|^(?:اجمالي|المجموع|الضريبه|ضريبة|فاتورة|تاريخ|خصم|المورد|العميل|صافي)(?:\s|:|$)/i;
const header = /^(?:item|product|description|name|sku|barcode|code|الصنف|البيان|الوصف|اسم الصنف|كود|باركود)\s+(?:qty|quantity|price|unit|الكميه|الكمية|السعر|الوحدة|الوحده)(?:\s|$)/i;
const explicitCode = /^(?:sku|barcode|code|كود|باركود)\s*[:#]?\s*([\p{L}\p{N}._/-]{1,64})(?:\s+|$)/iu;
const textHasName = (s: string) => /\p{L}/u.test(s);
const finite = (s: string) => num.test(s) && Number.isFinite(Number(s));
const quantityOk = (s: string) => finite(s) && Number(s) > 0;
const matchesTotal = (q: string,p: string,t: string) =>
  quantityOk(q) && finite(p) && finite(t) && Math.abs(Math.round(Number(q)*Number(p)*100)-Math.round(Number(t)*100)) <= 1;

function parseLine(source: string,profile: ImageReviewProfile): ImageReviewLine {
  let normalized=normalizeInvoiceText(source).replace(/\s+/g,' ');
  const empty:ImageReviewLine={source,name:'',code:'',quantity:'',price:'',unit:'',kind:'unresolved'};
  if(summary.test(normalized)||header.test(normalized))return {...empty,kind:'summary'};
  const mark=normalized.match(explicitCode);
  let code=mark?.[1]??'';
  if(mark)normalized=normalized.slice(mark[0].length).trim();
  let tokens=normalized.split(' ').filter(Boolean);
  // In written catalogue lists a leading multi-digit field is a visible
  // code suggestion; the user must review it before any save.
  if(profile==='catalog'&&!code&&/^\d{4,40}$/.test(tokens[0]??'')&&textHasName(tokens.slice(1).join(' '))){
    code=tokens[0];tokens=tokens.slice(1);
  }
  const result={...empty,code};
  if(profile==='purchase'){
    // A third trailing number is accepted only if it is a matching line
    // total; it is never interpreted as an extra quantity or unit price.
    const end=tokens.length;
    // Recognize quantity + unit + unit price + checked line total before
    // considering shorter layouts. A conflicting total leaves amounts blank.
    if(end>=4&&quantityOk(tokens[end-4])&&knownUnit.test(tokens[end-3])&&finite(tokens[end-2])&&finite(tokens[end-1])){
      const name=tokens.slice(0,-4).join(' ');
      if(textHasName(name)||code){
        if(matchesTotal(tokens[end-4],tokens[end-2],tokens[end-1]))return {...result,name,quantity:tokens[end-4],unit:tokens[end-3],price:tokens[end-2],kind:'item'};
        return {...result,name,unit:tokens[end-3]};
      }
    }
    if(end>=3&&matchesTotal(tokens[end-3],tokens[end-2],tokens[end-1])){
      const name=tokens.slice(0,-3).join(' ');
      if(textHasName(name)||code) return {...result,name,quantity:tokens[end-3],price:tokens[end-2],kind:'item'};
    }
    if(end>=3&&quantityOk(tokens[end-3])&&knownUnit.test(tokens[end-2])&&finite(tokens[end-1])){
      const name=tokens.slice(0,-3).join(' ');
      if(textHasName(name)||code)return {...result,name,quantity:tokens[end-3],unit:tokens[end-2],price:tokens[end-1],kind:'item'};
    }
    if(end>=2&&quantityOk(tokens[end-2])&&finite(tokens[end-1])){
      const name=tokens.slice(0,-2).join(' ');
      // Explicit codes identify the item, not the meaning of inconsistent
      // numeric columns. Never reinterpret an unreconciled total as price.
      if(num.test(tokens[end-3]??'')){
        return {...result,name:tokens.slice(0,-3).join(' ')};
      }
      if((textHasName(name)||code)&&!(end>=4&&knownUnit.test(tokens[end-3]??'')))return {...result,name,quantity:tokens[end-2],price:tokens[end-1],kind:'item'};
    }
  }else if(profile==='stock_count'){
    if(knownUnit.test(tokens[tokens.length-1]??'')){result.unit=tokens[tokens.length-1]!;tokens=tokens.slice(0,-1);}
    const qty=tokens[tokens.length-1]??'',name=tokens.slice(0,-1).join(' ');
    if(finite(qty)&&(textHasName(name)||code)&&!num.test(tokens[tokens.length-2]??''))return {...result,name,quantity:qty,kind:'item'};
  }else{
    if(knownUnit.test(tokens[tokens.length-1]??'')){result.unit=tokens[tokens.length-1]!;tokens=tokens.slice(0,-1);}
    else if(tokens.length>=3&&knownUnit.test(tokens[tokens.length-2]??'')&&finite(tokens[tokens.length-1])){
      result.unit=tokens[tokens.length-2]!;tokens=[...tokens.slice(0,-2),tokens[tokens.length-1]];
    }
    const price=tokens[tokens.length-1]??'',name=tokens.slice(0,-1).join(' ');
    if(finite(price)&&(textHasName(name)||code)&&!num.test(tokens[tokens.length-2]??''))return {...result,name,price,kind:'item'};
    if(textHasName(tokens.join(' '))&&!tokens.some(t=>num.test(t)))return {...result,name:tokens.join(' '),kind:'item'};
  }
  return result;
}

export const MAX_REVIEW_ROWS=200;
export function parseImageReviewRows(text:string,profile:ImageReviewProfile){
  const source=text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  return {rows:source.slice(0,MAX_REVIEW_ROWS).map(line=>parseLine(line,profile)),omitted:Math.max(0,source.length-MAX_REVIEW_ROWS)};
}
