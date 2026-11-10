import { BRAND_SPEECH_ALIASES } from './default-category-aliases';

export interface VoiceCategoryRef {
  id: string;
  slug: string;
  name: string;
  nameHi?: string | null;
  aliases: string[];
}

export interface VoiceProductSnapshot {
  id: string;
  slug: string;
  name: string;
  brand: string | null;
  categoryId: string;
  categorySlug: string;
  categoryName: string;
  price: number;
  unit: string;
  imageUrl: string | null;
  stockLeft: number;
}

export type VoiceIntent =
  'category_search' | 'product_search' | 'clarify' | 'no_results';

export type VoiceOutcomeCode =
  'ok' | 'unclear' | 'no_results' | 'clarify' | 'out_of_stock';

export interface VoiceNavigation {
  type: 'category_listing' | 'product_detail' | 'search' | 'none';
  categoryId?: string;
  categorySlug?: string;
  categoryName?: string;
  productSlug?: string;
  productId?: string;
  query?: string;
  brand?: string;
  search?: string;
  minPrice?: number;
  maxPrice?: number;
}

export interface VoiceChoice {
  label: string;
  navigation: VoiceNavigation;
}

export interface VoiceFilters {
  brand?: string;
  search?: string;
  minPrice?: number;
  maxPrice?: number;
}

export interface ParsedVoice {
  kind: 'search' | 'unclear' | 'clarify';
  clarifyReason?: 'vague' | 'broad' | 'multi';
  categories: VoiceCategoryRef[];
  brand: string | null;
  productQuery: string;
  minPrice?: number;
  maxPrice?: number;
  availabilityAsked: boolean;
}

export interface VoiceDecision {
  transcript: string;
  intent: VoiceIntent;
  code: VoiceOutcomeCode;
  query: string;
  category: VoiceCategoryRef | null;
  categories: VoiceCategoryRef[];
  brand: string | null;
  filters: VoiceFilters;
  availability: {
    asked: boolean;
    status: 'in_stock' | 'out_of_stock' | 'unknown';
    inStockCount: number | null;
  };
  total: number;
  results: VoiceProductSnapshot[];
  navigation: VoiceNavigation | null;
  choices: VoiceChoice[];
  autoNavigate: boolean;
  message: string;
}

const FILLER_TOKENS = new Set([
  'show',
  'me',
  'find',
  'search',
  'the',
  'a',
  'an',
  'please',
  'some',
  'for',
  'products',
  'product',
  'items',
  'item',
  'material',
  'materials',
  'i',
  'need',
  'want',
  'get',
  'give',
  'open',
  'display',
  'look',
  'looking',
  'buy',
  'order',
  'of',
  'my',
  'to',
  'in',
  'on',
  'with',
  'and',
  'or',
  'bags',
  'bag',
  'per',
  'piece',
  'pieces',
  'unit',
  'rupees',
  'rupee',
  'rs',
  'inr',
  'रुपये',
  'रुपए',
  'रुपया',
  'is',
  'are',
  'was',
  'do',
  'you',
  'have',
  'any',
  'दिखाओ',
  'दिखाएं',
  'दिखाइए',
  'दिखा',
  'मुझे',
  'चाहिए',
  'चाहता',
  'चाहती',
  'हूं',
  'हूँ',
  'खोजो',
  'ढूंढो',
  'ढूँढो',
  'का',
  'की',
  'के',
  'में',
  'से',
  'को',
  'एक',
  'वाला',
  'वाली',
  'वाले',
  'सामान',
  'प्रोडक्ट',
  'प्रोडक्ट्स',
  'करो',
  'करें',
  'है',
  'हैं',
  'बताओ',
  'बताएं',
  'कम',
  'नीचे',
]);

const BROAD_PHRASES = [
  'building materials',
  'building material',
  'construction materials',
  'construction material',
  'all materials',
  'all products',
  'building saaman',
];

const VAGUE_PHRASES = [
  'that product',
  'this product',
  'that one',
  'this one',
  'same product',
  'something',
  'anything',
  'वो वाला',
  'ये वाला',
  'यह वाला',
  'वो प्रोडक्ट',
  'ये प्रोडक्ट',
];

const HINDI_NUMBER_PHRASES: [RegExp, string][] = [
  [/चार\s*सौ/g, '400'],
  [/तीन\s*सौ/g, '300'],
  [/दो\s*सौ/g, '200'],
  [/पाँच\s*सौ/g, '500'],
  [/पांच\s*सौ/g, '500'],
  [/छह\s*सौ/g, '600'],
  [/सात\s*सौ/g, '700'],
  [/आठ\s*सौ/g, '800'],
  [/नौ\s*सौ/g, '900'],
  [/एक\s*सौ/g, '100'],
  [/एक\s*हज़ार/g, '1000'],
  [/एक\s*हजार/g, '1000'],
];

const MAX_PRICE_PATTERNS = [
  /(?:under|below|less than|upto|up to|within|cheaper than|max|maximum)\s*(?:rupees|rs|inr)?\s*(\d+(?:\.\d+)?)/,
  /(\d+(?:\.\d+)?)\s*(?:rupees|rs|inr|रुपये|रुपए|रु)?\s*(?:से कम|से नीचे|or less|and below|max|under|below)/,
  /(?:से कम|से नीचे|के अंदर)\s*(?:रुपये|रुपए|रु|rupees|rs)?\s*(\d+(?:\.\d+)?)/,
  /(\d+(?:\.\d+)?)\s*(?:रुपये|रुपए|रु|rupees|rs|inr)\s*(?:से कम|से नीचे|तक)/,
];

const MIN_PRICE_PATTERNS = [
  /(?:above|over|more than|min|minimum|at least)\s*(?:rupees|rs|inr)?\s*(\d+(?:\.\d+)?)/,
  /(\d+(?:\.\d+)?)\s*(?:rupees|rs|inr|रुपये|रुपए|रु)?\s*(?:से ज्यादा|से अधिक|से ऊपर|and above|or more)/,
];

export function normalizeVoiceText(input: string): string {
  let text = input.normalize('NFKC').toLowerCase();
  text = text.replace(/[०-९]/g, (digit) => String('०१२३४५६७८९'.indexOf(digit)));
  text = text.replace(/₹/g, ' rupees ');
  text = text.replace(/[.,!?;:|/\\()[\]"'“”]/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  for (const [pattern, replacement] of HINDI_NUMBER_PHRASES) {
    text = text.replace(pattern, ` ${replacement} `);
  }
  return text.replace(/\s+/g, ' ').trim();
}

function findPhrase(
  haystack: string,
  phrase: string,
): { start: number; end: number } | null {
  const needle = phrase.trim().toLowerCase();
  if (needle.length < 2) return null;
  let from = 0;
  while (from < haystack.length) {
    const index = haystack.indexOf(needle, from);
    if (index < 0) return null;
    const beforeOk = index === 0 || /\s/.test(haystack[index - 1] ?? '');
    const afterIndex = index + needle.length;
    const afterOk =
      afterIndex >= haystack.length || /\s/.test(haystack[afterIndex] ?? '');
    if (beforeOk && afterOk) return { start: index, end: afterIndex };
    from = index + 1;
  }
  return null;
}

function maskSpan(text: string, start: number, end: number): string {
  return (
    text.slice(0, start) +
    ' '.repeat(Math.max(0, end - start)) +
    text.slice(end)
  );
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function extractPrice(text: string): {
  text: string;
  minPrice?: number;
  maxPrice?: number;
} {
  let next = text;
  let minPrice: number | undefined;
  let maxPrice: number | undefined;

  for (const pattern of MAX_PRICE_PATTERNS) {
    const match = pattern.exec(next);
    if (!match?.[1]) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= 0 && value <= 10_000_000) {
      maxPrice = value;
      next = collapse(
        maskSpan(next, match.index, match.index + match[0].length),
      );
    }
    break;
  }

  for (const pattern of MIN_PRICE_PATTERNS) {
    const match = pattern.exec(next);
    if (!match?.[1]) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= 0 && value <= 10_000_000) {
      minPrice = value;
      next = collapse(
        maskSpan(next, match.index, match.index + match[0].length),
      );
    }
    break;
  }

  return { text: next, minPrice, maxPrice };
}

function availabilityAsked(text: string): boolean {
  return /available|availability|in stock|उपलब्ध|मिलता|मिलेगा|मिलती/.test(text);
}

function stripAvailability(text: string): string {
  return text
    .replace(/in stock/g, ' ')
    .replace(/availability/g, ' ')
    .replace(/available/g, ' ')
    .replace(/उपलब्ध/g, ' ')
    .replace(/मिलती/g, ' ')
    .replace(/मिलता/g, ' ')
    .replace(/मिलेगा/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface Span {
  start: number;
  end: number;
  category: VoiceCategoryRef;
}

function matchCategories(
  text: string,
  categories: VoiceCategoryRef[],
): {
  text: string;
  categories: VoiceCategoryRef[];
} {
  const spans: Span[] = [];
  for (const category of categories) {
    let best: Span | null = null;
    const phrases = uniquePhrases([
      category.name,
      category.nameHi ?? '',
      category.slug.replace(/-/g, ' '),
      ...category.aliases,
    ]);
    for (const phrase of phrases) {
      const hit = findPhrase(text, phrase);
      if (!hit) continue;
      const length = hit.end - hit.start;
      if (!best || length > best.end - best.start) {
        best = { ...hit, category };
      }
    }
    if (best) spans.push(best);
  }

  spans.sort(
    (a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start,
  );
  const accepted: Span[] = [];
  for (const span of spans) {
    const overlaps = accepted.some(
      (other) => span.start < other.end && span.end > other.start,
    );
    if (!overlaps) accepted.push(span);
  }
  accepted.sort((a, b) => b.end - b.start - (a.end - a.start));

  let remaining = text;
  for (const span of [...accepted].sort((a, b) => b.start - a.start)) {
    remaining = maskSpan(remaining, span.start, span.end);
  }

  return {
    text: collapse(remaining),
    categories: accepted
      .sort((a, b) => a.start - b.start)
      .map((span) => span.category),
  };
}

function matchBrand(
  text: string,
  brands: string[],
): {
  text: string;
  brand: string | null;
} {
  type BrandSpan = { start: number; end: number; brand: string };
  const spans: BrandSpan[] = [];

  for (const brand of brands) {
    const phrases = new Set<string>([brand.toLowerCase()]);
    for (const alias of BRAND_SPEECH_ALIASES) {
      if (alias.matches(brand)) {
        for (const phrase of alias.phrases) phrases.add(phrase);
      }
    }
    for (const phrase of phrases) {
      const hit = findPhrase(text, phrase);
      if (!hit) continue;
      spans.push({ ...hit, brand });
    }
  }

  spans.sort(
    (a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start,
  );
  const best = spans[0];
  if (!best) return { text, brand: null };
  return {
    text: collapse(maskSpan(text, best.start, best.end)),
    brand: best.brand,
  };
}

function leftoverQuery(text: string): string {
  return text
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 1 && !FILLER_TOKENS.has(token))
    .filter((token) => !/^\d+(?:\.\d+)?$/.test(token))
    .join(' ')
    .trim();
}

function uniquePhrases(phrases: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const phrase of phrases) {
    const normalized = phrase.trim().toLowerCase();
    if (normalized.length < 2 || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result.sort((a, b) => b.length - a.length);
}

function isBroad(text: string): boolean {
  return BROAD_PHRASES.some((phrase) => text.includes(phrase));
}

function isVague(text: string): boolean {
  return VAGUE_PHRASES.some((phrase) => text.includes(phrase));
}

export function parseVoiceTranscript(
  transcript: string,
  categories: VoiceCategoryRef[],
  brands: string[],
): ParsedVoice {
  const normalized = normalizeVoiceText(transcript);
  if (!normalized || normalized.length < 2) {
    return emptyParse('unclear');
  }

  const priced = extractPrice(normalized);
  const asked = availabilityAsked(priced.text);
  const withoutAvailability = stripAvailability(priced.text);
  const categoryMatch = matchCategories(withoutAvailability, categories);
  const brandOnRemaining = matchBrand(categoryMatch.text, brands);
  const brandOnFull = matchBrand(withoutAvailability, brands);
  const brand = brandOnRemaining.brand ?? brandOnFull.brand;
  const productQuery = leftoverQuery(brandOnRemaining.text);

  if (categoryMatch.categories.length > 1) {
    return {
      kind: 'clarify',
      clarifyReason: 'multi',
      categories: categoryMatch.categories,
      brand,
      productQuery,
      minPrice: priced.minPrice,
      maxPrice: priced.maxPrice,
      availabilityAsked: asked,
    };
  }

  if (
    categoryMatch.categories.length === 0 &&
    !brand &&
    !productQuery &&
    priced.minPrice == null &&
    priced.maxPrice == null
  ) {
    if (isVague(normalized))
      return { ...emptyParse('clarify'), clarifyReason: 'vague' };
    if (isBroad(normalized))
      return { ...emptyParse('clarify'), clarifyReason: 'broad' };
    return emptyParse('unclear');
  }

  if (categoryMatch.categories.length === 0 && !brand && isBroad(normalized)) {
    return { ...emptyParse('clarify'), clarifyReason: 'broad' };
  }

  if (isVague(normalized) && categoryMatch.categories.length === 0 && !brand) {
    return { ...emptyParse('clarify'), clarifyReason: 'vague' };
  }

  return {
    kind: 'search',
    categories: categoryMatch.categories,
    brand,
    productQuery,
    minPrice: priced.minPrice,
    maxPrice: priced.maxPrice,
    availabilityAsked: asked,
  };
}

function emptyParse(kind: 'unclear' | 'clarify'): ParsedVoice {
  return {
    kind,
    categories: [],
    brand: null,
    productQuery: '',
    availabilityAsked: false,
  };
}

function categoryNavigation(
  category: VoiceCategoryRef,
  extra?: Partial<VoiceNavigation>,
): VoiceNavigation {
  return {
    type: 'category_listing',
    categoryId: category.id,
    categorySlug: category.slug,
    categoryName: category.name,
    ...extra,
  };
}

function availabilityStatus(
  products: VoiceProductSnapshot[],
  total: number,
  locationKnown: boolean,
): 'in_stock' | 'out_of_stock' | 'unknown' {
  const inStockCount = products.filter(
    (product) => product.stockLeft > 0,
  ).length;
  if (inStockCount > 0) return 'in_stock';
  if (
    locationKnown &&
    total > 0 &&
    products.length > 0 &&
    total <= products.length &&
    products.every((product) => product.stockLeft <= 0)
  ) {
    return 'out_of_stock';
  }
  return 'unknown';
}

export function decideVoiceResolution(input: {
  transcript: string;
  parsed: ParsedVoice;
  products: VoiceProductSnapshot[];
  total: number;
  locationKnown: boolean;
  featuredCategories?: VoiceCategoryRef[];
}): VoiceDecision {
  const { parsed, products, total, locationKnown } = input;
  const preview = products.slice(0, 5);
  const category = parsed.categories[0] ?? null;
  const stock = availabilityStatus(products, total, locationKnown);
  const filters: VoiceFilters = {};
  if (parsed.brand) filters.brand = parsed.brand;
  if (parsed.productQuery) filters.search = parsed.productQuery;
  if (parsed.minPrice != null) filters.minPrice = parsed.minPrice;
  if (parsed.maxPrice != null) filters.maxPrice = parsed.maxPrice;

  const base = {
    transcript: input.transcript.trim(),
    query:
      parsed.productQuery ||
      category?.name ||
      parsed.brand ||
      input.transcript.trim(),
    category,
    categories: parsed.categories,
    brand: parsed.brand,
    filters,
    availability: {
      asked: parsed.availabilityAsked,
      status: parsed.availabilityAsked ? stock : 'unknown',
      inStockCount: parsed.availabilityAsked
        ? products.filter((product) => product.stockLeft > 0).length
        : null,
    },
    total,
    results: preview,
  };

  if (parsed.kind === 'unclear') {
    return {
      ...base,
      intent: 'clarify',
      code: 'unclear',
      navigation: null,
      choices: [],
      autoNavigate: false,
      message: "Sorry, I couldn't understand. Please try again.",
    };
  }

  if (parsed.kind === 'clarify' && parsed.clarifyReason === 'multi') {
    return {
      ...base,
      intent: 'clarify',
      code: 'clarify',
      navigation: null,
      autoNavigate: false,
      message: 'I heard more than one material. Which one should I open?',
      choices: parsed.categories.map((item) => ({
        label: item.name,
        navigation: categoryNavigation(item),
      })),
    };
  }

  if (parsed.kind === 'clarify') {
    const featured = (input.featuredCategories ?? []).slice(0, 6);
    return {
      ...base,
      intent: 'clarify',
      code: 'clarify',
      navigation: null,
      autoNavigate: false,
      message:
        parsed.clarifyReason === 'vague'
          ? 'Which product do you want? Try a name like cement or bricks.'
          : 'Which material do you need?',
      choices: featured.map((item) => ({
        label: item.name,
        navigation: categoryNavigation(item),
      })),
    };
  }

  const hasExtraFilter = Boolean(
    parsed.brand ||
    parsed.productQuery ||
    parsed.minPrice != null ||
    parsed.maxPrice != null,
  );

  if (parsed.availabilityAsked && stock === 'out_of_stock' && category) {
    return {
      ...base,
      intent: 'product_search',
      code: 'out_of_stock',
      navigation: categoryNavigation(category, {
        brand: parsed.brand ?? undefined,
        search: parsed.productQuery || undefined,
        minPrice: parsed.minPrice,
        maxPrice: parsed.maxPrice,
      }),
      choices: [],
      autoNavigate: false,
      message: `${category.name} is not in stock for your delivery location.`,
    };
  }

  if (category && !hasExtraFilter) {
    return {
      ...base,
      intent: 'category_search',
      code: 'ok',
      query: category.name,
      navigation: categoryNavigation(category),
      choices: [],
      autoNavigate: true,
      message: '',
    };
  }

  if (total === 0) {
    return {
      ...base,
      intent: 'no_results',
      code: 'no_results',
      navigation: null,
      choices: category
        ? [{ label: category.name, navigation: categoryNavigation(category) }]
        : [],
      autoNavigate: false,
      message: 'No matching products found.',
    };
  }

  if (total === 1 && preview[0]) {
    const product = preview[0];
    return {
      ...base,
      intent: 'product_search',
      code: 'ok',
      query: product.name,
      category: category ?? {
        id: product.categoryId,
        slug: product.categorySlug,
        name: product.categoryName,
        aliases: [],
      },
      navigation: {
        type: 'product_detail',
        productSlug: product.slug,
        productId: product.id,
        categoryId: product.categoryId,
        categorySlug: product.categorySlug,
        categoryName: product.categoryName,
      },
      choices: [],
      autoNavigate: true,
      message: '',
    };
  }

  if (category) {
    return {
      ...base,
      intent: 'product_search',
      code: 'ok',
      navigation: categoryNavigation(category, {
        brand: parsed.brand ?? undefined,
        search: parsed.productQuery || undefined,
        minPrice: parsed.minPrice,
        maxPrice: parsed.maxPrice,
      }),
      choices: [],
      autoNavigate: true,
      message: '',
    };
  }

  const sharedCategory = sharedProductCategory(preview, total);
  if (parsed.brand && sharedCategory) {
    return {
      ...base,
      intent: 'product_search',
      code: 'ok',
      category: sharedCategory,
      navigation: categoryNavigation(sharedCategory, {
        brand: parsed.brand,
        search: parsed.productQuery || undefined,
        minPrice: parsed.minPrice,
        maxPrice: parsed.maxPrice,
      }),
      choices: [],
      autoNavigate: true,
      message: '',
    };
  }

  const query = [parsed.brand, parsed.productQuery]
    .filter(Boolean)
    .join(' ')
    .trim();
  return {
    ...base,
    intent: 'product_search',
    code: 'ok',
    query,
    navigation: {
      type: 'search',
      query,
      brand: parsed.brand ?? undefined,
      search: parsed.productQuery || undefined,
      minPrice: parsed.minPrice,
      maxPrice: parsed.maxPrice,
    },
    choices: [],
    autoNavigate: true,
    message: '',
  };
}

function sharedProductCategory(
  products: VoiceProductSnapshot[],
  total: number,
): VoiceCategoryRef | null {
  if (products.length === 0 || total > products.length) return null;
  const slug = products[0]?.categorySlug;
  if (!slug || products.some((product) => product.categorySlug !== slug))
    return null;
  const first = products[0];
  return {
    id: first.categoryId,
    slug: first.categorySlug,
    name: first.categoryName,
    aliases: [],
  };
}
