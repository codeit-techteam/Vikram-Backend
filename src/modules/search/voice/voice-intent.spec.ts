import { DEFAULT_CATEGORY_ALIASES } from './default-category-aliases';
import {
  decideVoiceResolution,
  parseVoiceTranscript,
  type VoiceCategoryRef,
} from './voice-intent';

const categories: VoiceCategoryRef[] = [
  'cement',
  'bricks',
  'sand',
  'waterproofing',
  'adhesives',
  'putty',
  'rmc',
  'grey-fill-sand',
  'stone-chips',
].map((slug) => ({
  id: `cat-${slug}`,
  slug,
  name:
    slug === 'grey-fill-sand'
      ? 'Grey Fill Sand'
      : slug === 'stone-chips'
        ? 'Stone Chips'
        : slug === 'rmc'
          ? 'RMC'
          : slug.charAt(0).toUpperCase() + slug.slice(1),
  nameHi:
    slug === 'cement'
      ? 'सीमेंट'
      : slug === 'bricks'
        ? 'ईंट'
        : slug === 'sand'
          ? 'रेत'
          : null,
  aliases: DEFAULT_CATEGORY_ALIASES[slug] ?? [],
}));

const brands = ['UltraTech', 'ACC', 'Fevicol', 'Dr. Fixit'];

function parse(text: string) {
  return parseVoiceTranscript(text, categories, brands);
}

function decide(
  text: string,
  products: Parameters<typeof decideVoiceResolution>[0]['products'] = [],
  total = products.length,
) {
  return decideVoiceResolution({
    transcript: text,
    parsed: parse(text),
    products,
    total,
    locationKnown: true,
    featuredCategories: categories.slice(0, 4),
  });
}

describe('voice intent', () => {
  it('opens the Cement category for "Cement"', () => {
    const decision = decide('Cement');
    expect(decision.intent).toBe('category_search');
    expect(decision.autoNavigate).toBe(true);
    expect(decision.navigation).toMatchObject({
      type: 'category_listing',
      categorySlug: 'cement',
      categoryName: 'Cement',
    });
    expect(decision.message).not.toMatch(/available/i);
  });

  it('opens Bricks for "Show me bricks"', () => {
    const decision = decide('Show me bricks');
    expect(decision.navigation?.categorySlug).toBe('bricks');
    expect(decision.intent).toBe('category_search');
  });

  it('filters UltraTech inside cement', () => {
    const decision = decide('Find UltraTech cement', [], 3);
    expect(decision.intent).toBe('product_search');
    expect(decision.brand).toBe('UltraTech');
    expect(decision.navigation).toMatchObject({
      type: 'category_listing',
      categorySlug: 'cement',
      brand: 'UltraTech',
    });
  });

  it('captures a maximum price', () => {
    const decision = decide('Cement under 400 rupees', [], 2);
    expect(decision.filters.maxPrice).toBe(400);
    expect(decision.navigation).toMatchObject({
      categorySlug: 'cement',
      maxPrice: 400,
    });
  });

  it('understands Hindi cement and bricks', () => {
    expect(decide('सीमेंट दिखाओ').navigation?.categorySlug).toBe('cement');
    expect(decide('ईंट दिखाओ').navigation?.categorySlug).toBe('bricks');
  });

  it('understands Hinglish UltraTech cement', () => {
    const decision = decide('मुझे अल्ट्राटेक सीमेंट चाहिए', [], 4);
    expect(decision.brand).toBe('UltraTech');
    expect(decision.category?.slug).toBe('cement');
    expect(decision.navigation?.type).toBe('category_listing');
  });

  it('understands a Hindi price ceiling', () => {
    const parsed = parse('चार सौ रुपये से कम का सीमेंट दिखाओ');
    expect(parsed.maxPrice).toBe(400);
    expect(parsed.categories[0]?.slug).toBe('cement');
  });

  it('opens waterproofing and AAC blocks from aliases', () => {
    expect(
      decide('Show me waterproofing products').navigation?.categorySlug,
    ).toBe('waterproofing');
    expect(decide('Show me AAC blocks').navigation?.categorySlug).toBe(
      'bricks',
    );
  });

  it('asks which material when two categories are named', () => {
    const decision = decide('I need cement and sand');
    expect(decision.autoNavigate).toBe(false);
    expect(
      decision.choices.map((choice) => choice.navigation.categorySlug),
    ).toEqual(['cement', 'sand']);
  });

  it('does not invent a result for unclear speech', () => {
    const decision = decide('Show me that product');
    expect(decision.autoNavigate).toBe(false);
    expect(decision.code).toBe('clarify');
    expect(decision.navigation).toBeNull();
    expect(decision.message).toMatch(/which product/i);
  });

  it('returns no results instead of a fake match', () => {
    const decision = decide('Find unicorn widgets');
    expect(decision.code).toBe('no_results');
    expect(decision.autoNavigate).toBe(false);
    expect(decision.results).toEqual([]);
  });

  it('opens a product only when the catalog has a single match', () => {
    const decision = decide(
      'Find UltraTech Super Cement',
      [
        {
          id: 'p1',
          slug: 'ultratech-super-cement',
          name: 'UltraTech Super Cement',
          brand: 'UltraTech',
          categoryId: 'cat-cement',
          categorySlug: 'cement',
          categoryName: 'Cement',
          price: 380,
          unit: 'Bag',
          imageUrl: null,
          stockLeft: 12,
        },
      ],
      1,
    );
    expect(decision.navigation).toMatchObject({
      type: 'product_detail',
      productSlug: 'ultratech-super-cement',
    });
  });

  it('does not claim stock is available unless a product has stock', () => {
    const decision = decideVoiceResolution({
      transcript: 'Is cement available?',
      parsed: parse('Is cement available?'),
      products: [
        {
          id: 'p1',
          slug: 'cement-bag',
          name: 'Cement Bag',
          brand: null,
          categoryId: 'cat-cement',
          categorySlug: 'cement',
          categoryName: 'Cement',
          price: 400,
          unit: 'Bag',
          imageUrl: null,
          stockLeft: 0,
        },
      ],
      total: 1,
      locationKnown: true,
    });
    expect(decision.availability.status).toBe('out_of_stock');
    expect(decision.autoNavigate).toBe(false);
    expect(decision.message).not.toMatch(/\bavailable\b/i);
  });

  it('asks for a material when the request is too broad', () => {
    const decision = decide('Show me building materials');
    expect(decision.code).toBe('clarify');
    expect(decision.autoNavigate).toBe(false);
    expect(decision.choices.length).toBeGreaterThan(0);
  });

  it('keeps grey fill sand from collapsing into sand', () => {
    expect(decide('Grey fill sand').navigation?.categorySlug).toBe(
      'grey-fill-sand',
    );
    expect(decide('Sand').navigation?.categorySlug).toBe('sand');
  });
});
