import { normalizePosBarcode } from './posBarcode';

type CatalogSearchItem = {
  name: string;
  name_en?: string | null;
  barcode?: string | null;
  sku?: string | null;
  category_id?: string | null;
};

function normalizeName(value: string) {
  return normalizePosBarcode(value.normalize('NFKC'))
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ').trim().toLocaleLowerCase();
}

function normalizeCode(value: string) {
  // Display matching only. Keep leading zeros and punctuation; scanner
  // identity and the chosen product are still decided by the existing code.
  return normalizePosBarcode(value).toLocaleLowerCase();
}

export function indexCatalogDisplaySearch<T extends CatalogSearchItem>(products: readonly T[]) {
  return products.map((product, index) => ({
    product, index,
    names: [normalizeName(product.name), normalizeName(product.name_en ?? '')].filter(Boolean),
    barcode: normalizeCode(product.barcode ?? ''),
    sku: normalizeCode(product.sku ?? ''),
  }));
}

export function searchIndexedCatalog<T extends CatalogSearchItem>(
  entries: ReturnType<typeof indexCatalogDisplaySearch<T>>, query: string, categoryId = '',
): T[] {
  const text = normalizeName(query);
  const code = normalizeCode(query);
  const scoped = entries.filter(({product}) => !categoryId || product.category_id === categoryId);
  if (!text && !code) return scoped.map(({product}) => product);
  const tokens = text.split(' ').filter(Boolean);

  return scoped.flatMap(entry => {
    const {names, barcode, sku} = entry;
    const codes = [barcode, sku].filter(Boolean);
    const fields = [...names, ...codes];
    let rank: number | undefined;
    if (code && barcode === code) rank = 0;
    else if (code && sku === code) rank = 1;
    else if (text && names.includes(text)) rank = 2;
    else if ((text && names.some(name => name.startsWith(text))) || (code && codes.some(value => value.startsWith(code)))) rank = 3;
    else if ((text && names.some(name => name.includes(text))) || (code && codes.some(value => value.includes(code)))) rank = 4;
    else if (tokens.length > 0 && tokens.every(token => fields.some(field => field.includes(token)))) rank = 5;
    return rank === undefined ? [] : [{...entry,rank}];
  }).sort((a,b) => a.rank - b.rank || a.index - b.index).map(({product}) => product);
}
