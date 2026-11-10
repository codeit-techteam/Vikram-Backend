/**
 * Slug-keyed spoken synonyms for the live Bajriwala catalog.
 * These are hints, not category IDs. Voice search only uses an alias when
 * a visible category with that slug exists in the database.
 *
 * Add a row to `category_aliases` to extend this without shipping an app build.
 */
export const DEFAULT_CATEGORY_ALIASES: Record<string, string[]> = {
  cement: [
    'cement',
    'cements',
    'white cement',
    'grey cement',
    'gray cement',
    'ppc',
    'opc',
    'सीमेंट',
    'समेंट',
    'सीमेन्ट',
  ],
  bricks: [
    'bricks',
    'brick',
    'blocks',
    'block',
    'aac blocks',
    'aac block',
    'aac',
    'fly ash bricks',
    'fly ash brick',
    'flyash',
    'red bricks',
    'red brick',
    'ईंट',
    'ईंटें',
    'ईंटे',
    'इंट',
  ],
  sand: ['sand', 'रेत', 'रेती'],
  'grey-fill-sand': [
    'grey fill sand',
    'gray fill sand',
    'fill sand',
    'grey fill',
    'ग्रे फिल सैंड',
  ],
  'stone-chips': ['stone chips', 'stone chip', 'gitti', 'गिट्टी', 'गिटटी'],
  aggregates: ['aggregates', 'aggregate', 'एग्रीगेट्स', 'एग्रीगेट'],
  adhesives: [
    'adhesives',
    'adhesive',
    'fevicol',
    'glue',
    'चिपकाने वाले',
    'चिपकाने',
  ],
  waterproofing: [
    'waterproofing',
    'waterproofing products',
    'waterproof',
    'water proofing',
    'dr fixit',
    'dr. fixit',
    'वॉटरप्रूफिंग',
    'वाटरप्रूफिंग',
  ],
  putty: ['putty', 'wall putty', 'पुट्टी'],
  rmc: [
    'rmc',
    'ready mix concrete',
    'ready mix',
    'readymix',
    'ready-mix',
    'आरएमसी',
  ],
  'wall-repair': ['wall repair', 'दीवार मरम्मत'],
  'quick-repair': ['quick repair', 'त्वरित मरम्मत'],
};

/** Speech forms that should map onto a catalog brand only when that brand exists. */
export const BRAND_SPEECH_ALIASES: {
  phrases: string[];
  matches: (brand: string) => boolean;
}[] = [
  {
    phrases: [
      'ultratech',
      'ultra tech',
      'ultra-tech',
      'अल्ट्राटेक',
      'अल्ट्रा टेक',
    ],
    matches: (brand) => compactBrand(brand).includes('ultratech'),
  },
  {
    phrases: ['fevicol', 'फेविकॉल', 'फेविकोल'],
    matches: (brand) => compactBrand(brand).includes('fevicol'),
  },
  {
    phrases: ['dr fixit', 'dr. fixit', 'drfixit'],
    matches: (brand) => compactBrand(brand).includes('fixit'),
  },
  {
    phrases: ['ambuja', 'अंबुजा'],
    matches: (brand) => compactBrand(brand).includes('ambuja'),
  },
  {
    phrases: ['acc'],
    matches: (brand) => compactBrand(brand) === 'acc',
  },
  {
    phrases: ['jk cement', 'j k cement'],
    matches: (brand) =>
      compactBrand(brand) === 'jk' || compactBrand(brand).includes('jkcement'),
  },
];

export function compactBrand(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}
